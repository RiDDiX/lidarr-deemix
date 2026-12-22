// helpers.ts
import latinize from "latinize";
import type { FastifyRequest } from "fastify";

export const deezerEnabled = () => process.env.DEEZER_ENABLED !== "false";
// without Deezer there is nothing to override MusicBrainz with
export const overrideMb = () => deezerEnabled() && process.env.OVERRIDE_MB === "true";

/**
 * Request body as it can be passed to fetch(): non-JSON bodies arrive as raw
 * Buffer (catch-all parser in app.ts), parsed JSON is re-serialized.
 */
export function forwardBody(req: FastifyRequest): any {
  if (req.method === "GET" || req.method === "HEAD" || !req.body) return undefined;
  return Buffer.isBuffer(req.body) || typeof req.body === "string"
    ? req.body
    : JSON.stringify(req.body);
}

/**
 * Normalizes a string for comparisons:
 * - lowercase
 * - accents converted to ASCII (latinize)
 * - everything non-alphanumeric (except spaces) removed
 * - whitespace collapsed
 */
export function normalize(str?: string): string {
  if (!str) return "";
  const result = latinize(str.toLowerCase())
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  // symbol-only names ("!!!", "+/-") must not all collapse to ""
  return result || str.trim().toLowerCase();
}

/**
 * Recursively removes the given keys from an object.
 */
export function removeKeys(obj: any, keys: string[]): any {
  return JSON.parse(JSON.stringify(obj), (k, v) => (keys.includes(k) ? undefined : v));
}

/**
 * Edition suffixes that mark extended/alternate album versions.
 * Longest first so the longer variants match before their substrings.
 */
const EDITION_SUFFIXES = [
  "super deluxe edition",
  "super deluxe version",
  "collectors edition",
  "collector's edition",
  "anniversary edition",
  "international version",
  "bonus tracks version",
  "bonus track version",
  "remastered edition",
  "remastered version",
  "complete edition",
  "complete version",
  "expanded edition",
  "expanded version",
  "ultimate edition",
  "ultimate version",
  "special edition",
  "special version",
  "limited edition",
  "deluxe edition",
  "deluxe version",
  "premium edition",
  "premium version",
  "extended edition",
  "extended version",
  "tour edition",
  "super deluxe",
  "remastered",
  "remaster",
  "expanded",
  "extended",
  "explicit",
  "premium",
  "deluxe",
  "clean version",
  "clean",
];

/**
 * Bracket content is only stripped when it contains an edition keyword -
 * "(Live)", "(Vol. 2)" or "(Acoustic)" are separate albums and must not
 * get merged into the main album. A bare "version" is no edition keyword:
 * "1989 (Taylor's Version)" is a new recording.
 */
const EDITION_KEYWORDS_RE =
  /\b(remaster(ed)?|deluxe|edition|(international|special|complete|ultimate) version|explicit|expanded|extended|bonus|anniversary|collector'?s?|clean|premium)\b/i;
const LIVE_RE = /\blive\b/i;
// different recordings, not editions: "(Acoustic Version)" must not merge with the album
const DISTINCT_VERSION_RE = /\b(acoustic|instrumental|mono|demo|radio|karaoke|remix|edit)\b/i;

/**
 * Extracts the base title of an album, without edition suffixes.
 *
 * Examples:
 * - "Album 1 (Deluxe Edition)" -> "album 1"
 * - "Album 1 - Deluxe"         -> "album 1"
 * - "Album 1 [Remastered]"     -> "album 1"
 * - "Album 1 (Live)"           -> "album 1 live" (stays separate!)
 * - "Album 1 Part 2"           -> "album 1 part 2" (stays separate!)
 */
export function extractBaseTitle(title: string): string {
  let base = title.toLowerCase().trim();

  // 1. strip bracket content ONLY when it contains edition keywords:
  //    (Deluxe Edition), [Remastered], ... - but not (Live), (Vol. 2)
  base = base.replace(/\s*[\(\[\{]([^\)\]\}]*)[\)\]\}]\s*/g, (match, inner) =>
    EDITION_KEYWORDS_RE.test(inner) && !LIVE_RE.test(inner) && !DISTINCT_VERSION_RE.test(inner)
      ? " "
      : match
  );

  // 2. strip edition suffixes at the end (with optional separator),
  //    repeated so stacked suffixes like "remastered deluxe" all go
  let prev: string;
  do {
    prev = base;
    for (const suffix of EDITION_SUFFIXES) {
      // matches " - deluxe", " deluxe" (also en/em dash) at the end, but not "unclean"
      const regex = new RegExp(`(?:^|[\\s\\-\\u2013\\u2014:])\\s*[-\\u2013\\u2014:]?\\s*${escapeRegex(suffix)}\\s*$`, "i");
      base = base.replace(regex, "");
    }
  } while (base !== prev);

  // 3. normalize: drop accents, collapse whitespace
  base = latinize(base)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  // a title that is nothing but a suffix ("Deluxe") is still its own album
  return base || title.toLowerCase().trim();
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// clean/explicit are content ratings, not editions - a censored "Clean Version"
// must never get the special-edition bonus over the explicit release
const SPECIAL_EDITION_RE = new RegExp(
  `\\b(${EDITION_SUFFIXES.filter((s) => !/clean|explicit/.test(s)).map(escapeRegex).join("|")})\\b`,
  "i"
);

/**
 * True if the album title looks like a special edition (Deluxe, Extended, ...)
 */
export function isSpecialEdition(title: string): boolean {
  return SPECIAL_EDITION_RE.test(title);
}

/**
 * Deduplicates albums: groups them by record type and normalized base title
 * and keeps one per group - the preferred edition kind first (see
 * PREFER_SPECIAL_EDITIONS), then explicit (uncensored) releases, then the
 * lowest id. Track counts are no criterion: Deezer only sends them in search
 * results, so the winner would depend on where an album was found.
 *
 * @param albums raw Deezer album objects
 */
export function deduplicateAlbums(albums: any[]): any[] {
  const preferSpecial = process.env.PREFER_SPECIAL_EDITIONS === "true";
  const compare = (a: any, b: any) =>
    Number(isSpecialEdition(b.title) === preferSpecial) - Number(isSpecialEdition(a.title) === preferSpecial) ||
    Number(b.explicit_lyrics === true) - Number(a.explicit_lyrics === true) ||
    a.id - b.id;

  const best = new Map<string, any>();
  for (const album of albums) {
    if (!album.title) continue;
    // a single and an album sharing a name are different releases
    const key = `${album.record_type ?? ""}|${extractBaseTitle(album.title)}`;
    const current = best.get(key);
    if (!current || compare(album, current) < 0) best.set(key, album);
  }
  return [...best.values()];
}

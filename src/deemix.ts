import { deezer, deezerList } from "./deezer.js";
import { fetchFromLidarr, getAllLidarrArtists } from "./lidarr.js";
import { normalize, deduplicateAlbums, extractBaseTitle, overrideMb } from "./helpers.js";
import type { DeemixEntityType } from "./types.js";

const TYPE_PREFIX: Record<DeemixEntityType, string> = {
  artist: "a",
  album: "b",
  track: "c",
  release: "d",
  recording: "e",
};

export function fakeId(id: string | number, type: DeemixEntityType): string {
  const prefix = TYPE_PREFIX[type];
  if (String(id).length > 12) {
    // more than 12 digits breaks the UUID format (Guid.TryParse in Lidarr fails)
    console.warn(`Deezer id ${id} has more than 12 digits - fake UUID will not be GUID-shaped`);
  }
  const idStr = String(id).padStart(12, prefix);
  return `${prefix.repeat(8)}-${prefix.repeat(4)}-${prefix.repeat(4)}-${prefix.repeat(4)}-${idStr}`;
}

// last segment allows more than 12 chars so fakeId() output for >12-digit ids still round-trips
const FAKE_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12,}$/;

export function isFakeId(id: string | undefined | null, type: DeemixEntityType): boolean {
  if (!id || !FAKE_ID_SHAPE.test(id)) return false;
  const prefix = TYPE_PREFIX[type];
  const expected = `${prefix.repeat(8)}-${prefix.repeat(4)}-${prefix.repeat(4)}-${prefix.repeat(4)}-`;
  return id.startsWith(expected);
}

export function decodeFakeId(id: string | undefined | null, type: DeemixEntityType): string | null {
  if (!id || !isFakeId(id, type)) return null;
  const prefix = TYPE_PREFIX[type];
  // take the last UUID segment instead of slice(-12) so ids with more
  // than 12 digits still decode correctly
  const suffix = id.split("-").pop() || "";
  const decoded = suffix.replace(new RegExp(`^${prefix}+`), "");
  // only digits may reach the Deezer URL path (rejects "..", "/" etc.)
  return /^\d+$/.test(decoded) ? decoded : null;
}

// albums this process has listed under a MusicBrainz artist -> that artist, as
// api.lidarr.audio describes it. Lidarr always refreshes the artist right before
// its albums, so this names the right owner even without LIDARR_URL.
const albumOwners = new Map<string, any>();

// Also used for the artist inside an album: Lidarr stores that object over the
// existing artist, so it has to be as complete as the artist response.
function toArtistDto(a: any) {
  return {
    artistaliases: [],
    artistname: a["name"],
    disambiguation: "",
    genres: [],
    id: fakeId(a["id"], "artist"),
    images: a["picture_xl"] ? [{ CoverType: "Poster", Url: a["picture_xl"] }] : [],
    links: [{ target: a["link"] || `https://www.deezer.com/artist/${a["id"]}`, type: "deezer" }],
    oldids: [],
    overview: "!!--Imported from Deemix--!!",
    rating: { Count: 0, Value: null },
    status: "active",
    type: "Artist",
  };
}

function searchArtists(name: string): Promise<any[]> {
  // Deezer rejects an empty query
  return name ? deezerList(`/search/artist?limit=100&q=${encodeURIComponent(name)}`) : Promise.resolve([]);
}

function discography(id: string | number): Promise<any[]> {
  return deezerList(`/artist/${id}/albums?limit=300`);
}

export async function deemixArtist(id: string): Promise<any> {
  const [artist, albums] = await Promise.all([
    deezer(`/artist/${id}`),
    deezer(`/artist/${id}/albums?limit=300`),
  ]);
  if (!artist) return null;
  if (!albums) throw new Error(`Deezer sent no albums for artist ${id}`);

  for (const a of albums.data) albumOwners.delete(String(a.id));
  return { ...toArtistDto(artist), Albums: deduplicateAlbums(albums.data).map(toAlbumDto) };
}

// Deezer's account for compilations ("Various Artists" / "Verschillende artiesten" /
// "Verschiedene Interpreten" - the name is locale-dependent, the id is not)
const DEEZER_VARIOUS_ARTISTS_ID = 5080;

// The discography plus text-search hits. Hits must belong to the same Deezer
// id, so same-name artists don't merge; compilations only count when their
// title names the artist.
async function artistAlbums(name: string, deezerId: string | number): Promise<any[]> {
  const parsedMax = parseInt(process.env.DEEMIX_MAX_ALBUMS || "500");
  const maxAlbums = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 500;
  const wanted = normalize(name);

  const [own, found] = await Promise.all([discography(deezerId), searchAlbums(name, maxAlbums)]);
  const matches = found.filter((a) => {
    const artistId = a?.["artist"]?.["id"];
    return artistId === DEEZER_VARIOUS_ARTISTS_ID
      ? // padded so "Yes" does not match "Eyes"
        ` ${normalize(a["title"])} `.includes(` ${wanted} `)
      : String(artistId) === String(deezerId);
  });
  return [...own, ...matches];
}

async function searchAlbums(name: string, maxAlbums: number): Promise<any[]> {
  const albums: any[] = [];
  let total = maxAlbums;
  for (let start = 0; start < Math.min(total, maxAlbums); start += 100) {
    const j = await deezer(`/search/album?limit=100&index=${start}&q=${encodeURIComponent(name)}`);
    const batch = Array.isArray(j?.data) ? j.data : [];
    if (batch.length === 0) break;
    albums.push(...batch);
    total = Number(j["total"]) || 0;
  }
  return albums;
}

// Lidarr's FilterAlbums only accepts the primary types Album/EP/Single/Broadcast/Other;
// anything else (e.g. Deezer's "compile") gets silently dropped from artist responses.
function mapRecordType(rc: string): { type: string; secondary: string[] } {
  switch ((rc || "").toLowerCase()) {
    case "album":
      return { type: "Album", secondary: [] };
    case "ep":
      return { type: "EP", secondary: [] };
    case "single":
      return { type: "Single", secondary: [] };
    case "compile":
    case "compilation":
      return { type: "Album", secondary: ["Compilation"] };
    default:
      return { type: "Other", secondary: [] };
  }
}

function getSecondaryTypes(title: string, recordType: string): string[] {
  const secondary = [...mapRecordType(recordType).secondary];
  if (isLiveTitle(title)) {
    secondary.push("Live");
  }
  return secondary;
}

// "Album (Live)", "Song - Live", "Live at/in/from ..." but not "Live and Let Die" or "Oliver"
export function isLiveTitle(title: string): boolean {
  return /[(\[-]\s*live\b|\blive\s+(at|in|from)\b/i.test(title || "");
}

// The artist object for an album response; its id decides where Lidarr files the album
async function albumArtist(albumId: string, d: any): Promise<any> {
  const owner = albumOwners.get(albumId);
  if (owner && !overrideMb()) return owner;

  const contributors: any[] = d["contributors"]?.length ? d["contributors"] : d["artist"] ? [d["artist"]] : [];
  if (contributors.length === 0) {
    throw new Error(`Unable to resolve artist information for album ${albumId}`);
  }

  const library = new Map<string, any>();
  for (const la of await getAllLidarrArtists()) {
    const key = normalize(la["artistName"]);
    if (key && !library.has(key)) library.set(key, la);
  }

  // Deezer names the main artist first, so its order decides, not Lidarr's
  const known = contributors.find((c) => library.has(normalize(c["name"])));
  if (!known) return toArtistDto(contributors[0]);

  const foreignId = library.get(normalize(known["name"]))["foreignArtistId"];
  if (overrideMb() || isFakeId(foreignId, "artist")) return toArtistDto(known);

  const mbArtist = await fetchFromLidarr(`/api/v0.4/artist/${encodeURIComponent(foreignId)}`);
  if (!mbArtist) throw new Error(`Artist ${foreignId} not found on api.lidarr.audio`);
  return withoutAlbums(mbArtist);
}

function withoutAlbums({ Albums: _albums, ...artist }: any) {
  return artist;
}

export async function getAlbum(id: string): Promise<any> {
  const d = await deezer(`/album/${id}`);
  if (!d) return null;

  const artist = await albumArtist(id, d);
  // throws when unavailable - a 0-track answer would make Lidarr wipe existing tracks
  const tracks = await deezerList(`/album/${d["id"]}/tracks?limit=-1`);

  return {
    aliases: [],
    artistid: artist["id"],
    artists: [artist],
    disambiguation: "",
    genres: [],
    id: fakeId(d["id"], "album"),
    images: [{ CoverType: "Cover", Url: d["cover_xl"] }],
    links: [],
    oldids: [],
    overview: "!!--Imported from Deemix--!!",
    rating: { Count: 0, Value: null },
    releasedate: d["release_date"],
    releases: [
      {
        country: ["Worldwide"],
        disambiguation: "",
        id: fakeId(d["id"], "release"),
        label: d["label"] ? [d["label"]] : [],
        media: [...new Set(tracks.map((t: any) => t["disk_number"] || 1))].map((n) => ({
          Format: "CD",
          Name: "",
          Position: n,
        })),
        oldids: [],
        releasedate: d["release_date"],
        status: "Official",
        title: d["title"],
        tracks: tracks.map((t: any, idx: number) => ({
          artistid: artist["id"],
          durationms: (t["duration"] ?? 0) * 1000,
          id: fakeId(t["id"], "track"),
          mediumnumber: t["disk_number"] || 1,
          oldids: [],
          oldrecordingids: [],
          recordingid: fakeId(t["id"], "recording"),
          trackname: t["title"],
          // Deezer's album-tracks payload uses track_position (not track_number)
          tracknumber: `${t["track_position"] ?? idx + 1}`,
          trackposition: t["track_position"] ?? idx + 1,
        })),
      },
    ],
    secondarytypes: getSecondaryTypes(d["title"], d["record_type"]),
    title: d["title"],
    type: mapRecordType(d["record_type"]).type,
  };
}

function toAlbumDto(a: any) {
  return {
    Id: fakeId(a["id"], "album"),
    OldIds: [],
    ReleaseStatuses: ["Official"],
    SecondaryTypes: getSecondaryTypes(a["title"], a["record_type"]),
    Title: a["title"],
    Type: mapRecordType(a["record_type"]).type,
  };
}

export async function search(
  lidarr: any[],
  query: string,
  isManual: boolean = true
): Promise<any[]> {
  // Ensure lidarr is always an array
  if (!Array.isArray(lidarr)) {
    lidarr = [];
  }
  
  const dartists = await searchArtists(query);

  let didx = -1;
  // mutated in place, so no write-back into lidarr is needed
  const lartist =
    !overrideMb()
      ? lidarr.find((artist) => artist["album"] === null)
      : undefined;
  if (lartist) {
    let dartist;
    for (const [i, d] of dartists.entries()) {
      if (normalize(lartist["artist"]["artistname"]) === normalize(d["name"])) {
        dartist = d;
        didx = i;
        break;
      }
    }
    if (dartist) {
      lartist["artist"]["images"] = lartist["artist"]["images"] || [];
      if (!lartist["artist"]["images"].some((i: any) => i["CoverType"] === "Poster")) {
        (lartist["artist"]["images"] as any[]).push({
          CoverType: "Poster",
          Url: dartist["picture_xl"],
        });
      }
      lartist["artist"]["oldids"] = lartist["artist"]["oldids"] || [];
      lartist["artist"]["oldids"].push(fakeId(dartist["id"], "artist"));
    }
  }

  if (didx > -1) {
    dartists.splice(didx, 1);
  }

  let dtolartists: any[] = dartists.map((d) => ({ artist: toArtistDto(d), album: null }));

  // query is already decoded by Fastify - decoding again would throw
  // URIError on literal '%' in search terms
  if (lidarr.length === 0) {
    const sorted = [];

    for (const a of dtolartists) {
      if (normalize(a.artist.artistname) === normalize(query)) {
        sorted.unshift(a);
      } else {
        sorted.push(a);
      }
    }
    dtolartists = sorted;
  }

  if (!isManual) {
    dtolartists = dtolartists.map((a) => a.artist);
    if (overrideMb()) {
      const exact = dtolartists.filter(
        (a) => normalize(a["artistname"]) === normalize(query)
      );
      dtolartists = exact.length > 0 ? [exact[0]] : [];
    }
  }

  lidarr = [...lidarr, ...dtolartists];

  if (overrideMb()) {
    lidarr = dtolartists;
  }

  return lidarr;
}

/** Adds Deezer's poster and missing albums to a MusicBrainz artist. */
export async function getArtist(lidarr: any): Promise<any> {
  const name = lidarr["artistname"];
  const artist = (await searchArtists(name)).find((a) => normalize(a["name"]) === normalize(name));
  if (!artist) return lidarr;

  const found = await artistAlbums(name, artist["id"]);
  const albums = deduplicateAlbums(found).map(toAlbumDto);

  const baseTitles = (list: any[]) => new Set(list.map((a) => extractBaseTitle(a["Title"] || "")));
  const mbAlbums: any[] = lidarr["Albums"] ?? [];
  const mbTitles = baseTitles(mbAlbums);
  // a shared name is not enough: MusicBrainz knows seven bands called Nirvana
  const sameArtist = mbAlbums.length === 0 || albums.some((a) => mbTitles.has(extractBaseTitle(a.Title)));

  if (sameArtist) {
    lidarr["images"] ??= [];
    if (!lidarr["images"].some((i: any) => i["CoverType"] === "Poster") && artist["picture_xl"]) {
      lidarr["images"].push({ CoverType: "Poster", Url: artist["picture_xl"] });
    }
    // only titles count here: Deezer often files MusicBrainz singles as EP or album
    if (process.env.PRIO_DEEMIX === "true") {
      const deezerTitles = baseTitles(albums);
      lidarr["Albums"] = [
        ...mbAlbums.filter((a) => !deezerTitles.has(extractBaseTitle(a["Title"] || ""))),
        ...albums,
      ];
    } else {
      lidarr["Albums"] = [...mbAlbums, ...albums.filter((a) => !mbTitles.has(extractBaseTitle(a.Title)))];
    }
  }

  // every hit, not only the listed ones: albums Lidarr already has files for are
  // still refreshed after they drop out of the list, and must keep their artist
  const owner = withoutAlbums(lidarr);
  for (const a of found) albumOwners.set(String(a["id"]), owner);
  return lidarr;
}

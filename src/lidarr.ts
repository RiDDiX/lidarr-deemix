// lidarr.ts

const LIDARR_API_URL = "https://api.lidarr.audio";
const FETCH_TIMEOUT = 30_000;
const ARTIST_CACHE_TTL = 60_000;

/** GET on the metadata API; null on 404, other errors throw with statusCode. */
export async function fetchFromLidarr(path: string): Promise<any> {
  const response = await fetch(`${LIDARR_API_URL}${path}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    headers: {
      "User-Agent": "LidarrDeemixProxy/2.0",
      Accept: "application/json",
    },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw Object.assign(new Error(`Lidarr API error: ${response.status}`), {
      statusCode: response.status,
    });
  }
  return response.json();
}

let artistCache: any[] | null = null;
let artistCacheTime = 0;
let inflight: Promise<any[]> | null = null;

/**
 * Fetches all artists from the user's Lidarr instance (60s cache - this can be
 * needed on every fake-album request). Empty without LIDARR_URL/LIDARR_API_KEY.
 */
export async function getAllLidarrArtists(): Promise<any[]> {
  const baseUrl = process.env.LIDARR_URL;
  const apiKey = process.env.LIDARR_API_KEY;
  if (!baseUrl || !apiKey) {
    return [];
  }

  const now = Date.now();
  if (artistCache && now - artistCacheTime < ARTIST_CACHE_TTL) {
    return artistCache;
  }

  // concurrent album requests share one Lidarr round trip
  inflight ??= fetchLidarrArtists(baseUrl, apiKey).finally(() => {
    inflight = null;
  });
  return inflight;
}

async function fetchLidarrArtists(baseUrl: string, apiKey: string): Promise<any[]> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/v1/artist`, {
      headers: { "X-Api-Key": apiKey },
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    if (!res.ok) {
      throw new Error(`HTTP error: ${res.status}`);
    }
    const jsonRaw: unknown = await res.json();
    if (!Array.isArray(jsonRaw)) {
      throw new Error("Expected an array response");
    }
    artistCache = jsonRaw;
  } catch (error) {
    // a stale list beats none, but "no list" must not pass as "empty library":
    // the album would move to a new Deezer artist
    if (!artistCache) {
      throw new Error("Could not load artists from LIDARR_URL, check LIDARR_URL and LIDARR_API_KEY", { cause: error });
    }
    console.error("Error fetching all Lidarr artists, using the previous list:", error);
  }
  artistCacheTime = Date.now();
  return artistCache;
}

const DEEZER_API = "https://api.deezer.com";
const ATTEMPTS = 3;
const ATTEMPT_TIMEOUT = 10_000;

const NOT_FOUND = 800;
const QUOTA_CODES = [4, 700];

/**
 * Calls the public Deezer API.
 *
 * Returns null only when Deezer says the entity does not exist. Every other
 * failure throws: Lidarr deletes entries without files when it gets a 404 or
 * an artist without the album, so an outage must never look like "not there".
 */
export async function deezer(path: string): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    let failure: string;
    let retry = true;
    let delay = 2000;
    try {
      const res = await fetch(`${DEEZER_API}${path}`, {
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT),
      });
      const j: any = await res.json();
      // errors arrive as HTTP 200 with {"error": {...}}
      const code = j?.error?.code;
      if (code === NOT_FOUND) return null;
      if (res.ok && !j?.error && (j?.id != null || Array.isArray(j?.data))) return j;

      failure = j?.error ? `Deezer error ${JSON.stringify(j.error)}` : `HTTP ${res.status}`;
      if (QUOTA_CODES.includes(code)) delay = 5000;
      else retry = code == null;
    } catch (error) {
      failure = String(error);
    }
    if (!retry || attempt === ATTEMPTS) {
      throw new Error(`Deezer request ${path.split("?")[0]} failed: ${failure}`);
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

/** Like deezer(), for endpoints that always answer with a list. */
export async function deezerList(path: string): Promise<any[]> {
  const j = await deezer(path);
  if (!Array.isArray(j?.data)) throw new Error(`Deezer sent no list for ${path.split("?")[0]}`);
  return j.data;
}

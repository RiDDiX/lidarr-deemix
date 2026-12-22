// test helper
export type Reply = [status: number, body: unknown];
export type Routes = Record<string, Reply | Reply[]>;

/**
 * Answers fetch() by URL path while fn runs; unknown paths get a 404. A list of
 * replies is used up in order, the last one repeats. Retry delays are skipped.
 */
export async function stubFetch(routes: Routes, fn: () => Promise<void>) {
  const { fetch, setTimeout } = globalThis;
  const queues = new Map(
    Object.entries(routes).map(([path, r]) => [path, (Array.isArray(r[0]) ? [...r] : [r]) as Reply[]])
  );
  globalThis.fetch = (async (input: any) => {
    const queue = queues.get(new URL(String(input)).pathname) ?? [[404, {}]];
    const [status, body] = queue.length > 1 ? queue.shift()! : queue[0];
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  globalThis.setTimeout = ((cb: () => void) => setTimeout(cb, 0)) as typeof setTimeout;
  try {
    await fn();
  } finally {
    Object.assign(globalThis, { fetch, setTimeout });
  }
}

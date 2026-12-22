import { after, test } from "node:test";
import assert from "node:assert/strict";
import { stubFetch, type Routes } from "./fetch-stub.js";

process.env.LOG_LEVEL = "silent";
const { fastify } = await import("./app.js");
after(() => fastify.close());

const FAKE_ARTIST = "/api/v0.4/artist/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa42";
const FAKE_ALBUM = "/api/v0.4/album/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1";
const MB_ARTIST = "/api/v0.4/artist/mb";
const mbArtist = { [MB_ARTIST]: [200, { id: "mb", artistname: "Yes", Albums: [] }] } as Routes;

async function status(url: string, routes: Routes, env: Record<string, string> = {}) {
  let code = 0;
  Object.assign(process.env, env);
  try {
    await stubFetch(routes, async () => {
      code = (await fastify.inject(url)).statusCode;
    });
  } finally {
    for (const k of Object.keys(env)) delete process.env[k];
  }
  return code;
}

// Lidarr deletes entries on 404 and on missing albums, but not on 502
test("a Deezer outage is a 502, an unknown Deezer id a 404", async () => {
  const down: [number, unknown] = [503, {}];
  assert.equal(await status(FAKE_ARTIST, { "/artist/42": down, "/artist/42/albums": down }), 502);
  assert.equal(await status(FAKE_ALBUM, { "/album/1": down }), 502);
  assert.equal(await status(MB_ARTIST, { ...mbArtist, "/search/artist": down }), 502);

  const unknown: [number, unknown] = [200, { error: { code: 800 } }];
  assert.equal(await status(FAKE_ALBUM, { "/album/1": unknown }), 404);
});

test("a failed Deezer search only fails the request in override mode", async () => {
  const routes: Routes = { "/api/v0.4/search": [200, []], "/search/artist": [503, {}] };
  assert.equal(await status("/api/v0.4/search?type=all&query=x", routes), 200);
  assert.equal(await status("/api/v0.4/search?type=all&query=x", routes, { OVERRIDE_MB: "true" }), 502);
});

test("DEEZER_ENABLED=false serves plain MusicBrainz data and disables OVERRIDE_MB", async () => {
  assert.equal(await status(MB_ARTIST, mbArtist, { DEEZER_ENABLED: "false", OVERRIDE_MB: "true" }), 200);
});

test("Lidarr client errors pass through, other failures are a 502", async () => {
  assert.equal(await status(MB_ARTIST, { [MB_ARTIST]: [400, {}] }), 400);
  assert.equal(await status(MB_ARTIST, { [MB_ARTIST]: [500, {}] }), 502);
  assert.equal(await status(MB_ARTIST, {}), 404);
});

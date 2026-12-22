import { test } from "node:test";
import assert from "node:assert/strict";
import { deezer, deezerList } from "./deezer.js";
import { stubFetch } from "./fetch-stub.js";

const error = (code: number) => [200, { error: { code } }] as [number, unknown];

test("deezer returns null only for unknown ids", async () => {
  await stubFetch({ "/album/1": error(800), "/album/2": error(500), "/album/3": [503, {}] }, async () => {
    assert.equal(await deezer("/album/1"), null);
    await assert.rejects(deezer("/album/2"), /"code":500/);
    await assert.rejects(deezer("/album/3"), /HTTP 503/);
    await assert.rejects(deezerList("/album/1"));
  });
});

test("deezer retries quota errors and outages, three attempts in total", async () => {
  const ok: [number, unknown] = [200, { id: 1 }];
  await stubFetch(
    { "/album/1": [error(4), [502, {}], ok], "/album/2": [error(4), error(4), error(4), ok] },
    async () => {
      assert.deepEqual(await deezer("/album/1"), { id: 1 });
      await assert.rejects(deezer("/album/2"), /"code":4/);
    }
  );
});

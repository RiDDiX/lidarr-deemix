import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fakeId,
  decodeFakeId,
  isFakeId,
  isLiveTitle,
  deemixArtist,
  getAlbum,
  getArtist,
  search,
} from "./deemix.js";
import { stubFetch, type Reply, type Routes } from "./fetch-stub.js";
import type { DeemixEntityType } from "./types.js";

const TYPES: DeemixEntityType[] = ["artist", "album", "track", "release", "recording"];

test("fakeId round-trips through decodeFakeId for every prefix", () => {
  for (const type of TYPES) {
    for (const id of [0, 7, 123456789012, 1234567890123]) {
      const fake = fakeId(id, type);
      assert.ok(isFakeId(fake, type), fake);
      assert.equal(decodeFakeId(fake, type), String(id));
    }
  }
});

test("fakeId format is unchanged", () => {
  assert.equal(fakeId(7, "artist"), "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa7");
  assert.equal(fakeId(123456789012, "album"), "bbbbbbbb-bbbb-bbbb-bbbb-123456789012");
});

test("decodeFakeId rejects non-numeric suffixes and real UUIDs", () => {
  assert.equal(decodeFakeId("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa..", "artist"), null);
  assert.equal(decodeFakeId("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "artist"), null);
  assert.equal(decodeFakeId("5b11f4ce-a62d-471e-81fc-a69a8278c7da", "artist"), null);
  // right shape, wrong type prefix
  assert.equal(decodeFakeId(fakeId(7, "album"), "artist"), null);
});

test("isFakeId rejects malformed strings", () => {
  for (const id of [
    undefined,
    null,
    "",
    "aaaaaaaa-aaaa-aaaa-aaaa-",
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa..",
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaa7/../x",
    "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAA7",
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa7",
  ]) {
    assert.equal(isFakeId(id, "artist"), false, String(id));
  }
});

test("isLiveTitle only tags live recordings", () => {
  for (const t of ["Alive (Live)", "Hits [Live]", "Song - Live", "Live at Wembley", "Live in Berlin", "Live From Austin"]) {
    assert.equal(isLiveTitle(t), true, t);
  }
  for (const t of ["Live and Let Die", "Oliver", "Deliverance", "Alive", ""]) {
    assert.equal(isLiveTitle(t), false, t);
  }
});

async function withEnv(env: Record<string, string>, fn: () => Promise<void>) {
  const previous = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  try {
    await fn();
  } finally {
    for (const [k, v] of previous) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const NOT_FOUND: Reply = [200, { error: { type: "DataException", code: 800 } }];
const list = (...data: any[]): Reply => [200, { total: data.length, data }];

const YES = { id: 42, name: "Yes", picture_xl: "yes.jpg", link: "https://deezer/42", type: "artist" };
const YES_BAND = { id: 7, name: "Yes Band", picture_xl: "band.jpg", link: "https://deezer/7", type: "artist" };
const lidarrWrapper = () => ({ artist: { artistname: "Yes", images: [], oldids: [] }, album: null });

test("deemixArtist: null only when Deezer has no such artist", async () => {
  await stubFetch({ "/artist/1": NOT_FOUND, "/artist/1/albums": list() }, async () => {
    assert.equal(await deemixArtist("1"), null);
  });
  await stubFetch({ "/artist/42": [200, YES], "/artist/42/albums": [500, {}] }, async () => {
    await assert.rejects(deemixArtist("42"));
  });
});

test("search enriches the matching Lidarr artist and appends the rest", async () => {
  await stubFetch({ "/search/artist": list(YES, YES_BAND) }, async () => {
    const res = await search([lidarrWrapper()], "Yes", true);
    assert.deepEqual(res[0].artist.images, [{ CoverType: "Poster", Url: "yes.jpg" }]);
    assert.deepEqual(res[0].artist.oldids, [fakeId(42, "artist")]);
    assert.equal(res.length, 2);
    assert.equal(res[1].artist.artistname, "Yes Band");
  });
});

test("search with OVERRIDE_MB returns only Deezer artists", async () => {
  await withEnv({ OVERRIDE_MB: "true" }, () =>
    stubFetch({ "/search/artist": list(YES, YES_BAND) }, async () => {
      const res = await search([lidarrWrapper()], "Yes", true);
      assert.deepEqual(res.map((r) => r.artist.id), [fakeId(42, "artist"), fakeId(7, "artist")]);
    })
  );
});

const YES_ROUTES: Routes = {
  "/search/artist": list(YES),
  "/artist/42/albums": list(
    { id: 1, title: "Fragile (Deluxe Edition)", record_type: "album" },
    { id: 2, title: "Close to the Edge", record_type: "album" }
  ),
  "/search/album": list(
    { id: 3, title: "Same Name Band", record_type: "album", artist: { id: 99, name: "Yes" } },
    { id: 4, title: "Best of Yes", record_type: "compile", artist: { id: 5080 } },
    { id: 5, title: "Eyes Wide Open", record_type: "compile", artist: { id: 5080 } }
  ),
};
const mbYes = (...titles: string[]) => ({
  id: "mb-yes",
  artistname: "Yes",
  overview: "prog rock",
  images: [],
  Albums: titles.map((Title) => ({ Title, Type: "Album" })),
});

test("getArtist adds only albums MusicBrainz does not have in any edition", async () => {
  await stubFetch(YES_ROUTES, async () => {
    const res = await getArtist(mbYes("fragile!"));
    assert.deepEqual(res.Albums.map((a: any) => a.Title), ["fragile!", "Close to the Edge", "Best of Yes"]);
    assert.equal(res.images[0].Url, "yes.jpg");
  });
});

test("getArtist leaves a different artist of the same name alone", async () => {
  await stubFetch(YES_ROUTES, async () => {
    const res = await getArtist(mbYes("Some Other Record"));
    assert.deepEqual(res.Albums.map((a: any) => a.Title), ["Some Other Record"]);
    assert.deepEqual(res.images, []);
  });
});

test("getArtist fails instead of answering without the Deezer albums", async () => {
  await stubFetch({ ...YES_ROUTES, "/search/album": [500, {}] }, async () => {
    await assert.rejects(getArtist(mbYes("Fragile")));
  });
});

const albumRoutes = (id: number, contributors: any[]): Routes => ({
  [`/album/${id}`]: [200, { id, title: "Joint", record_type: "album", contributors }],
  [`/album/${id}/tracks`]: list({ id: 11, title: "Song", duration: 5, track_position: 3, disk_number: 2 }),
});

test("getAlbum keeps the MusicBrainz artist the album was listed under", async () => {
  // without LIDARR_URL, and for a compilation that is not credited to the artist
  await stubFetch({ ...YES_ROUTES, ...albumRoutes(4, [{ id: 5080, name: "Various Artists" }]) }, async () => {
    await getArtist(mbYes("Fragile"));
    const album = await getAlbum("4");
    assert.equal(album.artistid, "mb-yes");
    assert.equal(album.artists[0].overview, "prog rock");
    assert.equal(album.artists[0].Albums, undefined);
    const [track] = album.releases[0].tracks;
    assert.deepEqual([track.trackname, track.durationms, track.trackposition, track.mediumnumber], ["Song", 5000, 3, 2]);
  });
});

test("getAlbum resolves the owner from the Lidarr library", async () => {
  const env = { LIDARR_URL: "http://lidarr.invalid", LIDARR_API_KEY: "k" };
  const routes = {
    ...albumRoutes(20, [{ id: 1, name: "Main" }, { id: 2, name: "Guest" }]),
    ...albumRoutes(21, [{ id: 3, name: "Fake", picture_xl: "fake.jpg" }]),
    "/api/v0.4/artist/mb-main": [200, { id: "mb-main", artistname: "Main", overview: "bio", Albums: [] }] as Reply,
  };

  // an unreachable library is not an empty one
  await withEnv(env, () => stubFetch(routes, () => assert.rejects(getAlbum("20"), /LIDARR_URL/)));

  const library: Reply = [
    200,
    [
      { artistName: "Guest", foreignArtistId: "mb-guest" },
      { artistName: "Main", foreignArtistId: "mb-main" },
      { artistName: "Fake", foreignArtistId: fakeId(3, "artist") },
    ],
  ];
  await withEnv(env, () =>
    stubFetch({ ...routes, "/api/v1/artist": library }, async () => {
      const album = await getAlbum("20");
      assert.equal(album.artistid, "mb-main");
      assert.equal(album.artists[0].overview, "bio");

      const fake = await getAlbum("21");
      assert.equal(fake.artistid, fakeId(3, "artist"));
      assert.equal(fake.artists[0].images[0].Url, "fake.jpg");
    })
  );
});

test("getAlbum: null when unknown, error when tracks are unavailable", async () => {
  await stubFetch({ "/album/30": NOT_FOUND }, async () => assert.equal(await getAlbum("30"), null));
  await stubFetch({ ...albumRoutes(31, [YES]), "/album/31/tracks": [500, {}] }, async () => {
    await assert.rejects(getAlbum("31"));
  });
});

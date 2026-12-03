// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 yyyr <yyyr@yyyr.org>

import assert from "node:assert/strict";
import test from "node:test";
import { harness, present, song } from "./harness.ts";

const DEFAULT_PLACEHOLDER = "http://p3.music.126.net/UeTuwE7pvjBpypWLudqukA==/3132508627578625.jpg";

// Signed-out listeners must be prompted to sign in before calling the Music Drive endpoint.
test("Music Drive requires sign-in without sending any network request", async () => {
  const h = await harness(() => assert.fail("Unexpected network request"));
  await assert.rejects(h.plugin.browse({ page: "drive" }), { code: "signIn" });
});

// Music Drive tracks keep direct CDN covers, derive covers from coverId/pic_str, and stay playable.
test("Music Drive resolves direct covers, coverId covers and Music Drive fallback metadata", async () => {
  const h = await harness(
    ({ path, params }) => {
      assert.equal(path, "/api/v1/cloud/get");
      assert.equal(params.limit, 50);
      assert.equal(params.offset, 0);
      return {
        count: 3,
        hasMore: false,
        data: [
          {
            songId: 101,
            songName: "Direct Cover Song",
            artist: "Fallback Artist",
            album: "Fallback Album",
            simpleSong: {
              id: 101,
              fee: 1,
              dt: 210000,
              ar: [{ id: 10, name: "Matched Artist" }],
              al: {
                id: 20,
                name: "Matched Album",
                picUrl: "http://p2.music.126.net/abc==/109951165000000001.jpg",
              },
            },
          },
          {
            songId: 102,
            songName: "Uploaded Cover Song",
            artist: "Private Artist",
            album: "Private Album",
            coverId: "109951165000000002",
            simpleSong: {
              id: 102,
              fee: 4,
              dt: 185000,
              ar: [{ id: 0, name: "" }],
              al: { id: 0, name: "", picUrl: DEFAULT_PLACEHOLDER },
            },
          },
          {
            songId: 103,
            fileName: "demo.flac",
            artist: "Indie Artist",
            album: "Indie Album",
            simpleSong: {
              id: 103,
              dt: 190000,
              al: { id: 0, pic_str: "109951165000000003" },
            },
          },
        ],
      };
    },
    { signedIn: true },
  );

  const page = await h.plugin.browse({ page: "drive" });
  assert.equal(page.title, "Music Drive");
  assert.equal(page.subtitle, "3 songs");
  assert.equal(
    page.imageUrl,
    "https://p2.music.126.net/abc==/109951165000000001.jpg?param={size}y{size}",
  );
  // All three tracks already resolved real covers without calling /api/v3/song/detail.
  assert.equal(
    h.calls.some((c) => c.path === "/api/v3/song/detail"),
    false,
  );

  const tracks = present(page.sections[0].tracks);
  assert.equal(tracks.length, 3);
  assert.equal(tracks[0].unavailable, false);
  assert.equal(
    tracks[0].album.imageUrl,
    "https://p2.music.126.net/abc==/109951165000000001.jpg?param={size}y{size}",
  );
  assert.deepEqual(tracks[1].artists, [{ id: "", name: "Private Artist" }]);
  assert.equal(tracks[1].album.name, "Private Album");
  assert.equal(tracks[1].unavailable, false);
  assert.match(
    present(tracks[1].album.imageUrl),
    /^https:\/\/p1\.music\.126\.net\/[A-Za-z0-9_-]+=*\/109951165000000002\.jpg\?param=\{size\}y\{size\}$/,
  );
  assert.equal(tracks[2].name, "demo.flac");
  assert.match(
    present(tracks[2].album.imageUrl),
    /^https:\/\/p1\.music\.126\.net\/[A-Za-z0-9_-]+=*\/109951165000000003\.jpg\?param=\{size\}y\{size\}$/,
  );
});

// Matched tracks missing covers in /api/v1/cloud/get hydrate covers via /api/v3/song/detail,
// while private unmatched tracks stay visible and playable.
test("Music Drive hydrates missing album covers from song detail without dropping private tracks", async () => {
  const h = await harness(
    ({ path, params }) => {
      if (path === "/api/v1/cloud/get") {
        return {
          count: 2,
          hasMore: false,
          data: [
            {
              songId: 201,
              songName: "Matched Without Cover",
              artist: "Drive Artist",
              album: "",
              simpleSong: { id: 201, fee: 1, dt: 0, al: { id: 0, picUrl: DEFAULT_PLACEHOLDER } },
            },
            {
              songId: 202,
              songName: "Unmatched Private",
              artist: "Self",
              album: "Home Recording",
              simpleSong: {
                id: 202,
                fee: 0,
                dt: 0,
                al: { picUrl: "https://p2.music.126.net/placeholder/109951171180358170.jpg" },
              },
            },
          ],
        };
      }
      if (path === "/api/v3/song/detail") {
        const ids = (JSON.parse(String(params.c)) as { id: number }[]).map((x) => x.id);
        assert.deepEqual(ids, [201, 202]);
        return {
          songs: [
            song(201, {
              al: {
                id: 88,
                name: "Catalog Album",
                picUrl: "http://p1.music.126.net/xyz==/109951165000000201.jpg",
              },
              dt: 240000,
            }),
          ],
          privileges: [{ id: 201, st: -200, pl: 0 }],
        };
      }
    },
    { signedIn: true },
  );

  const page = await h.plugin.browse({ page: "drive" });
  const tracks = present(page.sections[0].tracks);
  assert.equal(tracks.length, 2);
  assert.equal(
    tracks[0].album.imageUrl,
    "https://p1.music.126.net/xyz==/109951165000000201.jpg?param={size}y{size}",
  );
  assert.equal(tracks[0].album.id, "88");
  assert.equal(tracks[0].album.name, "Catalog Album");
  assert.equal(tracks[0].duration, 240000);
  // Music Drive ownership keeps the track playable even if catalog privilege says unavailable.
  assert.equal(tracks[0].unavailable, false);
  assert.equal(tracks[1].id, "202");
  assert.equal(tracks[1].name, "Unmatched Private");
  assert.equal(tracks[1].album.name, "Home Recording");
  assert.equal(tracks[1].unavailable, false);
  assert.equal(page.imageUrl, tracks[0].album.imageUrl);
});

// Detail hydration failure must not break the Music Drive page.
test("Music Drive falls back cleanly when cover hydration fails", async () => {
  const h = await harness(
    ({ path }) => {
      if (path === "/api/v1/cloud/get") {
        return {
          count: 1,
          hasMore: false,
          data: [{ songId: 301, songName: "Offline Detail", simpleSong: { id: 301 } }],
        };
      }
      if (path === "/api/v3/song/detail") throw new Error("detail offline");
    },
    { signedIn: true },
  );

  const page = await h.plugin.browse({ page: "drive" });
  assert.deepEqual(
    present(page.sections[0].tracks).map((t) => t.id),
    ["301"],
  );
});

// Pagination advances by returned count and rejects invalid or stagnant payloads.
test("Music Drive paginates and rejects invalid or empty-continuation responses", async () => {
  const h = await harness(
    ({ path, params }) => {
      if (path !== "/api/v1/cloud/get") return { songs: [], privileges: [] };
      const offset = Number(params.offset);
      if (offset === 0) {
        return {
          count: 3,
          hasMore: true,
          data: [
            {
              songId: 401,
              songName: "One",
              simpleSong: { id: 401, al: { picUrl: "http://p1.music.126.net/a/1.jpg" } },
            },
            {
              songId: 402,
              songName: "Two",
              simpleSong: { id: 402, al: { picUrl: "http://p1.music.126.net/a/2.jpg" } },
            },
          ],
        };
      }
      assert.equal(offset, 2);
      return {
        count: 3,
        hasMore: false,
        data: [
          {
            songId: 403,
            songName: "Three",
            simpleSong: { id: 403, al: { picUrl: "http://p1.music.126.net/a/3.jpg" } },
          },
        ],
      };
    },
    { signedIn: true },
  );

  const first = await h.plugin.browse({ page: "drive" });
  assert.equal(first.sections.length, 2);
  const nextLink = present(first.sections[1].links)[0];
  assert.equal(nextLink.page, "drive?offset=2");

  const second = await h.plugin.browse({ page: nextLink.page });
  assert.equal(second.sections.length, 1);
  assert.deepEqual(
    present(second.sections[0].tracks).map((t) => t.id),
    ["403"],
  );

  const badList = await harness(() => ({}), { signedIn: true });
  await assert.rejects(badList.plugin.browse({ page: "drive" }), /valid Music Drive list/);

  const stagnant = await harness(() => ({ data: [], hasMore: true }), { signedIn: true });
  await assert.rejects(stagnant.plugin.browse({ page: "drive" }), /complete Music Drive list/);
});

// Logout during an in-flight Music Drive request must discard results from the previous account.
test("logout invalidates in-flight Music Drive requests", async () => {
  let release!: () => void;
  let ready!: () => void;
  const waiting = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const h = await harness(
    async ({ path }) => {
      assert.equal(path, "/api/v1/cloud/get");
      ready();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { count: 1, hasMore: false, data: [{ songId: 501, songName: "Stale" }] };
    },
    { signedIn: true },
  );

  const pending = h.plugin.browse({ page: "drive" });
  await waiting;
  await h.plugin.signOut();
  release();
  await assert.rejects(pending, /account changed/);
});

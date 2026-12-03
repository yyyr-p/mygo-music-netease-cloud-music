// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 yyyr <yyyr@yyyr.org>

import { eapi } from "./api.js";
import { PAGE, SITE } from "./constants.js";
import { toAlbum, toArtist } from "./models.js";
import type { ServiceDriveResponse, ServiceDriveSong } from "./service-types.js";
import { requireAccount, session } from "./session.js";
import { details } from "./tracks.js";
import type { Artist, Browse, Track } from "./types.js";
import { nextSection, picture, tr } from "./utils.js";

const NETEASE_PIC_KEY = "3go8&$8*3*3h0k(2)2";
const DEFAULT_DRIVE_PIC_IDS = new Set(["3132508627578625", "109951171180358170"]);
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function hexToBase64(hex: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out +=
      BASE64[(n >> 18) & 63] +
      BASE64[(n >> 12) & 63] +
      (i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : "=") +
      (i + 2 < bytes.length ? BASE64[n & 63] : "=");
  }
  return out;
}

export function neteasePicUrl(picId: unknown): string {
  const raw = String(picId ?? "").trim();
  if (!/^[1-9]\d*$/.test(raw)) return "";
  let xored = "";
  for (let i = 0; i < raw.length; i++) {
    xored += String.fromCharCode(
      raw.charCodeAt(i) ^ NETEASE_PIC_KEY.charCodeAt(i % NETEASE_PIC_KEY.length),
    );
  }
  const enc = hexToBase64(host.crypto.md5(xored)).replace(/\//g, "_").replace(/\+/g, "-");
  return picture(`https://p1.music.126.net/${enc}/${raw}.jpg`);
}

function isRealCover(url?: string): boolean {
  if (!url) return false;
  for (const picId of DEFAULT_DRIVE_PIC_IDS) {
    if (url.includes(`/${picId}.`)) return false;
  }
  return true;
}

function drivePicId(entry: ServiceDriveSong): string {
  const album = entry.simpleSong?.al || entry.simpleSong?.album;
  for (const candidate of [entry.coverId, entry.cover, album?.pic_str, album?.pic]) {
    const raw = String(candidate ?? "").trim();
    if (/^[1-9]\d*$/.test(raw) && !DEFAULT_DRIVE_PIC_IDS.has(raw)) return raw;
  }
  return "";
}

function toDriveTrack(entry: ServiceDriveSong): { track: Track; needsDetail: boolean } | null {
  const song = entry.simpleSong;
  const rawId = entry.songId ?? song?.id;
  if (rawId === undefined || rawId === null || !/^[1-9]\d*$/.test(String(rawId))) return null;
  const songId = String(rawId);

  const rawArtists = (song?.ar || song?.artists || []).map(toArtist);
  const artists: Artist[] = rawArtists.some((a) => a.name)
    ? rawArtists
    : entry.artist
      ? [{ id: "", name: entry.artist }]
      : [];

  const rawAlbum = song?.al || song?.album || {};
  const album = toAlbum({ ...rawAlbum, name: rawAlbum.name || entry.album || "" });
  const directCover = picture(rawAlbum.picUrl || rawAlbum.blurPicUrl || entry.picUrl || "");
  if (isRealCover(directCover)) {
    album.imageUrl = directCover;
  } else {
    const picId = drivePicId(entry);
    album.imageUrl = picId ? neteasePicUrl(picId) : directCover;
  }

  const track: Track = {
    id: songId,
    name: entry.songName || song?.name || entry.fileName || "",
    artists,
    album,
    duration: song?.dt ?? song?.duration ?? 0,
    url: `${SITE}/song?id=${songId}`,
    // Uploaded Music Drive tracks remain playable for the owner regardless of catalog fee/copyright.
    unavailable: false,
  };
  return { track, needsDetail: !isRealCover(album.imageUrl) || !track.duration };
}

export async function drivePage(offset = 0): Promise<Browse> {
  requireAccount();
  const generation = session.epoch;
  const result = await eapi<ServiceDriveResponse>("/api/v1/cloud/get", { limit: PAGE, offset });
  if (generation !== session.epoch) throw new Error(tr("The account changed. Reload this page."));
  if (!Array.isArray(result.data))
    throw new Error(tr("NetEase did not return a valid Music Drive list"));
  const entries = result.data;
  if (result.hasMore && !entries.length)
    throw new Error(tr("NetEase did not return a complete Music Drive list"));

  const items = entries
    .map(toDriveTrack)
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const missingDetailIds = items.filter((item) => item.needsDetail).map((item) => item.track.id);

  if (missingDetailIds.length) {
    try {
      const hydrated = await details(missingDetailIds);
      if (generation !== session.epoch)
        throw new Error(tr("The account changed. Reload this page."));
      const byId = new Map(hydrated.map((t) => [t.id, t]));
      for (const { track, needsDetail } of items) {
        if (!needsDetail) continue;
        const detail = byId.get(track.id);
        if (!detail) continue;
        if (!isRealCover(track.album.imageUrl) && isRealCover(detail.album.imageUrl))
          track.album.imageUrl = detail.album.imageUrl;
        if (!track.album.id && detail.album.id) track.album.id = detail.album.id;
        if (!track.album.name && detail.album.name) track.album.name = detail.album.name;
        if (!track.artists.length && detail.artists.length) track.artists = detail.artists;
        if (!track.duration && detail.duration) track.duration = detail.duration;
      }
    } catch (error) {
      if (generation !== session.epoch) throw error;
      /* Private Music Drive tracks remain usable when catalog detail lookup fails. */
    }
  }

  const tracks = items.map((item) => item.track);
  const cover = tracks.find((t) => isRealCover(t.album.imageUrl))?.album.imageUrl;
  return {
    title: tr("Music Drive"),
    ...(typeof result.count === "number"
      ? { subtitle: tr("{count} songs", { count: result.count }) }
      : {}),
    ...(cover ? { imageUrl: cover } : {}),
    sections: [
      { tracks, empty: tr("No songs in Music Drive yet") },
      ...nextSection(
        "drive",
        { offset: offset + entries.length },
        result.hasMore && entries.length,
      ),
    ],
  };
}

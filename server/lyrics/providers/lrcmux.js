/**
 * Lrcmux API (api.lrcmux.dev) — free, keyless word- & line-synced lyrics with ISRC support.
 * Returns structured word-level `{ text, start, end }` timings and track metadata.
 */

import { lineSynced, makeLine, syl } from '../model.js';
import { respaced } from '../shape.js';
import { cleanArtist, cleanIsrc, cleanTitle } from '../text.js';
import { isThisSong } from '../verify.js';

const BASE = 'https://api.lrcmux.dev/get';
const HEADERS = { 'User-Agent': 'Vyune/2.0 (https://github.com/vav7/Vyune)' };

function parseLrcmux(data, ctx, matchedByIsrc = false) {
  if (!data || !Array.isArray(data.lines) || !data.lines.length) return null;

  if (!matchedByIsrc && data.track?.title) {
    const cand = {
      title: String(data.track.title || '').trim(),
      artist: String(data.track.artist || '').trim(),
      album: data.track.album ? String(data.track.album).trim() : null,
      durationSec: Number(data.track.duration) > 0 ? Number(data.track.duration) / 1000 : null,
    };
    if (!isThisSong(cand, ctx)) return null;
  }

  const isWord = String(data.meta?.level || '').toLowerCase() === 'word';
  const lines = [];

  for (let i = 0; i < data.lines.length; i++) {
    const line = data.lines[i];
    if (!line) continue;
    const timestamp = Number(line.start) || 0;
    const nextStart = Number(data.lines[i + 1]?.start) || 0;
    const endtime = Number(line.end) > timestamp ? Number(line.end) : nextStart > timestamp ? nextStart : timestamp + 4000;

    if (isWord && Array.isArray(line.words) && line.words.length > 0) {
      const parts = line.words.map((w, idx) => {
        const wStart = Number(w?.start) >= 0 ? Number(w.start) : timestamp;
        const wNext = Number(line.words[idx + 1]?.start);
        const wEnd =
          Number(w?.end) > wStart
            ? Number(w.end)
            : Number.isFinite(wNext) && wNext > wStart
              ? wNext
              : Math.max(wStart + 1, endtime);
        const text = String(w?.text ?? '');
        const part = idx < line.words.length - 1 && !/\s$/.test(text);
        return syl(text, wStart, wEnd, { part });
      });
      lines.push(
        makeLine({
          text: respaced(parts, String(line.text || '')),
          timestamp,
          endtime,
          isWordSynced: true,
        }),
      );
    } else if (line.text && String(line.text).trim()) {
      lines.push(lineSynced(String(line.text), timestamp, endtime));
    }
  }

  return lines.length
    ? {
        lines,
        isrc: cleanIsrc(data.track?.isrc) || undefined,
      }
    : null;
}

export default {
  id: 'lrcmux',
  label: 'Lrcmux',
  async run(ctx, io) {
    const isrc = cleanIsrc(ctx.isrc);
    if (isrc) {
      const byIsrc = await io.json(`${BASE}?${new URLSearchParams({ isrc })}`, { timeout: 4500, headers: HEADERS });
      const parsed = parseLrcmux(byIsrc, ctx, true);
      if (parsed?.lines?.length) return parsed;
    }

    if (!ctx.title || !ctx.artist) return null;
    const title = cleanTitle(ctx.title) || ctx.title;
    const artist = cleanArtist(ctx.artist) || ctx.artist;
    const p = new URLSearchParams({ title, artist });
    const data = await io.json(`${BASE}?${p}`, { timeout: 4500, headers: HEADERS });
    return parseLrcmux(data, ctx, false);
  },
};

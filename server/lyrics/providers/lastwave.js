/**
 * Lastwave Lyrics API (clashgram.org) — free, keyless word- & line-synced lyrics.
 * Supports background/adlib lines (`isBg`) and word-level timestamps.
 */

import { lineSynced, makeLine, syl } from '../model.js';
import { respaced } from '../shape.js';
import { cleanArtist, cleanTitle } from '../text.js';
import { isThisSong } from '../verify.js';

const BASE = 'https://clashgram.org/v1/lyrics';
const HEADERS = { 'User-Agent': 'Vyune/2.0 (https://github.com/vav7/Vyune)' };

function parseLastwave(data, ctx) {
  if (!data || !Array.isArray(data.lines) || !data.lines.length) return null;

  if (data.title) {
    const cand = {
      title: String(data.title || '').trim(),
      artist: String(data.artist || '').trim(),
      album: data.album ? String(data.album).trim() : null,
      durationSec: Number(data.durationMs) > 0 ? Number(data.durationMs) / 1000 : null,
    };
    if (!isThisSong(cand, ctx)) return null;
  }

  const isWord = String(data.syncType || '').toLowerCase() === 'word';
  const lines = [];

  for (let i = 0; i < data.lines.length; i++) {
    const line = data.lines[i];
    if (!line) continue;
    const timestamp = Number(line.start) || 0;
    const nextStart = Number(data.lines[i + 1]?.start) || 0;
    const endtime = Number(line.end) > timestamp ? Number(line.end) : nextStart > timestamp ? nextStart : timestamp + 4000;
    const background = Boolean(line.isBg);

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
          background,
          timestamp,
          endtime,
          isWordSynced: true,
        }),
      );
    } else if (line.text && String(line.text).trim()) {
      lines.push({
        ...lineSynced(String(line.text), timestamp, endtime),
        background,
      });
    }
  }

  return lines.length ? { lines } : null;
}

export default {
  id: 'lastwave',
  label: 'Lastwave',
  async run(ctx, io) {
    if (!ctx.title || !ctx.artist) return null;
    const queries = [
      { title: cleanTitle(ctx.title) || ctx.title, artist: cleanArtist(ctx.artist) || ctx.artist },
      { title: ctx.title, artist: ctx.artist },
    ];
    for (const q of queries) {
      if (!q.title || !q.artist) continue;
      const p = new URLSearchParams({ title: q.title, artist: q.artist });
      if (ctx.album) p.set('album', ctx.album);
      if (ctx.duration) p.set('duration', String(Math.round(ctx.duration)));
      const data = await io.json(`${BASE}?${p}`, { timeout: 4500, headers: HEADERS });
      const parsed = parseLastwave(data, ctx);
      if (parsed?.lines?.length) return parsed;
    }
    return null;
  },
};

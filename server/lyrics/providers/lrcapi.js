/**
 * LrcApi (api.lrc.cx) — keyless, fast aggregator covering NetEase, QQ, and global catalogs.
 * Supports enhanced word-synced LRC (`<mm:ss.xx>`) and standard line-synced LRC (`[mm:ss.xx]`).
 */

import { parsePayload } from '../parse/envelope.js';
import { parseLrc } from '../parse/lrc.js';
import { cleanArtist, cleanTitle, normWords, simWords } from '../text.js';
import { isThisSong } from '../verify.js';

const BASE = 'https://api.lrc.cx/jsonapi';

export default {
  id: 'lrcapi',
  label: 'LrcApi',
  async run(ctx, io) {
    if (!ctx.title || !ctx.artist) return null;
    const title = cleanTitle(ctx.title) || ctx.title;
    const artist = cleanArtist(ctx.artist) || ctx.artist;
    const params = new URLSearchParams({ title, artist });
    if (ctx.album) params.set('album', ctx.album);

    const list = await io.json(`${BASE}?${params}`, { timeout: 4500 });
    if (!Array.isArray(list) || !list.length) return null;

    const ranked = list
      .filter((item) => item && typeof item.lrc === 'string' && item.lrc.trim())
      .map((item) => {
        const cand = {
          title: String(item.title || '').trim(),
          artist: String(item.artist || '').trim(),
          album: item.album ? String(item.album).trim() : null,
        };
        if (!cand.title || !isThisSong(cand, ctx)) return null;
        const score =
          simWords(normWords(title), normWords(cand.title)) * 2 +
          (Number(item.score) || 0) * 0.01 +
          (/<\d{1,2}:\d{2}\.\d{2,3}>/.test(item.lrc) ? 1.5 : 0);
        return { item, score };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    for (const { item } of ranked.slice(0, 3)) {
      const raw = item.lrc.trim();
      const parsed = /<\d{1,2}:\d{2}\.\d{2,3}>/.test(raw) ? parsePayload(raw) : null;
      if (parsed?.lines?.length && parsed.lines.some((l) => l.timestamp > 0)) {
        return { lines: parsed.lines, songwriters: parsed.songwriters };
      }
      const lines = parseLrc(raw);
      if (lines.length) return { lines };
    }

    return null;
  },
};

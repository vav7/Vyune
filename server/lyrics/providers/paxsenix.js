/**
 * PaxSenix Lyrics API (api.paxsenix.org) — Apple Music word/syllable-synced TTML lyrics.
 * Note: api.paxsenix.org requires an API key (`PAXSENIX_API_KEY` env var); when unset,
 * this provider returns null immediately with zero wasted network calls.
 */

import { parsePayload } from '../parse/envelope.js';
import { isThisSong } from '../verify.js';

const BASE = 'https://api.paxsenix.org/lyrics/applemusic';

async function findAppleId(ctx, io) {
  if (ctx.appleId) return ctx.appleId;
  if (!ctx.title) return null;
  const term = encodeURIComponent(`${ctx.title} ${ctx.artist || ''}`.trim());
  const data = await io.json(`https://itunes.apple.com/search?term=${term}&entity=song&limit=6`, { timeout: 4000 });
  const hit = (data?.results || []).find((x) =>
    isThisSong(
      {
        title: x.trackName,
        artist: x.artistName,
        durationSec: x.trackTimeMillis ? x.trackTimeMillis / 1000 : null,
      },
      ctx,
    ),
  );
  return hit?.trackId ? String(hit.trackId) : null;
}

export default {
  id: 'paxsenix',
  label: 'PaxSenix',
  async run(ctx, io) {
    const apiKey = String(process.env.PAXSENIX_API_KEY || '').trim();
    if (!apiKey) return null;

    const appleId = await findAppleId(ctx, io);
    if (!appleId) return null;

    const data = await io.json(`${BASE}?${new URLSearchParams({ id: appleId })}`, {
      timeout: 5000,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'X-API-Key': apiKey,
      },
    });
    if (!data) return null;

    const raw =
      typeof data === 'string'
        ? data
        : typeof data.ttml === 'string'
          ? data.ttml
          : typeof data.lyrics === 'string'
            ? data.lyrics
            : JSON.stringify(data);
    const parsed = parsePayload(raw);
    return parsed?.lines?.length ? { lines: parsed.lines, songwriters: parsed.songwriters } : null;
  },
};

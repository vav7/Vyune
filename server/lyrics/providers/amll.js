/**
 * AMLL TTML DB — a community, hand-checked database of word-by-word lyrics with timed background
 * vocals (adlibs), filed under a song's Apple Music and NetEase ids. A public GitHub repo, keyless;
 * when it has a song it is the best-formatted sheet there is.
 */

import { parseTTML } from '../parse/ttml.js';
import { isThisSong } from '../verify.js';
import { neteaseFind } from './netease.js';

const RAW_HOSTS = [
  'https://raw.githubusercontent.com/amll-community/amll-ttml-db/main',
  'https://raw.githubusercontent.com/Steve-xmh/amll-ttml-db/main',
];

async function sheet(dir, id, io) {
  for (const host of RAW_HOSTS) {
    const ttml = await io.text(`${host}/${dir}/${id}.ttml`, { timeout: 3500 }).catch(() => null);
    const parsed = ttml ? parseTTML(ttml) : null;
    if (parsed?.lines?.length) return { lines: parsed.lines, songwriters: parsed.songwriters };
  }
  return null;
}

async function appleId(ctx, io) {
  const term = encodeURIComponent(`${ctx.title} ${ctx.artist || ''}`.trim());
  const data = await io.json(`https://itunes.apple.com/search?term=${term}&entity=song&limit=6`, { timeout: 4500 });
  const hit = (data?.results || []).find((x) =>
    isThisSong({ title: x.trackName, artist: x.artistName, durationSec: x.trackTimeMillis ? x.trackTimeMillis / 1000 : null }, ctx),
  );
  return hit?.trackId || null;
}

export default {
  id: 'amll',
  label: 'AMLL',
  async run(ctx, io) {
    if (!ctx.title) return null;
    const [apple, ncm] = await Promise.all([
      (ctx.appleId ? Promise.resolve(ctx.appleId) : appleId(ctx, io))
        .then((id) => (id ? sheet('am-lyrics', id, io) : null))
        .catch(() => null),
      neteaseFind(ctx, io).then((s) => (s?.id ? sheet('ncm-lyrics', s.id, io) : null)).catch(() => null),
    ]);
    return apple || ncm;
  },
};

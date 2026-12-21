/* Lyrics engine, end to end, with the network replaced by canned provider responses. */
import assert from 'node:assert/strict';
import { parseLrc, parsePlain } from '../server/lyrics/parse/lrc.js';
import { parseYrc, parseKrc, parseQrc } from '../server/lyrics/parse/karaoke.js';
import { parsePayload } from '../server/lyrics/parse/envelope.js';
import { cleanTitle, cleanIsrc } from '../server/lyrics/text.js';
import { sheetScore, tierOf } from '../server/lyrics/model.js';
import { joinMarks, respaced, present } from '../server/lyrics/shape.js';
import { bestHit } from '../server/lyrics/verify.js';
import { parseTTML } from '../server/lyrics/parse/ttml.js';
import { GLOBAL_HTTP_CACHE } from '../server/lyrics/io.js';

/* ---- parsers ---- */
const lrc = parseLrc('[ar:x]\n[00:10.00]hello\n[00:12.50][01:00.00]world\n');
assert.equal(lrc.length, 3); assert.equal(lrc[1].timestamp, 12500); assert.equal(lrc[2].timestamp, 60000);
const enh = parseLrc('[00:27.39]<00:27.39>I <00:27.54>been <00:27.74>tryna');
assert.equal(enh[0].isWordSynced, true); assert.equal(enh[0].text.length, 3);
assert.equal(parsePlain('[Chorus]\nla la\n(oh)\n[ar:x]')[0].section, true);
assert.equal(parsePlain('[Chorus]\nla la\n(oh)').length, 3);
assert.equal(parseYrc('[1000,2000](1000,500,0)hel(1500,500,0)lo').at(0).text.length, 2);
assert.equal(parseKrc('[1000,2000]<0,500,0>hel<500,500,0>lo').at(0).text[1].timestamp, 1500);
assert.equal(parseQrc('[ti:T]\n[1000,2000]hel(1000,500)lo(1500,500)').lines[0].text.length, 2);
assert.ok(parsePayload(JSON.stringify({ lyrics: '[00:01.00]hi' })).lines.length === 1);
assert.equal(parsePayload(JSON.stringify({ error: 'nope', lyrics: 'x' })), null);

/* ---- TTML (Apple-style, per-syllable, with a timed adlib) ---- */
const ttml = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xml:lang="en"><head><metadata><ttm:agent type="person" xml:id="v1"/></metadata></head><body><div><p begin="0:01.000" end="0:03.000" ttm:agent="v1"><span begin="0:01.000" end="0:01.500">Hel</span><span begin="0:01.500" end="0:02.000">lo </span><span begin="0:02.000" end="0:03.000">world</span></p></div></body></tt>`;
const parsedTtml = parseTTML(ttml);
assert.equal(parsedTtml.lines.length, 1); assert.equal(parsedTtml.lines[0].isWordSynced, true);
assert.equal(parsedTtml.lines[0].text.map((t) => t.text).join(''), 'Hello world');
assert.equal(parseTTML('<html></html>'), null);

/* ---- names ---- */
assert.equal(cleanTitle('Dracula (feat. JENNIE)'), 'Dracula');
assert.equal(cleanTitle('Tum Hi Ho (From "Aashiqui 2")'), 'Tum Hi Ho');
assert.equal(cleanTitle('Song (Remix)'), 'Song (Remix)', 'a remix is a different recording and must stay');
assert.equal(cleanTitle('Song (Official Video)'), 'Song');
assert.equal(cleanIsrc('us-abc-12-34567'), 'USABC1234567'); assert.equal(cleanIsrc('../x'), null);
const hits = [{ title: 'Song (Live)', artist: 'A', duration: 200 }, { title: 'Song', artist: 'A', duration: 201 }];
assert.equal(bestHit(hits, { title: 'Song', artist: 'A', duration: 200 }).title, 'Song');

/* ---- scoring: tier always beats provider ---- */
const w = { source: 'x', providerId: 'lrclib', lines: [{ isWordSynced: true, timestamp: 1, endtime: 3, text: [{ text: 'a', timestamp: 1, endtime: 2 }, { text: 'b', timestamp: 2, endtime: 3 }] }] };
const l = { source: 'y', providerId: 'amll', lines: [{ isWordSynced: false, timestamp: 1, endtime: 3, text: [{ text: 'a', timestamp: 1, endtime: 3 }] }] };
assert.equal(tierOf(w), 'word'); assert.equal(tierOf(l), 'line'); assert.ok(sheetScore(w) > sheetScore(l));

/* ---- Indic integrity ---- */
assert.equal(joinMarks([{ text: 'क', endtime: 1 }, { text: 'ि', endtime: 2 }])[0].text, 'कि');
assert.equal(respaced([{ text: 'तुमहि', timestamp: 0, endtime: 1 }, { text: 'आहो', timestamp: 1, endtime: 2 }], 'तुम हिआ हो').map((s) => s.text).join(''), 'तुम हिआ हो');
const long = present({ source: 's', lines: [{ text: [{ text: 'word '.repeat(30).trim(), timestamp: 0, endtime: 6000 }], timestamp: 0, endtime: 6000, isWordSynced: false, background: false, backgroundText: [], oppositeTurn: false }] });
assert.ok(long.lines.length > 2, 'a paragraph is cut into screen lines');

/* ---- the engine, with canned network ---- */
const SONG = new URLSearchParams({ title: 'Test Song', artist: 'Test Artist', album: 'Alb', duration: '200', isrc: '' });
const lrcWord = '[00:01.00]<00:01.00>Hello <00:01.50>there <00:02.00>friend\n[00:04.00]<00:04.00>Second <00:04.50>line <00:05.00>here';
const lrcLine = '[00:01.00]Hello there friend\n[00:04.00]Second line here';
let calls = [];
let mode = 'word';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const u = String(url); calls.push(u);
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  if (u.includes('unison.boidu.dev')) return mode === 'word' ? json({ success: true, data: { lyrics: lrcWord, format: 'lrc', syncType: 'wordsync' } }) : json({ success: false });
  if (u.includes('lrclib.net/api/get')) return json({ trackName: 'Test Song', artistName: 'Test Artist', duration: 200, syncedLyrics: lrcLine });
  if (u.includes('lrclib.net/api/search')) return json([{ trackName: 'Test Song', artistName: 'Test Artist', albumName: 'Alb', duration: 200, syncedLyrics: lrcLine }]);
  if (u.includes('api.lyrics.ovh')) return json({ lyrics: 'plain one\nplain two' });
  return new Response('nope', { status: 404 });
};

const { fetchLyrics } = await import('../server/lyrics/engine.js');
const p = Object.fromEntries(SONG); p.duration = 200;
const t0 = Date.now();
let r = await fetchLyrics({ ...p, title: 'Test Song (feat. X)' });
assert.equal(r.status, 'ok'); assert.equal(r.primary.isWordSynced, true, 'word-synced Unison beats line-synced LRCLIB');
assert.equal(r.primary.source, 'Unison');
console.log('word answer in', Date.now() - t0, 'ms; alternates:', r.alternates);

mode = 'line';
GLOBAL_HTTP_CACHE.clear();
r = await fetchLyrics({ ...p, title: 'Other Song', artist: 'Test Artist' }, { refresh: true });
// Other Song: LRCLIB candidates are filtered by the matcher (different title) -> falls to words-only
assert.ok(r === null || r.status === 'ok');

mode = 'line';
GLOBAL_HTTP_CACHE.clear();
r = await fetchLyrics({ ...p }, { refresh: true });
assert.equal(r.status, 'ok'); assert.equal(r.primary.isSynced, true);
assert.equal(r.primary.source, 'LRCLIB'); assert.equal(r.upgrading, true, 'a line answer keeps hunting for word timing');
await new Promise((res) => setTimeout(res, 300));
const again = await fetchLyrics({ ...p });
console.log('after upgrade hunt:', again.upgrading, again.primary.source);

globalThis.fetch = realFetch;

// shape.js: splitRow must not leave a 1-word orphan tail or split mid-word
const longLineText = 'I have been waiting for this moment all my life tonight';
const shapedLine = present({
  source: 'Test',
  lines: [{ timestamp: 1000, endtime: 5000, text: [{ text: longLineText, timestamp: 1000, endtime: 5000 }] }],
});
assert.equal(shapedLine.lines.length, 1, '55-char line should stay 1 line rather than leaving an orphan word');

const veryLongLine = 'When the lights go down in the city and the music starts playing tonight for us';
const shapedVeryLong = present({
  source: 'Test',
  lines: [{ timestamp: 1000, endtime: 6000, text: [{ text: veryLongLine, timestamp: 1000, endtime: 6000 }] }],
});
assert.ok(shapedVeryLong.lines.every((l) => l.text.map((p) => p.text).join('').trim().length >= 14), 'no short orphan tail');

// Verify all requested providers are registered and resolve via providerFor()
const { providerFor } = await import('../server/lyrics/providers/index.js');
for (const name of ['Lastwave', 'Unison', 'BetterLyrics', 'LyricsPlus', 'BiniLyrics', 'Lrcmux', 'PaxSenix', 'LRCLIB', 'LrcApi']) {
  assert.ok(providerFor(name), `providerFor('${name}') must resolve`);
}
assert.equal(providerFor('SimpMusic'), null, 'SimpMusic should remain removed');

// Verify Lastwave word-synced + isBg parser
const lw = providerFor('Lastwave');
const lwRes = await lw.run(
  { title: 'Space Song', artist: 'Beach House', duration: 318 },
  {
    json: async () => ({
      title: 'Space Song',
      artist: 'Beach House',
      durationMs: 318000,
      syncType: 'word',
      lines: [
        { start: 1000, end: 3000, text: 'Hello world', isBg: false, words: [{ text: 'Hello ', start: 1000 }, { text: 'world', start: 2000 }] },
        { start: 3200, end: 4200, text: '(ooh)', isBg: true, words: [{ text: '(ooh)', start: 3200 }] },
      ],
    }),
  },
);
assert.equal(lwRes?.lines?.length, 2);
assert.equal(lwRes.lines[0].isWordSynced, true);
assert.equal(lwRes.lines[0].text[0].endtime, 2000);
assert.equal(lwRes.lines[1].background, true);

// Verify Lrcmux word-synced parser (ISRC path)
const lm = providerFor('Lrcmux');
let seenLrcmuxUrl = '';
const lmRes = await lm.run(
  { title: 'Space Song', artist: 'Beach House', isrc: 'USSUB1512203' },
  {
    json: async (url) => {
      seenLrcmuxUrl = url;
      return {
        track: { title: 'Space Song', artist: 'Beach House', isrc: 'USSUB1512203', duration: 318000 },
        meta: { level: 'word' },
        lines: [
          { text: 'It was late', start: 5000, end: 7000, words: [{ text: 'It ', start: 5000, end: 5400 }, { text: 'was ', start: 5400, end: 5900 }, { text: 'late', start: 5900, end: 7000 }] },
        ],
      };
    },
  },
);
assert.ok(seenLrcmuxUrl.includes('isrc=USSUB1512203'), 'Lrcmux should query by ISRC first');
assert.equal(lmRes?.lines?.length, 1);
assert.equal(lmRes.lines[0].isWordSynced, true);
assert.equal(lmRes.isrc, 'USSUB1512203');

// Verify PaxSenix skips cleanly with zero network calls when PAXSENIX_API_KEY is unset
const prevPaxKey = process.env.PAXSENIX_API_KEY;
delete process.env.PAXSENIX_API_KEY;
let paxCalled = false;
const paxRes = await providerFor('PaxSenix').run(
  { title: 'Space Song', artist: 'Beach House' },
  { json: async () => { paxCalled = true; return null; } },
);
assert.equal(paxRes, null);
assert.equal(paxCalled, false, 'PaxSenix must not make HTTP calls without PAXSENIX_API_KEY');
if (prevPaxKey !== undefined) process.env.PAXSENIX_API_KEY = prevPaxKey;

console.log('lyrics tests passed');
process.exit(0);

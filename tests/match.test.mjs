/* match.test.mjs — unit tests for recording & official MV matching. */
import assert from 'node:assert/strict';
import {
  best, ranked, score, queries, searchableTitle, parseTitle, romajiOf, sharesArtist,
  hasConflictingAlbums, uniquelyMostCreditedCloseMatch, isSevereMismatch, secondsOf,
  bestOfficialAudioForVideo, withinSeconds,
} from '../server/match.js';
import { pickBestMusicVideo } from '../server/yt.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`); };
const T = (title, artist = '', durationSec = null, album = null, isExplicit = null, isVideo = false) =>
  ({ title, artist, durationSec, album, isExplicit, isVideo });

test('title packaging & version markers', () => {
  assert.equal(searchableTitle('Track Name Full Song'), 'track name');
  assert.equal(searchableTitle('Track Name (From "Film")'), 'track name');
  assert.equal(searchableTitle('Track Name Instrumental'), 'track name instrumental');
  const cand = T('Track Name', 'Artist A, Artist B', 264, 'Film');
  assert.equal(best([cand], T('Track Name (From "Film")', 'Artist A', 264)), cand);
});

test('version & twin refusals (live, karaoke, instrumental)', () => {
  assert.equal(score(T('Song (Live at Arena)', 'X', 200), T('Song', 'X', 200)), null);
  assert.equal(score(T('Song', 'X', 200), T('Song (Live at Arena)', 'X', 200)), null);
  assert.equal(score(T('Song (Karaoke)', 'X', 200), T('Song', 'X', 200)), null);
  assert.equal(score(T('Song', 'X', 200, 'Song (Instrumental Edition)'), T('Song', 'X', 200, 'Song')), null);
  assert.ok(score(T('Song (Album Version)', 'X', 200), T('Song', 'X', 200)) != null);
  assert.ok(score(T('Song (Radio Edit)', 'X', 200), T('Song', 'X', 200)) != null);
});

test('credit matching & exact runtime vouching', () => {
  const target = T('Song', 'Singer A', 233);
  assert.ok(score(T('Song', 'Composer B', 233), target) != null);
  assert.equal(score(T('Song (Remix)', 'Composer B', 233), target), null);
  assert.equal(score(T('Song', 'Cover Band', 90), target), null);
  assert.equal(score(T('Song', 'Someone Else'), T('Song', 'Singer A')), null);

  const credited = T('Song', 'Singer A', 201);
  const vouched = T('Song', 'Composer B', 200);
  assert.equal(ranked([vouched, credited], T('Song', 'Singer A', 200))[0], credited);
});

test('video-to-audio matching rules', () => {
  const video = T('Song (Official Video)', 'Artist A', 211, null, null, true);
  assert.equal(score(T('Song', 'Other Singer', 210), video), null);
  assert.ok(score(T('Song', 'Artist A', 260), video) != null);

  const single = T('Song', 'Artist A', 195, 'Debut Album');
  const live = T('Song (Live)', 'Artist A', 240);
  const cover = T('Song', 'Tribute Band', 195);
  assert.equal(bestOfficialAudioForVideo([live, cover, single], video), single);
});

test('duration semantics & bounds', () => {
  assert.equal(score(T('Song', 'X', 600), T('Song', 'X', 200)), null);
  assert.ok(score(T('Song', 'X', 210), T('Song', 'X', 200)) != null);
  const drifted = score(T('Song', 'X', 231), T('Song', 'X', 200));
  assert.ok(drifted != null && drifted < score(T('Song', 'X', 210), T('Song', 'X', 200)));
  assert.equal(score(T('Song', 'Other', 210), T('Song', 'Real', 200)), null);
  assert.ok(score(T('Song', 'Other', 201), T('Song', 'Real', 200)) != null);
  assert.ok(isSevereMismatch(302, 209));
  assert.ok(!isSevereMismatch(302, 300));
  assert.equal(secondsOf('3:45'), 225);
  assert.equal(secondsOf('1:02:03'), 3723);
  assert.equal(secondsOf('nonsense'), null);
  assert.ok(!withinSeconds(T('Song', 'X'), T('Song', 'X', 200), 2));
  assert.ok(withinSeconds(T('Song', 'X', 201), T('Song', 'X', 200), 2));
});

test('artist credits, explicit flag & album disambiguation', () => {
  assert.ok(sharesArtist('Artist A', 'Artist A, Artist B'));
  assert.ok(!sharesArtist('Queen', 'Queensrÿche'));
  assert.ok(sharesArtist('A. R. Rahman', 'AR Rahman'));
  assert.ok(score(T('Song', '', 200), T('Song', 'X', 200)) != null);

  assert.equal(score(T('Song', 'X', 200, null, false), T('Song', 'X', 200, null, true)), null);
  assert.ok(score(T('Song', 'X', 200, null, true), T('Song', 'X', 200, null, true)) != null);

  const target = T('Song', 'Artist A', 211);
  const a = T('Song', 'Artist A', 210, 'Studio Album');
  const b = T('Song', 'Artist A', 212, 'Compilation');
  assert.ok(hasConflictingAlbums([a, b], target));
  assert.equal(uniquelyMostCreditedCloseMatch([a, b], target), null);
  const fuller = T('Song', 'Artist A, Artist B', 211, 'Studio Album');
  assert.equal(uniquelyMostCreditedCloseMatch([fuller, b], target), fuller);
  assert.equal(ranked([T('Song', 'X', 201, 'Greatest Hits'), T('Song', 'X', 205, 'Album One')], T('Song', 'X', 200, 'Album One'))[0].album, 'Album One');
});

test('scripts, romaji & query sanitization', () => {
  assert.equal(romajiOf('コイコガレ'), 'koikogare');
  assert.ok(score(T('Koi Kogare', 'Artist', 250), T('コイコガレ', 'Artist', 250)) != null);
  assert.ok(queries(T('コイコガレ', 'Artist')).includes('koikogare'));
  assert.equal(parseTitle('紅蓮華 - LiSA', 'LiSA').core, '紅蓮華');
  assert.ok(parseTitle('मैं हूँ हीरो').core.length > 0);
  const qs = queries(T('Track Name (From "Film") [Official Video]', 'Artist A, Artist B'));
  assert.equal(qs[0], 'track name artist a');
  assert.equal(qs[1], 'track name');
});

test('official MV picker filters spoofed channels, montage/lyrics & album sequels', () => {
  const v = (id, title, author, dur = 210, isArtist = false) => ({
    id,
    title: { text: title },
    author: { name: author, is_verified_artist: isArtist },
    duration: { seconds: dur },
  });

  const official = v('off1', 'Artist A - Track Name (Official Music Video)', 'ArtistAVEVO', 215);
  const spoof = v('bad1', 'Artist A - Track Name (Official Video) -VEVO', 'YouTube VeVo', 215);
  const montage = v('bad2', 'Artist A - Track Name (Montage)', 'ArtistAVEVO', 215);
  const lyrics = v('bad3', 'Artist A - Track Name (Lyrics)', 'Lyrics Channel', 210);
  const picked = pickBestMusicVideo([spoof, montage, lyrics, official], {
    cleanTitle: 'Track Name',
    cleanArtist: 'Artist A',
    album: 'Album 2',
    targetDuration: 210,
  });
  assert.equal(picked?.id, 'off1');

  const numArtistMv = v('off2', '2 Artist - Night Drive (Official Music Video)', '2 Artist', 200, true);
  assert.equal(pickBestMusicVideo([numArtistMv], {
    cleanTitle: 'Night Drive',
    cleanArtist: '2 Artist',
    album: 'Debut',
    targetDuration: 205,
  })?.id, 'off2');
});

console.log(`\nmatch.test.mjs: ${passed} test groups passed`);

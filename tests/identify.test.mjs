/* identify.test.mjs — unit tests for song identity verification & explicitness. */
import assert from 'node:assert/strict';
import { selectBestIdentityCandidate, isLabelish } from '../server/identify.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`); };

test('rejects live/remix/karaoke/sequel candidates even when no studio match exists', () => {
  const onlyLive = [
    { source: 'itunes', title: 'Blinding Lights (Live)', artist: 'The Weeknd', album: 'Live', duration: 200, isrc: 'LIVE1', isExplicit: false },
  ];
  assert.equal(selectBestIdentityCandidate({ title: 'Blinding Lights', artist: 'The Weeknd', duration: 200 }, onlyLive), null);

  const onlySequel = [
    { source: 'deezer', title: 'Awarapan 2', artist: 'Pritam', album: 'Awarapan 2', duration: 240, isrc: 'SEQ1', isExplicit: false },
  ];
  assert.equal(selectBestIdentityCandidate({ title: 'Awarapan', artist: 'Pritam', duration: 240 }, onlySequel), null);

  const onlyBlacklisted = [
    { source: 'itunes', title: 'Blinding Lights (Nightcore)', artist: 'Random', album: 'Edits', duration: 200, isrc: 'BLK1', isExplicit: false },
  ];
  assert.equal(selectBestIdentityCandidate({ title: 'Blinding Lights', artist: 'The Weeknd', duration: 200 }, onlyBlacklisted), null);
});

test('respects explicit flag and does not substitute clean for explicit', () => {
  const candidates = [
    { source: 'itunes', title: 'Starboy', artist: 'The Weeknd', album: 'Starboy', duration: 230, isrc: 'CLEAN1', isExplicit: false },
    { source: 'deezer', title: 'Starboy', artist: 'The Weeknd', album: 'Starboy', duration: 230, isrc: 'EXP1', isExplicit: true },
  ];
  const resExp = selectBestIdentityCandidate({ title: 'Starboy', artist: 'The Weeknd', duration: 230, isExplicit: true }, candidates);
  assert.equal(resExp?.isrc, 'EXP1');
  assert.equal(resExp?.canonical.explicit, true);

  const onlyClean = [candidates[0]];
  assert.equal(selectBestIdentityCandidate({ title: 'Starboy', artist: 'The Weeknd', duration: 230, isExplicit: true }, onlyClean), null);
});

test('recovers real artist when query artist is a label or channel', () => {
  assert.ok(isLabelish('T-Series'));
  const cands = [
    { source: 'itunes', title: 'Tum Hi Ho', artist: 'Arijit Singh', album: 'Aashiqui 2', duration: 262, isrc: 'IN123', isExplicit: false },
  ];
  const res = selectBestIdentityCandidate({ title: 'Tum Hi Ho', artist: 'T-Series', duration: 262 }, cands);
  assert.equal(res?.canonical.artist, 'Arijit Singh');
  assert.equal(res?.isrc, 'IN123');
  assert.ok(res?.confidence >= 0.9);
});

test('prefers ISRC agreed upon by two independent sources', () => {
  const cands = [
    { source: 'itunes', title: 'Track One', artist: 'Artist X', album: 'Album X', duration: 210, isrc: 'ISRC_BAD', isExplicit: false },
    { source: 'deezer', title: 'Track One', artist: 'Artist X', album: 'Album X', duration: 210, isrc: 'ISRC_GOOD', isExplicit: false },
    { source: 'lrcred', title: 'Track One', artist: 'Artist X', album: 'Album X', duration: 210, isrc: 'ISRC_GOOD', isExplicit: false },
  ];
  const res = selectBestIdentityCandidate({ title: 'Track One', artist: 'Artist X', duration: 210 }, cands);
  assert.equal(res?.isrc, 'ISRC_GOOD');
});

console.log(`\nidentify.test.mjs: ${passed} test groups passed`);

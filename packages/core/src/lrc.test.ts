import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeLrcIndex, hasSyncedTags, parseLrc } from './lrc';

test('parseLrc ignores empty, missing and untagged (plain) lyrics', () => {
  assert.deepEqual(parseLrc(''), []);
  assert.deepEqual(parseLrc(null), []);
  assert.deepEqual(parseLrc(undefined), []);
  assert.deepEqual(parseLrc('just a line\nwith no timestamps'), []);
});

test('parseLrc turns [mm:ss(.cc)] cues into ordered {at,text}', () => {
  const lines = parseLrc('[00:12.30] hello\n[00:15] world');
  assert.deepEqual(lines, [
    { at: 12.3, text: 'hello' },
    { at: 15, text: 'world' },
  ]);
});

test('parseLrc expands multiple cues that share one text', () => {
  const lines = parseLrc('[00:01.00][00:30.00] la la');
  assert.deepEqual(lines, [
    { at: 1, text: 'la la' },
    { at: 30, text: 'la la' },
  ]);
});

test('parseLrc skips metadata-only lines and strips every bracket tag from text', () => {
  const lines = parseLrc('[ar:Someone]\n[00:02] [verse] sing it');
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], { at: 2, text: 'sing it' });
});

test('parseLrc sorts cues that arrive out of order', () => {
  const lines = parseLrc('[01:00] late\n[00:05] early');
  assert.deepEqual(lines.map((l) => l.at), [5, 60]);
});

test('hasSyncedTags detects only real timestamps', () => {
  assert.equal(hasSyncedTags('[00:10] x'), true);
  assert.equal(hasSyncedTags('[ar:x]'), false);
  assert.equal(hasSyncedTags('no tags'), false);
  assert.equal(hasSyncedTags(null), false);
});

test('activeLrcIndex is -1 before the first cue and tracks the last passed one', () => {
  const lines = parseLrc('[00:10] one\n[00:20] two\n[00:30] three');
  assert.equal(activeLrcIndex([], 99), -1);
  assert.equal(activeLrcIndex(lines, 5), -1);
  assert.equal(activeLrcIndex(lines, 10), 0);
  assert.equal(activeLrcIndex(lines, 19), 0);
  assert.equal(activeLrcIndex(lines, 25), 1);
  assert.equal(activeLrcIndex(lines, 999), 2);
});

test('activeLrcIndex lights a line up within the lead window', () => {
  const lines = parseLrc('[00:10.00] cue');
  assert.equal(activeLrcIndex(lines, 9.9), 0, 'within 0.25s lead');
  assert.equal(activeLrcIndex(lines, 9.5), -1, 'outside the lead window');
});

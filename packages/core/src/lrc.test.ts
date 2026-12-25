import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeLrcIndex, activeLrcWord, hasSyncedTags, hasWordTags, parseLrc, parseWordTags } from './lrc';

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

test('parseLrc drops cues that carry no letter or digit', () => {
  const lines = parseLrc('[00:01.00] hello\n[00:02.00] }\n[00:03.00] -\n[00:04.00] world');
  assert.deepEqual(lines.map((l) => l.text), ['hello', 'world']);
});

test('parseLrc expands multiple cues that share one text', () => {
  const lines = parseLrc('[00:01.00][00:30.00] la la');
  assert.deepEqual(lines, [
    { at: 1, text: 'la la' },
    { at: 30, text: 'la la' },
  ]);
});

test('parseLrc splits inline cues that share one physical line', () => {
  const lines = parseLrc('[00:00.230]Ayo, A-Mine [00:01.430]Animé [00:02.810]Anemone');
  assert.deepEqual(lines, [
    { at: 0.23, text: 'Ayo, A-Mine' },
    { at: 1.43, text: 'Animé' },
    { at: 2.81, text: 'Anemone' },
  ]);
});

test('parseLrc keeps bracketed non-time text in inline lines and drops trailing empty tags', () => {
  const lines = parseLrc('[00:05.00](Yeah) hit up my baby girl (woo) [00:12.85]\'Cause I thought [00:20.00] ');
  assert.deepEqual(lines, [
    { at: 5, text: '(Yeah) hit up my baby girl (woo)' },
    { at: 12.85, text: '\'Cause I thought' },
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

test('word-level LRC keeps timed words and strips their tags from the line text', () => {
  const raw = '[00:12.00]<00:12.00>hello<00:12.50> world';
  assert.equal(hasWordTags(raw), true);
  assert.equal(hasWordTags('[00:12] plain'), false);
  const lines = parseLrc(raw);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].at, 12);
  assert.equal(lines[0].text, 'hello world');
  assert.deepEqual(lines[0].words, [
    { text: 'hello', at: 12, until: 12.5 },
    { text: 'world', at: 12.5, until: 13.1 },
  ]);
});

test('parseWordTags bounds the last word and ignores empty segments', () => {
  const words = parseWordTags('<00:01.00>one<00:01.50><00:02.00>two');
  assert.deepEqual(words.map((w) => w.text), ['one', 'two']);
  assert.equal(words[0].until, 2, 'a skipped tag still bounds the word');
  assert.ok(words[1].until > words[1].at);
});

test('activeLrcWord tracks the audible word and returns -1 without cues', () => {
  const line = parseLrc('[00:12.00]<00:12.00>hello<00:12.50> world')[0];
  assert.equal(activeLrcWord(line, 11.9), -1);
  assert.equal(activeLrcWord(line, 12), 0);
  assert.equal(activeLrcWord(line, 12.4), 0);
  assert.equal(activeLrcWord(line, 12.5), 1);
  assert.equal(activeLrcWord(line, 99), -1);
  assert.equal(activeLrcWord(undefined, 12), -1);
  assert.equal(activeLrcWord({ at: 1, text: 'plain' }, 1), -1);
});

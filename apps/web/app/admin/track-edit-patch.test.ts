import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lyricsPatch } from './track-edit-patch';

test('metadata-only save does not write lyrics from an unhydrated public DTO', () => {
  assert.deepEqual(lyricsPatch('', false), {});
  assert.deepEqual(lyricsPatch('new lyrics', true), { syncedLyrics: 'new lyrics' });
  assert.deepEqual(lyricsPatch('', true), { syncedLyrics: null });
});

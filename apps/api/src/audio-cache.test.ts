import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioCacheMetaPath, audioContentTypeFromResponse } from './audio-cache';

test('audioContentTypeFromResponse accepts audio types and video/mp4 only', () => {
  assert.equal(audioContentTypeFromResponse('audio/mpeg'), 'audio/mpeg');
  assert.equal(audioContentTypeFromResponse('audio/mp4; codecs="mp4a"'), 'audio/mp4');
  assert.equal(audioContentTypeFromResponse('video/mp4'), 'audio/mp4');
  assert.equal(audioContentTypeFromResponse('AUDIO/OGG'), 'audio/ogg');
  assert.equal(audioContentTypeFromResponse('text/html'), null);
  assert.equal(audioContentTypeFromResponse('application/json'), null);
  assert.equal(audioContentTypeFromResponse('application/octet-stream'), null);
  assert.equal(audioContentTypeFromResponse(null), null);
});

test('audioCacheMetaPath replaces the audio extension with .meta', () => {
  assert.equal(audioCacheMetaPath('/tmp/cache/deadbeef.m4a'), '/tmp/cache/deadbeef.meta');
  assert.equal(audioCacheMetaPath('/tmp/cache/deadbeef.mp3'), '/tmp/cache/deadbeef.meta');
  assert.equal(audioCacheMetaPath('/tmp/cache/deadbeef'), '/tmp/cache/deadbeef.meta');
});

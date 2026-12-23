import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { localizeAudioInput } from './local-audio-input';
import { ensureCachedAudio } from '../audio-cache';
test('HLS keys and segments are localized; remote ffmpeg inputs are rejected', async () => {
  const requested: string[] = [];
  const result = await localizeAudioInput('https://example.test/list.m3u8', async (url) => {
    requested.push(String(url));
    return new Response(String(url).endsWith('m3u8') ? '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST' : 'fixture');
  });
  try {
    const manifest = await fs.readFile(result.input, 'utf8');
    assert.equal(manifest.includes('https:'), false);
    assert.deepEqual(requested, ['https://example.test/list.m3u8', 'https://example.test/key', 'https://example.test/segment.ts']);
    await assert.rejects(() => ensureCachedAudio('fixture', 'https://example.test/a', []), /local file/);
  } finally { await result.cleanup(); }
});
test('cyclic HLS manifests fail bounded', async () => {
  await assert.rejects(() => localizeAudioInput('https://example.test/list', async () => new Response('#EXTM3U\nlist')), /cyclic/);
});

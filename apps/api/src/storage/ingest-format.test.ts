import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../db';
import { ingestAudioFile, sniffAudioExtension } from './ingest';

test('sniffAudioExtension recognises the containers audio-cache can store', () => {
  const bytes = (...parts: Array<string | number[]>) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))));
  assert.equal(sniffAudioExtension(bytes('ID3', [4, 0, 0])), 'mp3');
  assert.equal(sniffAudioExtension(bytes([0xff, 0xfb, 0x90, 0x64])), 'mp3');
  assert.equal(sniffAudioExtension(bytes([0xff, 0xf1, 0x50, 0x80])), 'aac');
  assert.equal(sniffAudioExtension(bytes([0, 0, 0, 0x20], 'ftypM4A ')), 'm4a');
  assert.equal(sniffAudioExtension(bytes('OggS', [0, 2, 0, 0])), 'ogg');
  assert.equal(sniffAudioExtension(bytes('fLaC', [0, 0, 0, 34])), 'flac');
  assert.equal(sniffAudioExtension(bytes('RIFF', [0, 0, 0, 0], 'WAVE')), 'wav');
  assert.equal(sniffAudioExtension(bytes([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])), 'weba');
  assert.equal(sniffAudioExtension(bytes('plain text')), null);
  assert.equal(sniffAudioExtension(bytes([1, 2])), null);
});

test('ingestAudioFile trusts the real bytes over a misleading .mp3 filename', async (t) => {
  if (!process.env.DATABASE_URL) return t.skip('needs DATABASE_URL');
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    return t.skip('database unreachable');
  }
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ingest-sniff-'));
  const file = path.join(dir, 'cached-audio.mp3');
  const head = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), Buffer.alloc(400, 7)]);
  await fsp.writeFile(file, head);
  let objectId: string | null = null;
  try {
    const res = await ingestAudioFile({ filePath: file, bitrate: 128, backends: { hot: null, master: null } });
    objectId = res.objectId;
    assert.equal(res.ext, 'm4a');
    assert.ok(res.key.endsWith('.m4a'), `key should end with .m4a, got ${res.key}`);
    assert.equal(res.replicas.length, 0);
    const obj = await prisma.mediaObject.findUniqueOrThrow({ where: { id: res.objectId } });
    assert.equal(obj.ext, 'm4a');
    assert.equal(obj.mimeType, 'audio/mp4');
  } finally {
    if (objectId) await prisma.mediaObject.deleteMany({ where: { id: objectId } }).catch(() => undefined);
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

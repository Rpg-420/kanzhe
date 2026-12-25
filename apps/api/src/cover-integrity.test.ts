import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { prisma } from './db';

test('cover budget never deletes a referenced asset and missing local paths are not returned', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kanzhe-cover-fixture-'));
  process.env.KANZHE_COVER_DIR = dir;
  const { COVER_DIR, pruneCoverStore, resolveAndMirrorCover, registerCoverRoutes } = await import('./covers');
  const name = `${crypto.randomBytes(16).toString('hex')}.jpg`;
  const file = path.join(COVER_DIR, name);
  const url = `/api/v1/covers/${name}`;
  await fs.mkdir(COVER_DIR, { recursive: true });
  await fs.writeFile(file, 'fixture');
  const findMany = prisma.track.findMany;
  const artists = prisma.artist.findMany;
  const shows = prisma.podcastShow.findMany;
  const episodes = prisma.podcastEpisode.findMany;
  const playlists = prisma.playlist.findMany;
  const fetchImpl = globalThis.fetch;
  Object.assign(prisma.track, { findMany: async () => [{ coverUrl: url }] });
  Object.assign(prisma.artist, { findMany: async () => [] });
  Object.assign(prisma.podcastShow, { findMany: async () => [] });
  Object.assign(prisma.podcastEpisode, { findMany: async () => [] });
  Object.assign(prisma.playlist, { findMany: async () => [] });
  globalThis.fetch = async () => new Response('{}', { status: 503 });
  try {
    await pruneCoverStore(1);
    assert.equal(await fs.stat(file).then(() => true, () => false), true);
    await fs.rm(file, { force: true });
    assert.notEqual(await resolveAndMirrorCover(url, '', ''), url);
    const Fastify = (await import('fastify')).default;
    const app = Fastify();
    await registerCoverRoutes(app);
    const placeholder = await app.inject({ method: 'GET', url: '/api/v1/covers/missingfixture0001.jpg' });
    assert.equal(placeholder.statusCode, 200);
    assert.equal(placeholder.headers['content-type'], 'image/png');
    assert.equal(placeholder.headers['cache-control'], 'public, max-age=300');
    assert.deepEqual(placeholder.rawPayload.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    await app.close();
  } finally {
    prisma.track.findMany = findMany;
    prisma.artist.findMany = artists;
    prisma.podcastShow.findMany = shows;
    prisma.podcastEpisode.findMany = episodes;
    prisma.playlist.findMany = playlists;
    globalThis.fetch = fetchImpl;
    await fs.rm(dir, { recursive: true, force: true });
    delete process.env.KANZHE_COVER_DIR;
  }
});

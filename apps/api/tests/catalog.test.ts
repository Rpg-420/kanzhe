import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { prisma } from '../src/db';
import { registerArchiveRoutes } from '../src/archive';
import { registerPodcastRoutes } from '../src/podcasts';

// Run separately from the concurrent backup/restore suite.
test('archive ranks before paging, keeps all IDs and scopes source counts', async () => {
  const app = Fastify();
  await registerArchiveRoutes(app);
  const genre = randomUUID();
  try {
    await prisma.track.createMany({ data: Array.from({ length: 2042 }, (_, i) => ({
      genre, slug: `${genre}-${i}`, title: `${genre} ${i}`, artistName: i < 400 ? 'Other' : 'Qsample',
      createdAt: new Date(i < 400 ? 20000 : 10000), albumTitle: 'Qsample', source: 'TEST',
      streamUrl: '/api/v1/media/test', hiddenFromPublic: i === 2041,
    })) });
    const ids = new Set<string>();
    for (let offset = 0; offset <= 2040; offset += 40) {
      const response = await app.inject(`/api/v1/archive?genre=${genre}&search=Qsample&limit=40&offset=${offset}`);
      assert.equal(response.statusCode, 200);
      const { tracks, total, facets } = response.json();
      assert.equal(total, 2041);
      assert.equal(tracks.length, Math.min(40, total - offset));
      assert.deepEqual(facets.sources, [{ source: 'TEST', count: total }]);
      for (const track of tracks) {
        assert.equal(track.artistName, ids.size < 1641 ? 'Qsample' : 'Other');
        ids.add(track.id);
      }
    }
    assert.equal(ids.size, 2041);
  } finally {
    await prisma.track.deleteMany({ where: { genre } });
    await app.close();
  }
});

test('podcast counts only verified episodes and routes attached audio through its track', async () => {
  const app = Fastify();
  await registerPodcastRoutes(app);
  const id = randomUUID();
  try {
    await prisma.track.create({ data: { id, slug: id, title: id, artistName: 'Test', streamUrl: `/api/v1/media/${id}` } });
    await prisma.podcastShow.create({ data: { id, title: id, episodes: { create: [
      { title: 'unchecked', streamUrl: 'https://example.invalid/test' }, { title: 'linked', trackId: id },
      { title: 'missing', streamCheckedAt: new Date() },
    ] } } });
    const { show, episodes } = (await app.inject(`/api/v1/podcasts/${id}`)).json();
    assert.equal(show.episodeCount, 1);
    assert.equal(episodes[0].streamPath, `/api/v1/stream/${id}`);
    const list = async () => (await app.inject('/api/v1/podcasts')).json().shows.find((s: { id: string }) => s.id === id);
    assert.equal((await list()).episodeCount, 1);
    await prisma.track.update({ where: { id }, data: { hiddenFromPublic: true } });
    assert.equal(await list(), undefined);
  } finally {
    await prisma.podcastShow.deleteMany({ where: { id } });
    await prisma.track.deleteMany({ where: { id } });
    await app.close();
  }
});

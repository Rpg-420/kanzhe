import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerArchiveRoutes } from './archive';

test('GET /api/v1/albums/detail rejects missing title with 400', async () => {
  const app = Fastify();
  await registerArchiveRoutes(app);

  const res = await app.inject({ method: 'GET', url: '/api/v1/albums/detail' });
  assert.equal(res.statusCode, 400);

  await app.close();
});

test('registerArchiveRoutes registers /api/v1/archive and /api/v1/albums', async () => {
  const app = Fastify();
  await registerArchiveRoutes(app);

  assert.ok(app.hasRoute({ method: 'GET', url: '/api/v1/archive' }));
  assert.ok(app.hasRoute({ method: 'GET', url: '/api/v1/albums' }));
  assert.ok(app.hasRoute({ method: 'GET', url: '/api/v1/albums/detail' }));

  await app.close();
});

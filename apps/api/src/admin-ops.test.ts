import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerAdminOpsRoutes } from './admin-ops';

test('admin-ops routes reject unauthenticated callers with 403', async () => {
  const app = Fastify();
  await registerAdminOpsRoutes(app);

  const routes = [
    { method: 'GET' as const, url: '/api/v1/admin/system-health' },
    { method: 'GET' as const, url: '/api/v1/admin/comments' },
    { method: 'DELETE' as const, url: '/api/v1/admin/comments/nonexistent' },
    { method: 'GET' as const, url: '/api/v1/admin/rooms' },
    { method: 'DELETE' as const, url: '/api/v1/admin/rooms/nonexistent' },
  ];

  for (const r of routes) {
    const res = await app.inject({ method: r.method, url: r.url });
    assert.equal(res.statusCode, 403, `${r.method} ${r.url} should return 403 without auth`);
  }

  await app.close();
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { createSession } from './auth';
import { MEDIA_ROUTING_KEY } from './lib/media-routing';

/**
 * HTTP-level tests for the media-routing config surface:
 *   GET   /api/v1/config                      (public)
 *   PATCH /api/v1/admin/config/media-routing  (config:write)
 *
 * They need the live database (like http.test.ts) and are skipped without
 * `DATABASE_URL`. The test restores the previous `Config` value afterwards, so a
 * developer's own routing table is not lost.
 */
let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const EMAIL = `routing-admin-${stamp}@jamiomusic.test`;
let adminId: string | null = null;
let token = '';
let previous: string | null = null;

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;

  // config:write is a *sensitive* module — a plain user is refused, so the test
  // needs a real superadmin. Created directly (the register route hands out
  // superadmin only to the very first account).
  const admin = await prisma.user.create({
    data: { email: EMAIL, displayName: 'Routing Admin', passwordHash: 'not-used-by-this-test', role: 'superadmin' },
  });
  adminId = admin.id;
  token = (await createSession(admin.id)).token;
  const row = await prisma.config.findUnique({ where: { key: MEDIA_ROUTING_KEY } });
  previous = row?.value ?? null;
});

after(async () => {
  if (!db || !app) return;
  if (previous === null) await prisma.config.deleteMany({ where: { key: MEDIA_ROUTING_KEY } });
  else await prisma.config.upsert({ where: { key: MEDIA_ROUTING_KEY }, update: { value: previous }, create: { key: MEDIA_ROUTING_KEY, value: previous } });
  if (adminId) await prisma.user.deleteMany({ where: { id: adminId } });
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('GET /api/v1/config exposes an empty media-routing table by default', async () => {
  await prisma.config.deleteMany({ where: { key: MEDIA_ROUTING_KEY } });
  const res = await app!.inject({ method: 'GET', url: '/api/v1/config' });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { flags?: Record<string, unknown>; mediaRouting?: { hosts?: unknown } };
  assert.ok(body.flags, 'the flags the client already reads must stay');
  assert.deepEqual(body.mediaRouting, { mode: 'proxy', hosts: [] });
});

withDb('the config flags map only carries booleans, never settings', async () => {
  // `Config` also stores numbers and JSON. Coercing those into `flags` published
  // `false` for a setting that was never a flag, so a client could not tell
  // "disabled" from "not a flag".
  await prisma.config.upsert({
    where: { key: MEDIA_ROUTING_KEY },
    update: { value: '{"hosts":["cdn.example.com"]}' },
    create: { key: MEDIA_ROUTING_KEY, value: '{"hosts":["cdn.example.com"]}' },
  });
  await prisma.config.upsert({
    where: { key: 'auditRetentionDays' },
    update: { value: '30' },
    create: { key: 'auditRetentionDays', value: '30' },
  });
  const res = await app!.inject({ method: 'GET', url: '/api/v1/config' });
  const flags = (res.json() as { flags: Record<string, unknown> }).flags;
  assert.equal('mediaRouting' in flags, false, 'a JSON setting is not a boolean flag');
  assert.equal('auditRetentionDays' in flags, false, 'a number setting is not a boolean flag');
  assert.equal(typeof flags.registrationEnabled, 'boolean');
  assert.deepEqual((res.json() as { mediaRouting: { hosts: string[] } }).mediaRouting.hosts, ['cdn.example.com']);
  await prisma.config.deleteMany({ where: { key: 'auditRetentionDays' } });
  await prisma.config.deleteMany({ where: { key: MEDIA_ROUTING_KEY } });
});

withDb('PATCH media-routing refuses an anonymous caller and a plain user', async () => {
  const anon = await app!.inject({
    method: 'PATCH',
    url: '/api/v1/admin/config/media-routing',
    payload: { hosts: ['cdn.example.com'] },
  });
  assert.equal(anon.statusCode, 403);

  // A session that is valid but lacks config:write must be refused too.
  const plain = await prisma.user.create({
    data: { email: `routing-plain-${stamp}@jamiomusic.test`, displayName: 'Plain', passwordHash: 'x', role: 'user' },
  });
  try {
    const plainToken = (await createSession(plain.id)).token;
    const res = await app!.inject({
      method: 'PATCH',
      url: '/api/v1/admin/config/media-routing',
      headers: { authorization: `Bearer ${plainToken}` },
      payload: { hosts: ['cdn.example.com'] },
    });
    assert.equal(res.statusCode, 403);
  } finally {
    await prisma.user.deleteMany({ where: { id: plain.id } });
  }
});

withDb('PATCH media-routing rejects a host that is not a bare hostname', async () => {
  for (const hosts of [['https://cdn.example.com'], ['cdn.example.com/path'], ['CDN.example.com'], ['cdn.example.com', 'cdn.example.com']]) {
    const res = await app!.inject({
      method: 'PATCH',
      url: '/api/v1/admin/config/media-routing',
      headers: { authorization: `Bearer ${token}` },
      payload: { hosts },
    });
    assert.equal(res.statusCode, 400, `${JSON.stringify(hosts)} → ${res.body}`);
    assert.equal(typeof (res.json() as { error?: unknown }).error, 'string');
  }
  const missing = await app!.inject({
    method: 'PATCH',
    url: '/api/v1/admin/config/media-routing',
    headers: { authorization: `Bearer ${token}` },
    payload: {},
  });
  assert.equal(missing.statusCode, 400);
});

withDb('PATCH media-routing stores the table, serves it publicly and audits it', async () => {
  const hosts = ['cdn.example.com', 'media.example.org'];
  const res = await app!.inject({
    method: 'PATCH',
    url: '/api/v1/admin/config/media-routing',
    headers: { authorization: `Bearer ${token}` },
    payload: { hosts },
  });
  assert.equal(res.statusCode, 200, res.body);
  // No `mode` in the body → the previous mode is kept, and the default is
  // `proxy` (every stream on our gateway), never a silent switch to direct.
  assert.deepEqual(res.json(), { mediaRouting: { mode: 'proxy', hosts } });

  const pub = await app!.inject({ method: 'GET', url: '/api/v1/config' });
  assert.deepEqual((pub.json() as { mediaRouting: unknown }).mediaRouting, { mode: 'proxy', hosts });

  // An explicit mode is stored, and a later hosts-only patch must not reset it.
  const direct = await app!.inject({
    method: 'PATCH',
    url: '/api/v1/admin/config/media-routing',
    headers: { authorization: `Bearer ${token}` },
    payload: { mode: 'direct', hosts: ['cdn.example.com'] },
  });
  assert.equal(direct.statusCode, 200, direct.body);
  assert.deepEqual((direct.json() as { mediaRouting: unknown }).mediaRouting, { mode: 'direct', hosts: ['cdn.example.com'] });
  const hostsOnly = await app!.inject({
    method: 'PATCH',
    url: '/api/v1/admin/config/media-routing',
    headers: { authorization: `Bearer ${token}` },
    payload: { hosts },
  });
  assert.equal((hostsOnly.json() as { mediaRouting: { mode: string } }).mediaRouting.mode, 'direct', 'a hosts-only patch keeps the mode');

  const badMode = await app!.inject({
    method: 'PATCH',
    url: '/api/v1/admin/config/media-routing',
    headers: { authorization: `Bearer ${token}` },
    payload: { mode: 'sometimes', hosts },
  });
  assert.equal(badMode.statusCode, 400, badMode.body);
  assert.match((badMode.json() as { error: string }).error, /proxy.*direct/);

  const audit = await prisma.auditLog.findFirst({
    where: { action: 'config.media-routing', targetId: MEDIA_ROUTING_KEY },
    orderBy: { createdAt: 'desc' },
  });
  assert.ok(audit, 'the before/after must reach the audit trail');
  assert.equal(audit!.actorEmail, EMAIL);
  assert.deepEqual((audit!.after as { hosts: string[] }).hosts, hosts);
});

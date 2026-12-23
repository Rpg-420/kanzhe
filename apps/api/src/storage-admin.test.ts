import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { createSession } from './auth';

/**
 * HTTP-level tests for the Phase 5 storage admin surface + system-health block:
 *   GET  /api/v1/admin/storage/status
 *   POST /api/v1/admin/storage/sync
 *   POST /api/v1/admin/storage/doctor
 *   GET  /api/v1/admin/storage/usage
 *   GET  /api/v1/admin/system-health   (storagePlan block)
 * Anonymous and plain users are refused; superadmin sees counts only (no secrets).
 */
let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const EMAIL = `storage-admin-${stamp}@jamiomusic.test`;
let adminId: string | null = null;
let token = '';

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
  const admin = await prisma.user.create({
    data: { email: EMAIL, displayName: 'Storage Admin', passwordHash: 'x', role: 'superadmin' },
  });
  adminId = admin.id;
  token = (await createSession(admin.id)).token;
});

after(async () => {
  if (!db || !app) return;
  await prisma.auditLog.deleteMany({ where: { actorEmail: EMAIL, action: { in: ['storage.sync', 'storage.bandwidth-flush'] } } }).catch(() => undefined);
  if (adminId) await prisma.user.deleteMany({ where: { id: adminId } });
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

const auth = () => ({ authorization: `Bearer ${token}` });

withDb('storage admin routes refuse anonymous callers', async () => {
  for (const [method, url] of [
    ['GET', '/api/v1/admin/storage/status'],
    ['POST', '/api/v1/admin/storage/sync'],
    ['POST', '/api/v1/admin/storage/doctor'],
    ['GET', '/api/v1/admin/storage/usage'],
    ['POST', '/api/v1/admin/storage/bandwidth/flush'],
  ] as const) {
    const res = await app!.inject({ method, url });
    assert.equal(res.statusCode, 403, `${method} ${url} → ${res.statusCode}`);
  }
});

withDb('storage status reports counts and booleans, never credentials', async () => {
  const res = await app!.inject({ method: 'GET', url: '/api/v1/admin/storage/status', headers: auth() });
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  const body = res.json() as Record<string, unknown>;
  assert.equal(typeof body.mode, 'string');
  assert.equal(typeof body.hotConfigured, 'boolean');
  assert.equal(typeof body.objectCount === 'number' || typeof body.objects === 'number', true);
  assert.ok(Array.isArray(body.replicas));
  assert.ok(Array.isArray(body.envErrors));
  assert.ok('disk' in body);
  assert.equal(JSON.stringify(body).includes('MEDIA_HOT_FTP_PASS'), false);
});

withDb('sync refuses cleanly when no storage backend is configured', async () => {
  const res = await app!.inject({ method: 'POST', url: '/api/v1/admin/storage/sync', headers: auth(), payload: { limit: 1 } });
  // The test environment sets no MEDIA_* backend → the route must not claim rows.
  assert.equal(res.statusCode, 400, res.body.slice(0, 200));
  assert.match((res.json() as { error: string }).error, /no storage backend configured/);
});

withDb('doctor validates env, probes configured drivers and reports disk + replica summary', async () => {
  const res = await app!.inject({ method: 'POST', url: '/api/v1/admin/storage/doctor', headers: auth() });
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  const body = res.json() as {
    ok: boolean; checks: Array<{ backend: string; configured: boolean; healthy: boolean | null }>;
    envErrors: string[]; replicas: unknown[];
  };
  assert.equal(body.checks.length, 5);
  const local = body.checks.find((c) => c.backend === 'local');
  assert.equal(local?.configured, true);
  assert.equal(local?.healthy, true, 'local driver probe succeeds on the test host');
  const ftp = body.checks.find((c) => c.backend === 'ftp-hot');
  assert.equal(ftp?.configured, false);
  assert.equal(ftp?.healthy, null);
  assert.ok(Array.isArray(body.envErrors));
  assert.ok(Array.isArray(body.replicas));
});

withDb('bandwidth usage endpoint returns a rollup and flush is audited', async () => {
  const usage = await app!.inject({ method: 'GET', url: '/api/v1/admin/storage/usage?days=7', headers: auth() });
  assert.equal(usage.statusCode, 200, usage.body.slice(0, 200));
  const body = usage.json() as { days: number; meterEnabled: boolean; rows: unknown[]; totals: { bytes: number; requests: number }; byRoute: unknown[] };
  assert.equal(body.days, 7);
  assert.equal(typeof body.meterEnabled, 'boolean');
  assert.ok(Array.isArray(body.rows));
  assert.equal(typeof body.totals.bytes, 'number');

  const flush = await app!.inject({ method: 'POST', url: '/api/v1/admin/storage/bandwidth/flush', headers: auth() });
  assert.equal(flush.statusCode, 200, flush.body.slice(0, 200));
  assert.equal((flush.json() as { ok: boolean }).ok, true);
  const audit = await prisma.auditLog.findFirst({
    where: { actorEmail: EMAIL, action: 'storage.bandwidth-flush' },
    orderBy: { createdAt: 'desc' },
  });
  assert.ok(audit, 'the flush must be audited');
});

withDb('system-health carries the storagePlan block with counts only', async () => {
  const res = await app!.inject({ method: 'GET', url: '/api/v1/admin/system-health', headers: auth() });
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  const body = res.json() as { storagePlan?: Record<string, unknown> };
  assert.ok(body.storagePlan, 'storagePlan block is present');
  const plan = body.storagePlan as Record<string, unknown>;
  assert.equal(typeof plan.mode, 'string');
  assert.equal(typeof plan.hotConfigured, 'boolean');
  assert.equal(typeof plan.objects, 'number');
  assert.ok(Array.isArray(plan.replicas));
  assert.ok(Array.isArray(plan.envErrors));
  assert.ok('lastVerifiedAt' in plan);
  assert.ok('recentFailures' in plan);
  assert.ok('lastBackup' in plan);
  assert.equal('MEDIA_HOT_FTP_PASS' in plan, false);
});

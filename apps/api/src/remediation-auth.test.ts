import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { prisma } from './db';
import { registerUserRoutes } from './users';
import { registerAccountRoutes } from './account';
import { registerAccountDeleteRoutes } from './account-delete';
import { registerRoutes } from './routes';
import { pkceChallenge, registerOAuthRoutes } from './oauth';
import crypto from 'node:crypto';
import { hashPassword } from './auth';
import { totpCode } from './totp';

// HTTP fixture: real route wiring and auth, no external DB or credentials.
test('remediation authentication boundaries', async (t) => {
  const owner = { id: 'fixture-owner', email: 'fixture@example.test', displayName: 'Fixture', role: 'user', showActivity: false, createdAt: new Date(), totpEnabled: true, totpSecret: 'JBSWY3DPEHPK3PXP', totpLastStep: null as number | null, passwordHash: await hashPassword('fixture-password') };
  const saved: Array<() => void> = [];
  function stub(object: object, key: string, value: unknown) {
    const target = object as Record<string, unknown>;
    const previous = target[key];
    saved.push(() => { target[key] = previous; });
    target[key] = value;
  }
  stub(prisma.session, 'findUnique', async () => ({ user: owner, expiresAt: new Date(Date.now() + 60000) }));
  stub(prisma.session, 'create', async () => ({}));
  stub(prisma.session, 'deleteMany', async () => ({ count: 1 }));
  stub(prisma.apiKey, 'findUnique', async () => ({ id: 'fixture-key', scopes: ['personal:write'], user: owner, revokedAt: null, expiresAt: null }));
  stub(prisma.apiKey, 'update', async () => ({}));
  stub(prisma.user, 'findUnique', async () => ({ ...owner }));
  stub(prisma.user, 'update', async () => ({}));
  stub(prisma.user, 'updateMany', async ({ where, data }: { where: { totpLastStep?: unknown }; data: { totpLastStep?: number } }) => {
    if (where.totpLastStep !== owner.totpLastStep) return { count: 0 };
    if (data.totpLastStep !== undefined) owner.totpLastStep = data.totpLastStep;
    return { count: 1 };
  });
  stub(prisma.userFollow, 'count', async () => 0);
  stub(prisma.playlist, 'count', async () => 1);
  stub(prisma.playlist, 'findMany', async () => [{ id: 'list', title: 'Public', inviteCode: 'private-invite', inviteRole: 'editor', isPublic: true, items: [], _count: { items: 1 } }]);
  const app = Fastify();
  await registerRoutes(app);
  await registerAccountRoutes(app);
  await registerAccountDeleteRoutes(app);
  await registerUserRoutes(app);
  stub(prisma.config, 'findMany', async () => [{ key: 'auth.telegramBotToken', value: 'fixture-widget-key' }]);
  const challenges = new Map<string, { key: string; value: string }>();
  stub(prisma.config, 'create', async ({ data }: { data: { key: string; value: string } }) => { challenges.set(data.key, data); return data; });
  stub(prisma.config, 'findUnique', async ({ where }: { where: { key: string } }) => challenges.get(where.key) ?? null);
  stub(prisma.config, 'deleteMany', async ({ where }: { where: { key: string; value?: string } }) => ({ count: challenges.get(where.key)?.value === where.value && challenges.delete(where.key) ? 1 : 0 }));
  await registerOAuthRoutes(app);
  try {
    await t.test('anonymous public playlists never expose invite scalars', async () => {
      const res = await app.inject('/api/v1/users/fixture-owner');
      assert.equal(res.statusCode, 200);
      const list = res.json().playlists[0];
      assert.equal(Object.hasOwn(list, 'inviteCode'), false);
      assert.equal(Object.hasOwn(list, 'inviteRole'), false);
    });
    await t.test('integration key cannot disable local second factor', async () => {
      const res = await app.inject({ method: 'DELETE', url: '/api/v1/me/totp', headers: { 'x-api-key': 'fixture' } });
      assert.equal(res.statusCode, 403);
    });
    await t.test('integration key cannot permanently erase account', async () => {
      const res = await app.inject({ method: 'DELETE', url: '/api/v1/me/account', headers: { 'x-api-key': 'fixture' }, payload: { confirm: 'DELETE MY ACCOUNT' } });
      assert.equal(res.statusCode, 403);
    });
    await t.test('integration key cannot revoke interactive sessions', async () => {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/logout-all', headers: { 'x-api-key': 'fixture' } });
      assert.equal(res.statusCode, 403);
    });
    await t.test('provider proof alone cannot bypass an enabled local factor', async () => {
      const data = { id: 'fixture-tg', first_name: 'Fixture', auth_date: Math.floor(Date.now() / 1000) };
      const check = Object.entries(data).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
      const hash = crypto.createHmac('sha256', crypto.createHash('sha256').update('fixture-widget-key').digest()).update(check).digest('hex');
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/telegram', payload: { ...data, hash } });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().token, undefined);
      assert.equal(res.json().totpRequired, true);
      const challenge = new URL(res.json().challengeUrl, 'https://api.test').searchParams.get('challenge');
      const form = await app.inject(res.json().challengeUrl);
      assert.equal(form.statusCode, 200);
      assert.match(form.body, /method="POST"/);
      const verified = await app.inject({ method: 'POST', url: '/api/v1/auth/factor/verify', payload: { challenge, code: totpCode(owner.totpSecret) } });
      assert.equal(verified.statusCode, 302);
      assert.ok(verified.headers.location?.startsWith('/?token='));
      const replay = await app.inject({ method: 'POST', url: '/api/v1/auth/factor/verify', payload: { challenge, code: totpCode(owner.totpSecret) } });
      assert.equal(replay.statusCode, 401);
      owner.totpLastStep = null; // independent login replay case below
      assert.match(res.json().challengeUrl, /^\/api\/v1\/auth\/factor\?challenge=/);
    });
    await t.test('OAuth exchange code is single-use and PKCE verifier-bound', async () => {
      const verifier = 'v'.repeat(64);
      const challenge = pkceChallenge(verifier);
      const code = 'c'.repeat(43);
      const key = `auth.exchange.${crypto.createHash('sha256').update(code).digest('hex')}`;
      challenges.set(key, { key, value: JSON.stringify({ token: 'session-from-exchange', challenge, expiresAt: Date.now() + 60_000 }) });
      const wrong = await app.inject({ method: 'POST', url: '/api/v1/auth/oauth/exchange', payload: { code, verifier: 'w'.repeat(64) } });
      assert.equal(wrong.statusCode, 401);
      const ok = await app.inject({ method: 'POST', url: '/api/v1/auth/oauth/exchange', payload: { code, verifier } });
      assert.equal(ok.statusCode, 200);
      assert.equal(ok.json().token, 'session-from-exchange');
      const replay = await app.inject({ method: 'POST', url: '/api/v1/auth/oauth/exchange', payload: { code, verifier } });
      assert.equal(replay.statusCode, 401);
    });
    await t.test('factor setup preserves the active seed until confirmation', async () => {
      let written: Record<string, unknown> = {};
      stub(prisma.user, 'update', async ({ data }: { data: Record<string, unknown> }) => { written = data; return {}; });
      const res = await app.inject({ method: 'POST', url: '/api/v1/me/totp/setup', headers: { authorization: 'Bearer fixture' }, payload: { password: 'fixture-password' } });
      assert.equal(res.statusCode, 200);
      assert.equal(Object.hasOwn(written, 'totpSecret'), false);
      assert.equal(typeof written.totpPendingSecret, 'string');
      assert.ok(written.totpPendingExpiresAt instanceof Date);
    });
    await t.test('one TOTP step cannot mint two login sessions', async () => {
      const payload = { email: owner.email, password: 'fixture-password', totpCode: totpCode(owner.totpSecret) };
      const results = await Promise.all([app.inject({ method: 'POST', url: '/api/v1/auth/login', payload }), app.inject({ method: 'POST', url: '/api/v1/auth/login', payload })]);
      assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 401]);
    });
    await t.test('read-only personal key cannot start a personal mutation', async () => {
      stub(prisma.apiKey, 'findUnique', async () => ({ id: 'fixture-read-key', scopes: ['personal:read'], user: owner, revokedAt: null, expiresAt: null }));
      const res = await app.inject({ method: 'POST', url: '/api/v1/me/totp/setup', headers: { 'x-api-key': 'fixture' }, payload: {} });
      assert.equal(res.statusCode, 401);
    });
    await t.test('expired session is rejected by authenticated routes', async () => {
      stub(prisma.session, 'findUnique', async () => ({ user: owner, expiresAt: new Date(Date.now() - 1000) }));
      const res = await app.inject({ url: '/api/v1/me/sessions', headers: { authorization: 'Bearer fixture' } });
      assert.equal(res.statusCode, 401);
    });
  } finally {
    await app.close();
    for (const restore of saved.reverse()) restore();
    await prisma.$disconnect();
  }
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { totpCode } from './totp';
import { isSealed, sealSecret } from './lib/secrets';

/**
 * The sealed path, end to end. `lib/secrets.test.ts` covers the primitive; this
 * file covers the seams a database actually passes through: a route writes a
 * TOTP secret, the column holds ciphertext, and the same route opens it again.
 * `JAMIO_SECRET_KEY` is set and removed per test, so both the encrypted install
 * and the fail-closed behaviour after a lost key are asserted against real
 * requests. Without `DATABASE_URL` every case skips, like http.test.ts.
 *
 * The two provider rows this file touches are read back and restored in `after`:
 * a probe must never eat an operator's configured bot token.
 */
let app: FastifyInstance | null = null;
let db = false;
let userId = '';
let token = '';
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const EMAIL = `seal-${stamp}@jamiomusic.test`;
const PASSWORD = 'Passw0rd!seal';
const KEY = 'seal-integration-key-0123456789abcdef';
const OTHER_KEY = 'a-different-key-that-cannot-open-those-rows';
const BOT_TOKEN = '123456789:AAsealed-bot-token-value-only-for-tests';
const BOT_USERNAME = `@seal_probe_${stamp}`;
const CONFIG_KEYS = ['auth.telegramBotToken', 'auth.telegramBotUsername'];
const previousConfig = new Map<string, string>();

const auth = (value: string) => ({ authorization: `Bearer ${value}` });

/** The routes read `process.env` at call time, so the key is set beside them. */
function setKey(value?: string): void {
  if (value === undefined) delete process.env.JAMIO_SECRET_KEY;
  else process.env.JAMIO_SECRET_KEY = value;
}

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

async function configValue(key: string): Promise<string> {
  const row = await prisma.config.findUnique({ where: { key } });
  return row?.value ?? '';
}

/**
 * `TELEGRAM_BOT_TOKEN` and friends answer whenever a stored row does not, which
 * would let these assertions pass on the environment instead of on the ciphertext
 * — and the operator's own `.env` is loaded in this process. Quiet them, and hand
 * back the undo.
 */
function quietEnvFallbacks(): () => void {
  const keys = [
    'TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_USERNAME',
    'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
    'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET',
  ];
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

async function setupTotp(): Promise<string> {
  const res = await app!.inject({ method: 'POST', url: '/api/v1/me/totp/setup', headers: auth(token) });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { secret: string };
  assert.ok(body.secret.length >= 16);
  return body.secret;
}

before(async () => {
  if (!process.env.DATABASE_URL) return;
  // Pin the bootstrap identity: otherwise a fresh database would make this
  // file's first registration a superadmin and hide the permission it tests.
  process.env.ADMIN_BOOTSTRAP_EMAIL = 'bootstrap-not-a-test-account@jamiomusic.test';
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;
  for (const key of CONFIG_KEYS) {
    const row = await prisma.config.findUnique({ where: { key } }).catch(() => null);
    if (row) previousConfig.set(key, row.value);
  }
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: EMAIL, password: PASSWORD, displayName: 'seal-suite' },
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { token: string; user: { id: string } };
  userId = body.user.id;
  token = body.token;
});

after(async () => {
  if (!app) return;
  // Put the operator's own provider rows back before dropping the probe account.
  for (const key of CONFIG_KEYS) {
    const previous = previousConfig.get(key);
    if (previous === undefined) await prisma.config.deleteMany({ where: { key } });
    else await prisma.config.update({ where: { key }, data: { value: previous } });
  }
  await prisma.user.deleteMany({ where: { id: userId } });
  await app.close();
});

// ── TOTP: the write and the read side of a sealed secret ─────────────────────

withDb('TOTP enrolment stores ciphertext and confirmation still accepts the code', async () => {
  setKey(KEY);
  try {
    const secret = await setupTotp();
    const row = await prisma.user.findUnique({ where: { id: userId }, select: { totpSecret: true, totpPendingSecret: true } });
    assert.equal(row?.totpSecret, null, 'active factor stays unchanged until confirmation');
    assert.ok(row?.totpPendingSecret, 'the pending secret must be stored');
    assert.ok(isSealed(row.totpPendingSecret), 'the pending column must be an enc:v1 envelope');
    assert.equal(row.totpPendingSecret.includes(secret), false, 'the plaintext secret must not be recoverable from the column');
    assert.equal(row.totpPendingSecret.includes(KEY), false, 'the key must never be stored beside the value');

    const confirm = await app!.inject({
      method: 'POST',
      url: '/api/v1/me/totp/confirm',
      headers: auth(token),
      payload: { code: totpCode(secret) },
    });
    assert.equal(confirm.statusCode, 200, confirm.body);
    assert.deepEqual(confirm.json(), { ok: true, enabled: true });

    // Disabling needs a step-up code, which is verified against the same sealed
    // column — so this also proves the read path outside the enrolment route.
    // Use the next 30s step: the step used to confirm is spent and the replay
    // guard (RFC 6238 last-used-step) rejects that step and every older one.
    const off = await app!.inject({
      method: 'DELETE',
      url: '/api/v1/me/totp',
      headers: auth(token),
      payload: { code: totpCode(secret, {}, Date.now() + 30_000) },
    });
    assert.equal(off.statusCode, 200, off.body);
    const cleared = await prisma.user.findUnique({ where: { id: userId }, select: { totpSecret: true, totpEnabled: true } });
    assert.equal(cleared?.totpSecret, null);
    assert.equal(cleared?.totpEnabled, false);
  } finally {
    setKey(undefined);
  }
});

withDb('a sealed TOTP secret fails closed without the key and works again with it', async () => {
  setKey(KEY);
  let secret = '';
  try {
    secret = await setupTotp();
  } finally {
    setKey(undefined);
  }

  // Lost key: the code cannot be checked, so the answer must be a refusal —
  // never a 500, and never an "accepted" that would let anyone in.
  setKey(undefined);
  const withoutKey = await app!.inject({
    method: 'POST',
    url: '/api/v1/me/totp/confirm',
    headers: auth(token),
    payload: { code: totpCode(secret) },
  });
  assert.equal(withoutKey.statusCode, 400, withoutKey.body);
  assert.equal((await prisma.user.findUnique({ where: { id: userId }, select: { totpEnabled: true } }))?.totpEnabled, false);

  // Wrong key: same refusal, because the envelope fails its authentication.
  setKey(OTHER_KEY);
  const wrongKey = await app!.inject({
    method: 'POST',
    url: '/api/v1/me/totp/confirm',
    headers: auth(token),
    payload: { code: totpCode(secret) },
  });
  assert.equal(wrongKey.statusCode, 400, wrongKey.body);

  // Restored key: the very same row verifies, so nothing was destroyed by the miss.
  setKey(KEY);
  const restored = await app!.inject({
    method: 'POST',
    url: '/api/v1/me/totp/confirm',
    headers: auth(token),
    payload: { code: totpCode(secret) },
  });
  assert.equal(restored.statusCode, 200, restored.body);
  setKey(undefined);
  await prisma.user.update({ where: { id: userId }, data: { totpSecret: null, totpEnabled: false } });
});

// ── Provider credentials in Config: the admin write and the login-screen read ─

withDb('admin auth-settings seals the credentials the login screen still reads', async () => {
  setKey(KEY);
  const restoreEnv = quietEnvFallbacks();
  try {
    // Registering does not confer admin here, so the account is promoted for the
    // two admin calls only and demoted again in the same test.
    await prisma.user.update({ where: { id: userId }, data: { role: 'superadmin' } });
    try {
      const patch = await app!.inject({
        method: 'PATCH',
        url: '/api/v1/admin/auth-settings',
        headers: auth(token),
        payload: { telegramBotToken: BOT_TOKEN, telegramBotUsername: BOT_USERNAME },
      });
      assert.equal(patch.statusCode, 200, patch.body);

      const stored = await configValue('auth.telegramBotToken');
      assert.ok(isSealed(stored), 'the token must be stored as ciphertext');
      assert.equal(stored.includes(BOT_TOKEN), false);
      assert.equal(await configValue('auth.telegramBotUsername'), BOT_USERNAME, 'a username is not a secret and stays readable');

      // The public capability endpoint must still see the provider as enabled.
      const providers = await app!.inject({ method: 'GET', url: '/api/v1/auth/providers' });
      assert.equal(providers.statusCode, 200, providers.body);
      assert.equal((providers.json() as { telegram: boolean }).telegram, true);

      const settings = await app!.inject({ method: 'GET', url: '/api/v1/admin/auth-settings', headers: auth(token) });
      assert.equal(settings.statusCode, 200, settings.body);
      const body = settings.json() as { telegramBotTokenSet: boolean; secretsEncryptedAtRest: boolean; unreadableSecretKeys: string[] };
      assert.equal(body.telegramBotTokenSet, true);
      assert.equal(body.secretsEncryptedAtRest, true);
      assert.deepEqual(body.unreadableSecretKeys, []);
    } finally {
      await prisma.user.update({ where: { id: userId }, data: { role: 'user' } });
    }
  } finally {
    setKey(undefined);
    restoreEnv();
  }
});

withDb('a sealed row that will not open is reported as unreadable, not as unset', async () => {
  await prisma.config.upsert({
    where: { key: 'auth.telegramBotToken' },
    update: { value: sealSecret(BOT_TOKEN, { JAMIO_SECRET_KEY: KEY } as NodeJS.ProcessEnv) },
    create: { key: 'auth.telegramBotToken', value: sealSecret(BOT_TOKEN, { JAMIO_SECRET_KEY: KEY } as NodeJS.ProcessEnv) },
  });
  await prisma.config.upsert({
    where: { key: 'auth.telegramBotUsername' },
    update: { value: BOT_USERNAME },
    create: { key: 'auth.telegramBotUsername', value: BOT_USERNAME },
  });

  setKey(OTHER_KEY);
  const restoreEnv = quietEnvFallbacks();
  try {
    // Degrades instead of throwing: a broken key must not take the login screen
    // down, it must only hide the provider.
    const providers = await app!.inject({ method: 'GET', url: '/api/v1/auth/providers' });
    assert.equal(providers.statusCode, 200, providers.body);
    assert.equal((providers.json() as { telegram: boolean }).telegram, false);

    await prisma.user.update({ where: { id: userId }, data: { role: 'superadmin' } });
    try {
      const settings = await app!.inject({ method: 'GET', url: '/api/v1/admin/auth-settings', headers: auth(token) });
      assert.equal(settings.statusCode, 200, settings.body);
      const body = settings.json() as { secretsEncryptedAtRest: boolean; unreadableSecretKeys: string[]; telegramBotTokenSet: boolean };
      assert.equal(body.secretsEncryptedAtRest, true);
      assert.deepEqual(body.unreadableSecretKeys, ['auth.telegramBotToken'], 'the operator must be told which row stopped opening');
      assert.equal(body.telegramBotTokenSet, false);
    } finally {
      await prisma.user.update({ where: { id: userId }, data: { role: 'user' } });
    }
  } finally {
    restoreEnv();
  }

  // With the right key the same row opens again: nothing was lost, only locked.
  setKey(KEY);
  const restoreAgain = quietEnvFallbacks();
  try {
    const providers = await app!.inject({ method: 'GET', url: '/api/v1/auth/providers' });
    assert.equal(providers.statusCode, 200, providers.body);
    assert.equal((providers.json() as { telegram: boolean }).telegram, true);
  } finally {
    setKey(undefined);
    restoreAgain();
  }
});

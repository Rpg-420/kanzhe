import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { resolveBotToken, sendTelegramMessage } from './telegram';
import {
  RESET_MAX_ATTEMPTS,
  RESET_CODE_TTL_MS,
  codesMatch,
  generateResetCode,
  hashResetCode,
  normalizeResetCode,
} from './password-reset';

/**
 * Password recovery over the Telegram bot. The helper cases run offline; the
 * route cases drive real requests through a live database and are skipped
 * without `DATABASE_URL`, like http.test.ts.
 *
 * Nothing here is stubbed to pass: the delivery really runs (to a chat id that
 * cannot exist), so the request still has to answer 200 and leave an audit row
 * either way — `auth.password_reset_requested` or `..._undeliverable`. The
 * plaintext code never leaves the handler, so the reset cases seed a row whose
 * code the test knows; both sides hash with the same `hashResetCode`.
 */
let app: FastifyInstance | null = null;
let db = false;
let userId = '';
let sessionToken = '';
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const EMAIL = `reset-${stamp}@jamiomusic.test`;
const PASSWORD = 'Passw0rd!test';
const NEW_PASSWORD = 'Rotated!Passw0rd2';

async function seedRow(code: string, opts: { expiresInMs?: number; attempts?: number } = {}) {
  await prisma.passwordResetToken.deleteMany({ where: { userId } });
  return prisma.passwordResetToken.create({
    data: {
      userId,
      tokenHash: hashResetCode(code),
      expiresAt: new Date(Date.now() + (opts.expiresInMs ?? RESET_CODE_TTL_MS)),
      attempts: opts.attempts ?? 0,
    },
  });
}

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
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: EMAIL, password: PASSWORD, displayName: 'reset-suite' },
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { token: string; user: { id: string } };
  userId = body.user.id;
  sessionToken = body.token;
  // The recovery code is delivered to the linked chat, so the account needs one.
  await prisma.telegramLink.create({ data: { chatId: `chat-${stamp}`, userId } });
});

after(async () => {
  if (!app) return;
  await prisma.auditLog.deleteMany({ where: { targetId: userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await app.close();
});

// ── helpers (no database) ────────────────────────────────────────────────────

test('a pasted code is normalized to digits', () => {
  assert.equal(normalizeResetCode(' 1234-5678 '), '12345678');
  assert.equal(normalizeResetCode('۱۲۳۴۵۶۷۸'), '');   // Persian digits are not accepted
  assert.equal(normalizeResetCode('12 34 56 78'), '12345678');
  assert.equal(normalizeResetCode('1234567890'), '12345678');
  assert.equal(normalizeResetCode(undefined), '');
});

test('a generated code is eight digits and not a constant', () => {
  const codes = new Set(Array.from({ length: 50 }, () => generateResetCode()));
  for (const code of codes) assert.match(code, /^[0-9]{8}$/);
  assert.ok(codes.size > 40, 'the generator must not repeat itself');
});

test('the stored hash is keyed, stable and never the code', () => {
  const code = '24681357';
  const stored = hashResetCode(code, 'key-a');
  assert.equal(stored, hashResetCode(code, 'key-a'));
  assert.notEqual(stored, hashResetCode(code, 'key-b'));
  assert.notEqual(stored, hashResetCode('24681358', 'key-a'));
  assert.ok(!stored.includes(code));
  assert.match(stored, /^[0-9a-f]{64}$/);
  assert.equal(hashResetCode('2468-1357', 'key-a'), stored, 'normalization happens before hashing');
});

test('digest comparison refuses different lengths instead of throwing', () => {
  assert.equal(codesMatch('ab', 'ab'), true);
  assert.equal(codesMatch('ab', 'abc'), false);
  assert.equal(codesMatch('AB', 'ab'), false);
});

test('the reset pepper is never empty and prefers the richer secret', async () => {
  const { createHmac } = await import('node:crypto');
  const keys = ['JAMIO_SECRET_KEY', 'JAMIO_BACKUP_KEY', 'TELEGRAM_BOT_TOKEN'];
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    const bare = hashResetCode('12345678');
    const unpeppered = createHmac('sha256', '').update('12345678').digest('hex');
    assert.notEqual(bare, unpeppered, 'an empty pepper would make the hash brute-forceable');
    process.env.TELEGRAM_BOT_TOKEN = 'tg';
    process.env.JAMIO_BACKUP_KEY = 'backup';
    process.env.JAMIO_SECRET_KEY = 'secret';
    assert.equal(hashResetCode('12345678'), hashResetCode('12345678', 'secret'));
    delete process.env.JAMIO_SECRET_KEY;
    assert.equal(hashResetCode('12345678'), hashResetCode('12345678', 'backup'));
    delete process.env.JAMIO_BACKUP_KEY;
    assert.equal(hashResetCode('12345678'), hashResetCode('12345678', 'tg'));
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('sendTelegramMessage reports what Telegram actually said', async () => {
  const realFetch = globalThis.fetch;
  const realToken = process.env.TELEGRAM_BOT_TOKEN;
  const calls: { url: string; body: unknown }[] = [];
  const reply = (ok: boolean) => (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return { ok } as Response;
  }) as unknown as typeof fetch;
  try {
    process.env.TELEGRAM_BOT_TOKEN = '999:test-token';
    globalThis.fetch = reply(true);
    assert.equal(await sendTelegramMessage('42', 'hello'), true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /bot999:test-token\/sendMessage$/);
    assert.deepEqual(calls[0].body, { chat_id: '42', text: 'hello', parse_mode: 'HTML', disable_web_page_preview: false });

    globalThis.fetch = reply(false);
    assert.equal(await sendTelegramMessage('42', 'hello'), false);

    // `delete` is not enough: a token stored in the database is the fallback, so
    // an explicitly empty variable is what pins "no token" here.
    process.env.TELEGRAM_BOT_TOKEN = '';
    globalThis.fetch = reply(true);
    assert.equal(await sendTelegramMessage('42', 'hello'), false, 'no token means no call');
    assert.equal(calls.length, 2, 'a missing token must not reach the network');

    process.env.TELEGRAM_BOT_TOKEN = '999:test-token';
    globalThis.fetch = (async () => { throw new Error('network down'); }) as unknown as typeof fetch;
    assert.equal(await sendTelegramMessage('42', 'hello'), false, 'a dead network is not an exception');
  } finally {
    globalThis.fetch = realFetch;
    if (realToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = realToken;
  }
});

// ── routes (live database) ───────────────────────────────────────────────────

test('forgot answers the same for an unknown and a known address', async () => {
  if (!db || !app) return;
  const unknown = await app.inject({
    method: 'POST', url: '/api/v1/auth/forgot',
    payload: { email: `nobody-${stamp}@jamiomusic.test` },
  });
  const known = await app.inject({
    method: 'POST', url: '/api/v1/auth/forgot',
    payload: { email: EMAIL },
  });
  assert.equal(unknown.statusCode, 200, unknown.body);
  assert.equal(known.statusCode, 200, known.body);
  assert.deepEqual(unknown.json(), known.json(), 'the response must not reveal whether the account exists');
});

test('forgot keeps exactly one live code with a 15 minute validity', async () => {
  if (!db || !app) return;
  const first = await prisma.passwordResetToken.findMany({ where: { userId } });
  assert.equal(first.length, 1);
  assert.equal(first[0].attempts, 0);
  const ttl = first[0].expiresAt.getTime() - Date.now();
  assert.ok(ttl > RESET_CODE_TTL_MS - 60_000 && ttl <= RESET_CODE_TTL_MS, `unexpected ttl ${ttl}`);
  assert.match(first[0].tokenHash, /^[0-9a-f]{64}$/);

  const again = await app.inject({ method: 'POST', url: '/api/v1/auth/forgot', payload: { email: EMAIL } });
  assert.equal(again.statusCode, 200);
  const rows = await prisma.passwordResetToken.findMany({ where: { userId } });
  assert.equal(rows.length, 1, 'asking again replaces the previous code');
  assert.notEqual(rows[0].tokenHash, first[0].tokenHash);

  // The chat id is not a real one, so delivery fails — and the audit trail says
  // which of the two happened instead of pretending the message went out.
  // Delivery and its audit run off the request path, so wait briefly for it.
  let audit = null;
  // Telegram fetch can take up to its 5s timeout before the background audit row lands.
  for (let i = 0; i < 130 && !audit; i += 1) {
    audit = await prisma.auditLog.findFirst({
      where: {
        targetId: userId,
        action: { in: ['auth.password_reset_requested', 'auth.password_reset_undeliverable'] },
      },
    });
    if (!audit) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(audit, 'every requested code must leave a trace an operator can read');
});

test('a too-short new password is refused without touching the code', async () => {
  if (!db || !app) return;
  const row = await seedRow('11223344');
  const res = await app.inject({
    method: 'POST', url: '/api/v1/auth/reset',
    payload: { email: EMAIL, code: '11223344', password: 'short' },
  });
  assert.equal(res.statusCode, 400);
  const still = await prisma.passwordResetToken.findUnique({ where: { id: row.id } });
  assert.ok(still && still.attempts === 0, 'a rejected password must not spend an attempt');
});

test('a wrong code is refused, counted, and identical to an unknown account', async () => {
  if (!db || !app) return;
  const row = await seedRow('55667788');
  const wrong = await app.inject({
    method: 'POST', url: '/api/v1/auth/reset',
    payload: { email: EMAIL, code: '00000000', password: NEW_PASSWORD },
  });
  const unknown = await app.inject({
    method: 'POST', url: '/api/v1/auth/reset',
    payload: { email: `nobody-${stamp}@jamiomusic.test`, code: '00000000', password: NEW_PASSWORD },
  });
  assert.equal(wrong.statusCode, 400, wrong.body);
  assert.equal(unknown.statusCode, 400);
  assert.deepEqual(wrong.json(), unknown.json());
  const after = await prisma.passwordResetToken.findUnique({ where: { id: row.id } });
  assert.equal(after?.attempts, 1, 'a wrong code is counted');
});

test('an expired code is refused even when it is correct', async () => {
  if (!db || !app) return;
  await seedRow('99887766', { expiresInMs: -1000 });
  const res = await app.inject({
    method: 'POST', url: '/api/v1/auth/reset',
    payload: { email: EMAIL, code: '99887766', password: NEW_PASSWORD },
  });
  assert.equal(res.statusCode, 400);
});

test('a code that has been guessed too often is burned', async () => {
  if (!db || !app) return;
  const row = await seedRow('12345678', { attempts: RESET_MAX_ATTEMPTS });
  const res = await app.inject({
    method: 'POST', url: '/api/v1/auth/reset',
    payload: { email: EMAIL, code: '12345678', password: NEW_PASSWORD },
  });
  assert.equal(res.statusCode, 400, 'even the right code must not survive a brute force');
  assert.equal(await prisma.passwordResetToken.findUnique({ where: { id: row.id } }), null);
});

test('the right code sets the password, revokes every session and burns the code', async () => {
  if (!db || !app) return;
  const row = await seedRow('43214321');
  const before = await prisma.session.count({ where: { userId } });
  assert.ok(before > 0, 'the fixture must have a live session to revoke');

  // Pasted with separators on purpose: the handler normalizes before hashing.
  const res = await app.inject({
    method: 'POST', url: '/api/v1/auth/reset',
    payload: { email: EMAIL, code: '4321-4321', password: NEW_PASSWORD },
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.ok((res.json() as { revokedSessions: number }).revokedSessions >= before);

  assert.equal(await prisma.session.count({ where: { userId } }), 0, 'every session must be signed out');
  assert.equal(await prisma.passwordResetToken.findUnique({ where: { id: row.id } }), null);

  const login = await app.inject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { email: EMAIL, password: NEW_PASSWORD },
  });
  assert.equal(login.statusCode, 200, login.body);

  const replay = await app.inject({
    method: 'POST', url: '/api/v1/auth/reset',
    payload: { email: EMAIL, code: '43214321', password: PASSWORD },
  });
  assert.equal(replay.statusCode, 400, 'a spent code must not be replayable');

  const old = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAIL, password: PASSWORD } });
  assert.equal(old.statusCode, 401, 'the old password must stop working');

  assert.ok(sessionToken);
});

test('the reset channel endpoint says which delivery the install has', async () => {
  if (!db || !app) return;
  const res = await app.inject({ method: 'GET', url: '/api/v1/auth/reset-channel' });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { channel: string; botUsername: string };
  assert.ok(body.botUsername.startsWith('@'));
  // The answer must match reality: this install may or may not have a bot token,
  // and the login page needs to know which before it offers the flow.
  const configured = (await resolveBotToken()) !== '';
  assert.equal(body.channel, configured ? 'telegram' : 'none');
});

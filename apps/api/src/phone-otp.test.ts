import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import {
  PHONE_OTP_MAX_ATTEMPTS,
  PHONE_OTP_TTL_MS,
  generatePhoneOtpCode,
  hashPhoneOtp,
  normalizePhoneOtpCode,
  signRegisterTicket,
  verifyRegisterTicket,
} from './phone-otp';
import { ippanelSettings, normalizeIranPhone, sendOtpSms, smsConfigured } from './sms';

/**
 * Phone OTP over IPPanel. The unit cases never touch the network; the route
 * cases drive real requests through a live database (skipped without
 * DATABASE_URL, like password-reset.test.ts). No SMS is sent: the code rows
 * are seeded with `hashPhoneOtp`, and the "not configured" branch answers 503
 * without calling the panel.
 */
let app: FastifyInstance | null = null;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const PHONE = `+98912${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
const EMAIL = `phone-${stamp}@jamiomusic.test`;
const PASSWORD = 'Passw0rd!test';

async function seedCode(phone: string, purpose: 'auth' | 'link', code: string, opts: { expiresInMs?: number; attempts?: number } = {}) {
  await prisma.phoneOtp.deleteMany({ where: { phone, purpose } });
  return prisma.phoneOtp.create({
    data: {
      phone,
      purpose,
      codeHash: hashPhoneOtp(code),
      expiresAt: new Date(Date.now() + (opts.expiresInMs ?? PHONE_OTP_TTL_MS)),
      attempts: opts.attempts ?? 0,
    },
  });
}

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;
});

after(async () => {
  if (!app) return;
  await prisma.phoneOtp.deleteMany({ where: { phone: PHONE } });
  await prisma.auditLog.deleteMany({ where: { targetId: PHONE } });
  await prisma.auditLog.deleteMany({ where: { actorEmail: EMAIL } });
  await prisma.user.deleteMany({ where: { email: EMAIL } });
  await prisma.phoneOtp.deleteMany({ where: { phone: PHONE } });
  await app.close();
});

// ── unit cases (no database) ─────────────────────────────────────────────────

test('Iranian mobile numbers normalize to E.164 and nothing else passes', () => {
  assert.equal(normalizeIranPhone('09123456789'), '+989123456789');
  assert.equal(normalizeIranPhone('9123456789'), '+989123456789');
  assert.equal(normalizeIranPhone('+98 912 345 6789'), '+989123456789');
  assert.equal(normalizeIranPhone('00989123456789'), '+989123456789');
  assert.equal(normalizeIranPhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(normalizeIranPhone('+989123456789'), '+989123456789');
  assert.equal(normalizeIranPhone('0912345678'), null, 'ten local digits are not a mobile');
  assert.equal(normalizeIranPhone('+14155550123'), null);
  assert.equal(normalizeIranPhone(''), null);
  assert.equal(normalizeIranPhone(undefined), null);
});

test('a generated code is six digits and never starts with zero', () => {
  const codes = new Set(Array.from({ length: 100 }, () => generatePhoneOtpCode()));
  for (const code of codes) assert.match(code, /^[1-9][0-9]{5}$/);
  assert.ok(codes.size > 80, 'the generator must not repeat itself');
});

test('pasted codes are normalized to ASCII digits', () => {
  assert.equal(normalizePhoneOtpCode(' 48-21 3 '), '48213');
  assert.equal(normalizePhoneOtpCode('۱۲۳۴۵۶'), '123456');
  assert.equal(normalizePhoneOtpCode('1234567890'), '123456');
  assert.equal(normalizePhoneOtpCode(undefined), '');
});

test('the stored code hash is keyed, stable and never the code', () => {
  const stored = hashPhoneOtp('482913', 'key-a');
  assert.equal(stored, hashPhoneOtp('482913', 'key-a'));
  assert.notEqual(stored, hashPhoneOtp('482913', 'key-b'));
  assert.notEqual(stored, hashPhoneOtp('482914', 'key-a'));
  assert.ok(!stored.includes('482913'));
  assert.match(stored, /^[0-9a-f]{64}$/);
});

test('a registration ticket carries the phone, expires, and rejects tampering', () => {
  const ticket = signRegisterTicket('+989123456789', 'key-a');
  assert.equal(verifyRegisterTicket(ticket, 'key-a'), '+989123456789');
  assert.equal(verifyRegisterTicket(ticket, 'key-b'), null, 'a different key must refuse it');
  assert.equal(verifyRegisterTicket(`${ticket}x`, 'key-a'), null);
  assert.equal(verifyRegisterTicket('not-a-ticket', 'key-a'), null);
  assert.equal(verifyRegisterTicket(undefined, 'key-a'), null);

  const [payload] = ticket.split('.');
  const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { phone: string; exp: number };
  const forged = Buffer.from(JSON.stringify({ phone: '+989000000000', exp: parsed.exp })).toString('base64url');
  assert.equal(verifyRegisterTicket(`${forged}.${ticket.split('.')[1]}`, 'key-a'), null);
});

test('SMS is configured only when key, pattern and sender are all present', () => {
  assert.equal(smsConfigured({} as NodeJS.ProcessEnv), false);
  const full = {
    IPPANEL_API_KEY: 'k',
    IPPANEL_PATTERN_CODE: 'p',
    IPPANEL_FROM_NUMBER: '+985000000000',
  } as unknown as NodeJS.ProcessEnv;
  assert.equal(smsConfigured(full), true);
  assert.equal(smsConfigured({ ...full, IPPANEL_FROM_NUMBER: '  ' } as NodeJS.ProcessEnv), false);
  assert.equal(ippanelSettings({} as NodeJS.ProcessEnv).baseUrl, 'https://edge.ippanel.com/v1');
  assert.equal(ippanelSettings({ IPPANEL_BASE_URL: 'https://x.test/v1/' } as NodeJS.ProcessEnv).baseUrl, 'https://x.test/v1');
});

test('sendOtpSms refuses to send without settings and reports panel refusals', async () => {
  const unconfigured = await sendOtpSms('+989123456789', '482913', ippanelSettings({} as NodeJS.ProcessEnv));
  assert.equal(unconfigured.ok, false);

  const refused = await sendOtpSms('+989123456789', '482913', ippanelSettings({
    IPPANEL_API_KEY: 'k',
    IPPANEL_PATTERN_CODE: 'p',
    IPPANEL_FROM_NUMBER: '+985000000000',
  } as NodeJS.ProcessEnv), (async () => new Response(JSON.stringify({
    data: null,
    meta: { status: false, message: 'اپراتور سر شماره ارسالی غیرفعال می‌باشد.' },
  }), { status: 200 })) as unknown as typeof fetch);
  assert.equal(refused.ok, false);
  assert.match(String(refused.error), /اپراتور/);

  const accepted = await sendOtpSms('+989123456789', '482913', ippanelSettings({
    IPPANEL_API_KEY: 'k',
    IPPANEL_PATTERN_CODE: 'p',
    IPPANEL_FROM_NUMBER: '+985000000000',
  } as NodeJS.ProcessEnv), (async () => new Response(JSON.stringify({
    data: { message_outbox_ids: [1577081640] },
    meta: { status: true, message: 'انجام شد' },
  }), { status: 200 })) as unknown as typeof fetch);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.outboxId, '1577081640');
});

// ── route cases (live database) ──────────────────────────────────────────────

test('request without IPPANEL_* settings answers 503 instead of pretending', async (t) => {
  if (!app) return t.skip('no database');
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/phone/request',
    payload: { phone: '09123456789' },
  });
  if (process.env.IPPANEL_API_KEY && process.env.IPPANEL_PATTERN_CODE && process.env.IPPANEL_FROM_NUMBER) {
    return t.skip('IPPANEL_* is configured in this environment; a real SMS would be sent');
  }
  assert.equal(res.statusCode, 503, res.body);
});

test('request with an invalid number answers 400 before any SMS', async (t) => {
  if (!app) return t.skip('no database');
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/phone/request',
    payload: { phone: '12345' },
  });
  assert.equal(res.statusCode, 400, res.body);
});

test('verify → register → login all the way through with seeded codes', async (t) => {
  if (!app) return t.skip('no database');

  // 1. A code nobody requested is refused.
  const noRow = await app.inject({ method: 'POST', url: '/api/v1/auth/phone/verify', payload: { phone: PHONE, code: '482913' } });
  assert.equal(noRow.statusCode, 400, noRow.body);

  // 2. Wrong code burns an attempt.
  await seedCode(PHONE, 'auth', '482913');
  const wrong = await app.inject({ method: 'POST', url: '/api/v1/auth/phone/verify', payload: { phone: PHONE, code: '111111' } });
  assert.equal(wrong.statusCode, 400);
  const afterWrong = await prisma.phoneOtp.findFirst({ where: { phone: PHONE, purpose: 'auth' } });
  assert.equal(afterWrong?.attempts, 1);

  // 3. Too many misses burn the row entirely.
  await prisma.phoneOtp.update({ where: { id: afterWrong!.id }, data: { attempts: PHONE_OTP_MAX_ATTEMPTS } });
  const burned = await app.inject({ method: 'POST', url: '/api/v1/auth/phone/verify', payload: { phone: PHONE, code: '482913' } });
  assert.equal(burned.statusCode, 400);
  assert.equal(await prisma.phoneOtp.count({ where: { phone: PHONE, purpose: 'auth' } }), 0);

  // 4. Correct code for an unknown number returns a registration ticket.
  await seedCode(PHONE, 'auth', '654321');
  const verified = await app.inject({ method: 'POST', url: '/api/v1/auth/phone/verify', payload: { phone: PHONE, code: '654321' } });
  assert.equal(verified.statusCode, 200, verified.body);
  const verifiedBody = verified.json() as { needsRegistration?: boolean; phone?: string; registerTicket?: string };
  assert.equal(verifiedBody.needsRegistration, true);
  assert.equal(verifiedBody.phone, PHONE);
  assert.ok(verifiedBody.registerTicket);
  // Spent once — replaying the same code fails.
  const replay = await app.inject({ method: 'POST', url: '/api/v1/auth/phone/verify', payload: { phone: PHONE, code: '654321' } });
  assert.equal(replay.statusCode, 400);

  // 5. Registration spends the ticket and stores the number as verified.
  const registered = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/phone/register',
    payload: { registerTicket: verifiedBody.registerTicket, email: EMAIL, password: PASSWORD, displayName: 'phone-suite' },
  });
  assert.equal(registered.statusCode, 200, registered.body);
  const regBody = registered.json() as { token: string; user: { id: string; phone: string; email: string } };
  assert.equal(regBody.user.phone, PHONE);
  assert.equal(regBody.user.email, EMAIL);
  assert.ok(regBody.token);
  const stored = await prisma.user.findUnique({ where: { id: regBody.user.id }, select: { phoneVerifiedAt: true } });
  assert.ok(stored?.phoneVerifiedAt);

  // 6. A later code on the same number logs in.
  await seedCode(PHONE, 'auth', '901234');
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/phone/verify', payload: { phone: PHONE, code: '901234' } });
  assert.equal(login.statusCode, 200, login.body);
  const loginBody = login.json() as { token?: string; user?: { id: string }; needsRegistration?: boolean };
  assert.ok(loginBody.token);
  assert.equal(loginBody.needsRegistration, undefined);
  assert.equal(loginBody.user?.id, regBody.user.id);

  // 7. The signed-in account can unlink its number.
  const unlinked = await app.inject({
    method: 'DELETE',
    url: '/api/v1/me/phone',
    headers: { authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(unlinked.statusCode, 200, unlinked.body);
  const cleared = await prisma.user.findUnique({ where: { id: regBody.user.id }, select: { phone: true, phoneVerifiedAt: true } });
  assert.equal(cleared?.phone, null);
  assert.equal(cleared?.phoneVerifiedAt, null);
});

test('the providers endpoint reports whether SMS sign-in is available', async (t) => {
  if (!app) return t.skip('no database');
  const res = await app.inject({ method: 'GET', url: '/api/v1/auth/providers' });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { sms?: boolean };
  assert.equal(typeof body.sms, 'boolean');
});

/**
 * Phone-number authentication with SMS one-time codes (IPPanel).
 *
 * Three flows share one code table (`PhoneOtp`):
 *  - login:    `POST /auth/phone/request` → code → `POST /auth/phone/verify`
 *              returns a session for an account that already owns the number,
 *              or a short-lived signed `registerTicket` when nobody does.
 *  - register: `POST /auth/phone/register` spends that ticket together with
 *              email + password + display name, and stores the number as
 *              verified (the code was just proven).
 *  - link:     `POST /me/phone/request` + `/me/phone/verify` adds (or replaces)
 *              a verified number on an existing account.
 *
 * What shaped the code (same rules as password-reset.ts):
 *  - The code IS a credential. Only an HMAC of it is stored; one live row per
 *    phone; the row is deleted the moment it is spent.
 *  - Six digits are guessable by hand: 3-minute TTL, five attempts, a 60-second
 *    resend cooldown and a per-phone hourly cap.
 *  - `/request` answers the same whether or not an account owns the number, so
 *    it is not a "is this phone registered" oracle.
 *  - Pattern variables are typed `integer` on IPPanel, so codes never start
 *    with a zero — a leading zero would be dropped by the panel and the user
 *    would receive five digits for a six-digit code.
 */
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { createSession, hashPassword, userFromRequest } from './auth';
import { hasPersonalWrite } from './acl';
import { recordAudit } from './audit';
import { getConfigFlag } from './config';
import { ippanelSettings, normalizeIranPhone, sendOtpSms, smsConfigured } from './sms';

/** How long a delivered code stays valid. */
export const PHONE_OTP_TTL_MS = 3 * 60 * 1000;
/** Digits in a code (the panel pattern is typed integer, so 6 without leading 0). */
export const PHONE_OTP_CODE_LENGTH = 6;
/** Wrong codes allowed against one row before it is burned. */
export const PHONE_OTP_MAX_ATTEMPTS = 5;
/** Minimum gap between two sends to the same number. */
export const PHONE_OTP_RESEND_MS = 60 * 1000;
/** Sends allowed to one number per rolling hour. */
export const PHONE_OTP_HOURLY_LIMIT = 5;
/** Lifetime of the signed ticket that carries a verified phone into registration. */
export const PHONE_REGISTER_TICKET_TTL_MS = 15 * 60 * 1000;

const PURPOSE_AUTH = 'auth';
const PURPOSE_LINK = 'link';
const FALLBACK_PEPPER = 'kanzhe-music:phone-otp-pepper:v1';

/** Digits only, ASCII; Persian digits are accepted, the rest is dropped. */
export function normalizePhoneOtpCode(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[^0-9]/g, '')
    .slice(0, PHONE_OTP_CODE_LENGTH);
}

/** Six digits, first digit 1-9 — see the integer-variable note above. */
export function generatePhoneOtpCode(): string {
  return String(crypto.randomInt(100_000, 1_000_000));
}

/** Same resolution order as the password-reset pepper: never an empty key. */
function otpPepper(): string {
  for (const candidate of [
    process.env.KANZHE_SECRET_KEY,
    process.env.KANZHE_BACKUP_KEY,
    process.env.TELEGRAM_BOT_TOKEN,
  ]) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return FALLBACK_PEPPER;
}

export function hashPhoneOtp(code: string, key = otpPepper()): string {
  return crypto.createHmac('sha256', key).update(normalizePhoneOtpCode(code)).digest('hex');
}

function codesMatch(a: string, b: string): boolean {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** Signed, expiring proof that this phone just answered a code. */
export function signRegisterTicket(phone: string, key = otpPepper()): string {
  const normalized = normalizeIranPhone(phone);
  if (!normalized) throw new Error('invalid phone');
  const payload = Buffer.from(JSON.stringify({
    phone: normalized,
    exp: Date.now() + PHONE_REGISTER_TICKET_TTL_MS,
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifyRegisterTicket(ticket: unknown, key = otpPepper()): string | null {
  if (typeof ticket !== 'string') return null;
  const dot = ticket.indexOf('.');
  if (dot <= 0) return null;
  const payload = ticket.slice(0, dot);
  const signature = ticket.slice(dot + 1);
  const expected = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  if (expected.length !== signature.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { phone?: unknown; exp?: unknown };
    if (typeof data.phone !== 'string' || typeof data.exp !== 'number' || data.exp <= Date.now()) return null;
    return normalizeIranPhone(data.phone);
  } catch {
    return null;
  }
}

/** Latest live row for a phone, or null. */
async function latestCode(phone: string, purpose: string) {
  return prisma.phoneOtp.findFirst({
    where: { phone, purpose },
    orderBy: { createdAt: 'desc' },
  });
}

type RequestOutcome =
  | { ok: true; outboxId?: string }
  | { ok: false; status: number; error: string };

/**
 * Shared "make a code and text it" step for the public and the link routes.
 * Throttling happens before the send so a throttled request never spends SMS
 * credit, and a refused send deletes the row so the user can retry at once.
 */
async function issueCode(phone: string, purpose: string): Promise<RequestOutcome> {
  if (!smsConfigured()) {
    return { ok: false, status: 503, error: 'ورود با پیامک هنوز روی این سرور فعال نشده است.' };
  }
  const now = Date.now();
  const recent = await latestCode(phone, purpose);
  if (recent && recent.createdAt.getTime() > now - PHONE_OTP_RESEND_MS) {
    const wait = Math.ceil((recent.createdAt.getTime() + PHONE_OTP_RESEND_MS - now) / 1000);
    return { ok: false, status: 429, error: `کد قبلی به‌تازگی ارسال شده است؛ ${wait} ثانیه دیگر تلاش کنید.` };
  }
  const hourAgo = new Date(now - 60 * 60 * 1000);
  const sentLastHour = await prisma.phoneOtp.count({ where: { phone, createdAt: { gt: hourAgo } } });
  if (sentLastHour >= PHONE_OTP_HOURLY_LIMIT) {
    return { ok: false, status: 429, error: 'تعداد درخواست‌های کد برای این شماره زیاد بود؛ یک ساعت دیگر تلاش کنید.' };
  }

  const code = generatePhoneOtpCode();
  const expiresAt = new Date(now + PHONE_OTP_TTL_MS);
  // One live row per phone+purpose: a fresh code invalidates the previous one.
  await prisma.$transaction([
    prisma.phoneOtp.deleteMany({ where: { phone, purpose } }),
    prisma.phoneOtp.create({ data: { phone, purpose, codeHash: hashPhoneOtp(code), expiresAt } }),
  ]);

  const result = await sendOtpSms(phone, code, ippanelSettings());
  await recordAudit({
    action: result.ok ? 'auth.phone_otp_sent' : 'auth.phone_otp_undeliverable',
    targetType: 'phone',
    targetId: phone,
    meta: { purpose, outboxId: result.outboxId ?? null, error: result.ok ? null : result.error },
  }).catch(() => undefined);
  if (!result.ok) {
    await prisma.phoneOtp.deleteMany({ where: { phone, purpose } });
    console.warn('[phone-otp] send failed:', result.error);
    return { ok: false, status: 502, error: 'ارسال پیامک ممکن نشد؛ کمی بعد دوباره تلاش کنید.' };
  }
  return { ok: true, outboxId: result.outboxId };
}

/**
 * Spend a code: corrects the attempts counter, burns the row on a miss limit
 * and claims the row atomically on success. Returns true only for the caller
 * that won the claim.
 */
async function spendCode(phone: string, purpose: string, rawCode: unknown): Promise<{ ok: boolean; reason?: string }> {
  const row = await latestCode(phone, purpose);
  if (!row || row.expiresAt.getTime() <= Date.now()) return { ok: false, reason: 'expired' };
  if (row.attempts >= PHONE_OTP_MAX_ATTEMPTS) {
    await prisma.phoneOtp.deleteMany({ where: { phone, purpose } });
    return { ok: false, reason: 'attempts' };
  }
  const code = normalizePhoneOtpCode(rawCode);
  if (!code || code.length !== PHONE_OTP_CODE_LENGTH || !codesMatch(row.codeHash, hashPhoneOtp(code))) {
    await prisma.phoneOtp.updateMany({
      where: { id: row.id, attempts: { lt: PHONE_OTP_MAX_ATTEMPTS }, expiresAt: { gt: new Date() } },
      data: { attempts: { increment: 1 } },
    });
    await recordAudit({
      action: 'auth.phone_otp_failed',
      targetType: 'phone',
      targetId: phone,
      meta: { purpose, attempts: row.attempts + 1 },
    }).catch(() => undefined);
    return { ok: false, reason: 'mismatch' };
  }
  const claimed = await prisma.phoneOtp.deleteMany({
    where: {
      id: row.id,
      codeHash: row.codeHash,
      attempts: { lt: PHONE_OTP_MAX_ATTEMPTS },
      expiresAt: { gt: new Date() },
    },
  });
  if (claimed.count !== 1) return { ok: false, reason: 'claimed' };
  return { ok: true };
}

/** Public account shape — mirrors what /auth/login and /auth/register return. */
const USER_PUBLIC_SELECT = {
  id: true,
  email: true,
  username: true,
  displayName: true,
  role: true,
  phone: true,
} as const;

export async function registerPhoneOtpRoutes(app: FastifyInstance) {
  /** Ask for a code. Same answer for a known and an unknown number. */
  app.post('/api/v1/auth/phone/request', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['phone'],
        properties: { phone: { type: 'string', minLength: 6, maxLength: 24 } },
      },
    },
  }, async (req, reply) => {
    const { phone: rawPhone } = (req.body ?? {}) as { phone?: unknown };
    const phone = normalizeIranPhone(rawPhone);
    if (!phone) return reply.code(400).send({ error: 'شماره موبایل معتبر نیست. نمونه: ۰۹۱۲۳۴۵۶۷۸۹' });
    const outcome = await issueCode(phone, PURPOSE_AUTH);
    if (!outcome.ok) return reply.code(outcome.status).send({ error: outcome.error });
    return { ok: true, ttlSeconds: Math.round(PHONE_OTP_TTL_MS / 1000), resendAfterSeconds: Math.round(PHONE_OTP_RESEND_MS / 1000) };
  });

  /**
   * Spend the code. An account that already owns the number gets a session;
   * a new number gets a signed ticket for the registration step.
   */
  app.post('/api/v1/auth/phone/verify', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['phone', 'code'],
        properties: {
          phone: { type: 'string', minLength: 6, maxLength: 24 },
          code: { type: 'string', minLength: 4, maxLength: 12 },
        },
      },
    },
  }, async (req, reply) => {
    const { phone: rawPhone, code } = (req.body ?? {}) as { phone?: unknown; code?: unknown };
    const phone = normalizeIranPhone(rawPhone);
    if (!phone) return reply.code(400).send({ error: 'شماره موبایل معتبر نیست.' });
    const invalid = () => reply.code(400).send({ error: 'کد تایید نامعتبر یا منقضی شده است.' });
    const spent = await spendCode(phone, PURPOSE_AUTH, code);
    if (!spent.ok) return invalid();

    const user = await prisma.user.findUnique({ where: { phone }, select: USER_PUBLIC_SELECT });
    if (!user) {
      await recordAudit({
        action: 'auth.phone_otp_verified_new',
        targetType: 'phone',
        targetId: phone,
      }).catch(() => undefined);
      return { needsRegistration: true, phone, registerTicket: signRegisterTicket(phone) };
    }
    await prisma.user.updateMany({ where: { id: user.id, phoneVerifiedAt: null }, data: { phoneVerifiedAt: new Date() } });
    const { token } = await createSession(user.id);
    await recordAudit({
      actorId: user.id,
      actorEmail: user.email,
      action: 'auth.phone_otp_login',
      targetType: 'user',
      targetId: user.id,
    }).catch(() => undefined);
    return { token, user };
  });

  /** Finish registration for a phone that just passed verification. */
  app.post('/api/v1/auth/phone/register', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['registerTicket', 'email', 'password', 'displayName'],
        properties: {
          registerTicket: { type: 'string', minLength: 16, maxLength: 1024 },
          email: { type: 'string', minLength: 3, maxLength: 320 },
          username: { type: 'string', minLength: 3, maxLength: 32 },
          password: { type: 'string', minLength: 8, maxLength: 1024 },
          displayName: { type: 'string', minLength: 1, maxLength: 80 },
        },
      },
    },
  }, async (req, reply) => {
    if (!(await getConfigFlag('registrationEnabled', true))) {
      return reply.code(403).send({ error: 'ثبت‌نام در حال حاضر غیرفعال است.' });
    }
    const { registerTicket, email, password, displayName, username } = (req.body ?? {}) as Record<string, unknown>;
    const phone = verifyRegisterTicket(registerTicket);
    if (!phone) return reply.code(400).send({ error: 'تایید شماره موبایل منقضی شده است؛ دوباره کد بگیرید.' });
    if (typeof email !== 'string' || !email.includes('@') || typeof password !== 'string' || password.length < 8
      || typeof displayName !== 'string' || !displayName.trim()) {
      return reply.code(400).send({ error: 'ایمیل معتبر، رمز حداقل ۸ کاراکتر و نام نمایشی لازم است.' });
    }
    const normalizedEmail = email.toLowerCase().trim();
    const rawUsername = typeof username === 'string' && username.trim() ? username.trim().toLowerCase() : null;
    if (rawUsername && !/^[a-z0-9._-]{3,32}$/.test(rawUsername)) {
      return reply.code(400).send({ error: 'نام کاربری باید بین ۳ تا ۳۲ کاراکتر انگلیسی، عدد، نقطه یا خط تیره باشد.' });
    }
    const [emailTaken, usernameTaken, phoneTaken] = await Promise.all([
      prisma.user.findUnique({ where: { email: normalizedEmail }, select: { id: true } }),
      rawUsername ? prisma.user.findUnique({ where: { username: rawUsername }, select: { id: true } }) : null,
      prisma.user.findUnique({ where: { phone }, select: { id: true } }),
    ]);
    if (emailTaken) return reply.code(409).send({ error: 'این ایمیل قبلا ثبت شده.' });
    if (usernameTaken) return reply.code(409).send({ error: 'این نام کاربری قبلاً انتخاب شده است.' });
    if (phoneTaken) return reply.code(409).send({ error: 'این شماره موبایل قبلاً روی حساب دیگری ثبت شده است.' });

    try {
      const user = await prisma.user.create({
        data: {
          email: normalizedEmail,
          username: rawUsername,
          displayName: displayName.trim(),
          passwordHash: await hashPassword(password),
          role: 'user',
          phone,
          phoneVerifiedAt: new Date(),
        },
        select: USER_PUBLIC_SELECT,
      });
      const { token } = await createSession(user.id);
      await recordAudit({
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.phone_register',
        targetType: 'user',
        targetId: user.id,
      }).catch(() => undefined);
      return { token, user };
    } catch (err) {
      // A concurrent registration can win the unique indexes between the checks
      // above and the insert.
      if ((err as { code?: string })?.code === 'P2002') {
        return reply.code(409).send({ error: 'این ایمیل، نام کاربری یا شماره موبایل قبلاً ثبت شده است.' });
      }
      throw err;
    }
  });

  /** Add or replace a verified mobile number on the signed-in account. */
  app.post('/api/v1/me/phone/request', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasPersonalWrite(user)) return reply.code(401).send({ error: 'unauthenticated' });
    const { phone: rawPhone } = (req.body ?? {}) as { phone?: unknown };
    const phone = normalizeIranPhone(rawPhone);
    if (!phone) return reply.code(400).send({ error: 'شماره موبایل معتبر نیست. نمونه: ۰۹۱۲۳۴۵۶۷۸۹' });
    const owner = await prisma.user.findUnique({ where: { phone }, select: { id: true } });
    if (owner && owner.id !== user.id) {
      return reply.code(409).send({ error: 'این شماره موبایل قبلاً روی حساب دیگری ثبت شده است.' });
    }
    const outcome = await issueCode(phone, PURPOSE_LINK);
    if (!outcome.ok) return reply.code(outcome.status).send({ error: outcome.error });
    return { ok: true, ttlSeconds: Math.round(PHONE_OTP_TTL_MS / 1000), resendAfterSeconds: Math.round(PHONE_OTP_RESEND_MS / 1000) };
  });

  app.post('/api/v1/me/phone/verify', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasPersonalWrite(user)) return reply.code(401).send({ error: 'unauthenticated' });
    const { phone: rawPhone, code } = (req.body ?? {}) as { phone?: unknown; code?: unknown };
    const phone = normalizeIranPhone(rawPhone);
    if (!phone) return reply.code(400).send({ error: 'شماره موبایل معتبر نیست.' });
    const invalid = () => reply.code(400).send({ error: 'کد تایید نامعتبر یا منقضی شده است.' });
    const spent = await spendCode(phone, PURPOSE_LINK, code);
    if (!spent.ok) return invalid();
    const owner = await prisma.user.findUnique({ where: { phone }, select: { id: true } });
    if (owner && owner.id !== user.id) return invalid();
    await prisma.user.update({ where: { id: user.id }, data: { phone, phoneVerifiedAt: new Date() } });
    await recordAudit({
      actorId: user.id,
      actorEmail: user.email,
      action: 'account.phone_linked',
      targetType: 'user',
      targetId: user.id,
    }).catch(() => undefined);
    return { ok: true, phone };
  });

  /** Unlink the number: phone sign-in stops working until a new one is verified. */
  app.delete('/api/v1/me/phone', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasPersonalWrite(user)) return reply.code(401).send({ error: 'unauthenticated' });
    await prisma.user.update({ where: { id: user.id }, data: { phone: null, phoneVerifiedAt: null } });
    await recordAudit({
      actorId: user.id,
      actorEmail: user.email,
      action: 'account.phone_unlinked',
      targetType: 'user',
      targetId: user.id,
    }).catch(() => undefined);
    return { ok: true };
  });
}

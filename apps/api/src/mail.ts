/**
 * Mail (SMTP) for Kanzhe — verification links, password-reset codes and the
 * admin "send a test message" probe.
 *
 * Settings live in the `Config` table (mail.smtp.host / port / user / pass /
 * from / secure) so an operator can change them from /admin/config without a
 * redeploy; env vars `SMTP_*` / `MAIL_FROM` are the fallback for a fresh
 * install and the defaults point at the self-hosted server (mail.kanzhe.ir:587).
 * The password is stored sealed (`sealSecret`) when KANZHE_SECRET_KEY is set.
 */
import crypto from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { openSecretSafe, sealSecret } from './lib/secrets';
import { requirePermission } from './acl';
import { recordAudit } from './audit';
import { userFromRequest } from './auth';

export interface MailSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  secure: boolean;
}

const K = {
  host: 'mail.smtp.host',
  port: 'mail.smtp.port',
  user: 'mail.smtp.user',
  pass: 'mail.smtp.pass',
  from: 'mail.from',
  secure: 'mail.smtp.secure',
} as const;

/** How long a verification link stays valid. */
export const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function envDefaults(): MailSettings {
  const user = process.env.SMTP_USER || 'noreply@kanzhe.ir';
  return {
    host: process.env.SMTP_HOST || 'mail.kanzhe.ir',
    port: Number(process.env.SMTP_PORT || 587),
    user,
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || `کانژه <${user}>`,
    secure: String(process.env.SMTP_SECURE ?? 'false') === 'true',
  };
}

export async function getMailSettings(): Promise<MailSettings> {
  const d = envDefaults();
  const rows = await prisma.config.findMany({ where: { key: { in: Object.values(K) } } }).catch(() => []);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const port = Number(map.get(K.port) ?? d.port);
  return {
    host: (map.get(K.host) ?? d.host).trim(),
    port: Number.isFinite(port) && port > 0 ? port : d.port,
    user: (map.get(K.user) ?? d.user).trim(),
    // openSecret('') returns '' rather than null, so only consult the Config
    // row when it actually has a value; otherwise fall back to SMTP_PASS.
    pass: map.get(K.pass) ? (openSecretSafe(map.get(K.pass), process.env) ?? '') : d.pass,
    from: (map.get(K.from) ?? d.from).trim(),
    secure: String(map.get(K.secure) ?? d.secure) === 'true',
  };
}

export async function saveMailSettings(patch: Partial<MailSettings>): Promise<void> {
  const entries: Array<[string, string | null]> = [];
  if (patch.host !== undefined) entries.push([K.host, patch.host.trim()]);
  if (patch.port !== undefined) entries.push([K.port, String(patch.port)]);
  if (patch.user !== undefined) entries.push([K.user, patch.user.trim()]);
  if (patch.from !== undefined) entries.push([K.from, patch.from.trim()]);
  if (patch.secure !== undefined) entries.push([K.secure, String(patch.secure)]);
  // An empty password field means "keep the current one" — never wipe it by accident.
  if (typeof patch.pass === 'string' && patch.pass.length > 0) entries.push([K.pass, sealSecret(patch.pass, process.env)]);
  for (const [key, value] of entries) {
    if (value === null) continue;
    await prisma.config.upsert({ where: { key }, create: { key, value }, update: { value } });
  }
  cached = null;
}

let cached: { key: string; t: Transporter } | null = null;

function transportFor(s: MailSettings): Transporter {
  const key = `${s.host}:${s.port}:${s.user}:${s.pass}:${s.secure}:${s.from}`;
  if (cached && cached.key === key) return cached.t;
  const t = nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.secure,
    // mail.kanzhe.ir carries a public Let's Encrypt cert, so TLS is verified
    // normally; requireTLS upgrades plaintext 587 sessions before AUTH.
    requireTLS: !s.secure,
    auth: s.user ? { user: s.user, pass: s.pass } : undefined,
    connectionTimeout: 12_000,
    greetingTimeout: 12_000,
    socketTimeout: 20_000,
  });
  cached = { key, t };
  return t;
}

export function mailConfigured(s: MailSettings): boolean {
  return Boolean(s.host && s.user && s.pass);
}

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Override the From header (the panel sends as support@ or noreply@). */
  from?: string;
  replyTo?: string;
  inReplyTo?: string;
  references?: string;
  headers?: Record<string, string>;
  attachments?: Array<{ filename: string; content: Buffer | string; contentType?: string }>;
}

export async function sendMail(msg: OutgoingMail): Promise<{ messageId: string }> {
  const s = await getMailSettings();
  if (!mailConfigured(s)) throw new Error('mail is not configured');
  const info = await transportFor(s).sendMail({ from: s.from, ...msg });
  return { messageId: String(info.messageId ?? '') };
}

// ---------------------------------------------------------------------------
// Templates (plain Persian text + a small HTML shell)
// ---------------------------------------------------------------------------

function htmlShell(title: string, body: string): string {
  return `<!doctype html><html lang="fa" dir="rtl"><body style="margin:0;background:#f4f1ea;font-family:Tahoma,Verdana,sans-serif;color:#1e1b16">
  <div style="max-width:520px;margin:0 auto;padding:28px 22px">
    <div style="font-size:13px;letter-spacing:.14em;color:#8a3b2e;font-weight:700">کانژه</div>
    <h1 style="font-size:20px;margin:10px 0 18px;font-weight:700">${title}</h1>
    <div style="background:#fffdf8;border:1px solid #e3dccd;border-radius:10px;padding:18px 20px;line-height:1.9;font-size:14px">${body}</div>
    <p style="font-size:12px;color:#6f6a60;margin-top:18px">این پیام از طرف کانژه ارسال شده است؛ اگر مرتبط با حساب شما نیست، نادیده بگیرید.</p>
  </div></body></html>`;
}

export function verificationMail(link: string): { subject: string; text: string; html: string } {
  return {
    subject: 'تایید ایمیل حساب کانژه',
    text: `سلام،\n\nبرای تایید آدرس ایمیل خود روی این لینک بزنید:\n${link}\n\nاین لینک ۲۴ ساعت اعتبار دارد. اگر شما ثبت‌نام نکرده‌اید این پیام را نادیده بگیرید.`,
    html: htmlShell('تایید ایمیل', `<p>برای فعال کردن ایمیل حسابتان روی دکمه‌ی زیر بزنید:</p>
      <p style="margin:16px 0"><a href="${link}" style="display:inline-block;background:#8a3b2e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px">تایید ایمیل</a></p>
      <p>یا این آدرس را در مرورگر باز کنید:<br><span style="direction:ltr;display:inline-block;word-break:break-all;font-size:12px">${link}</span></p>
      <p>این لینک ۲۴ ساعت اعتبار دارد.</p>`),
  };
}

export function resetCodeMail(code: string, minutes: number): { subject: string; text: string; html: string } {
  return {
    subject: 'کد بازیابی رمز کانژه',
    text: `کد یکبار مصرف بازیابی رمز شما: ${code}\nاین کد تا ${minutes} دقیقه اعتبار دارد و فقط یک بار قابل استفاده است.`,
    html: htmlShell('بازیابی رمز عبور', `<p>کد یکبار مصرف شما:</p>
      <p style="font-size:26px;letter-spacing:.28em;font-weight:700;direction:ltr;text-align:center;margin:14px 0">${code}</p>
      <p>این کد تا ${minutes} دقیقه اعتبار دارد و فقط یک بار قابل استفاده است. اگر شما درخواست بازیابی نداده‌اید، این پیام را نادیده بگیرید.</p>`),
  };
}

// ---------------------------------------------------------------------------
// Editable templates (MailTemplate rows override the built-in defaults)
// ---------------------------------------------------------------------------

export interface MailTemplateVars {
  [key: string]: string | number | undefined;
}

/** Defaults shown in the admin editor and used when no override row exists. */
export const TEMPLATE_DEFAULTS: Record<string, { label: string; subject: string; bodyText: string; bodyHtml: string; sampleVars: MailTemplateVars }> = {
  verify_email: {
    label: 'تایید ایمیل حساب',
    subject: verificationMail('{{link}}').subject,
    bodyText: verificationMail('{{link}}').text,
    bodyHtml: verificationMail('{{link}}').html,
    sampleVars: { link: 'https://kanzhe.ir/verify-email?token=نمونه', email: 'user@example.com' },
  },
  reset_code: {
    label: 'کد بازیابی رمز',
    subject: resetCodeMail('12345678', 15).subject,
    bodyText: resetCodeMail('12345678', 15).text,
    bodyHtml: resetCodeMail('12345678', 15).html,
    sampleVars: { code: '12345678', minutes: 15, email: 'user@example.com' },
  },
};

function fillVars(template: string, vars: MailTemplateVars): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => String(vars[k] ?? ''));
}

/** Render an override row, or the fallback when the admin never customised it. */
export async function renderMailTemplate(
  key: string,
  vars: MailTemplateVars,
  fallback: { subject: string; text: string; html: string }
): Promise<{ subject: string; text: string; html: string }> {
  const row = await prisma.mailTemplate.findUnique({ where: { key } }).catch(() => null);
  if (!row) return fallback;
  return {
    subject: fillVars(row.subject, vars),
    text: fillVars(row.bodyText, vars),
    html: fillVars(row.bodyHtml, vars),
  };
}

// ---------------------------------------------------------------------------
// Email verification tokens
// ---------------------------------------------------------------------------

export function verificationToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  return { raw, hash };
}

/** Create a fresh verification link for a user and mail it (best effort). */
export async function issueVerificationEmail(userId: string, email: string, webBase: string): Promise<{ sent: boolean }> {
  const s = await getMailSettings();
  if (!mailConfigured(s)) return { sent: false };
  const { raw, hash } = verificationToken();
  await prisma.$transaction([
    prisma.emailVerificationToken.deleteMany({ where: { userId } }),
    prisma.emailVerificationToken.create({
      data: { userId, tokenHash: hash, expiresAt: new Date(Date.now() + VERIFY_TOKEN_TTL_MS) },
    }),
  ]);
  const link = `${webBase.replace(/\/$/, '')}/verify-email?token=${raw}`;
  try {
    const msg = await renderMailTemplate('verify_email', { link, email }, verificationMail(link));
    await sendMail({ to: email, ...msg });
    return { sent: true };
  } catch (err) {
    console.warn('[mail] verification send failed:', (err as Error)?.message ?? err);
    return { sent: false };
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export function registerMailRoutes(app: FastifyInstance, opts: { webBase?: string } = {}): void {
  const webBase = opts.webBase || process.env.PUBLIC_ORIGIN || 'https://kanzhe.ir';

  app.get('/api/v1/admin/config/mail', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const s = await getMailSettings();
    return {
      mail: { host: s.host, port: s.port, user: s.user, from: s.from, secure: s.secure, hasPassword: Boolean(s.pass), configured: mailConfigured(s) },
    };
  });

  app.put('/api/v1/admin/config/mail', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: Partial<MailSettings> = {};
    if (typeof body.host === 'string') patch.host = body.host;
    if (typeof body.user === 'string') patch.user = body.user;
    if (typeof body.from === 'string') patch.from = body.from;
    if (typeof body.pass === 'string') patch.pass = body.pass;
    if (typeof body.secure === 'boolean') patch.secure = body.secure;
    if (body.port !== undefined) {
      const p = Number(body.port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) return reply.code(400).send({ error: 'port باید عددی بین ۱ تا ۶۵۵۳۵ باشد' });
      patch.port = p;
    }
    await saveMailSettings(patch);
    const s = await getMailSettings();
    await recordAudit({
      actorId: (await userFromRequest(req))?.id ?? null,
      action: 'config.mail.save',
      targetType: 'config',
      targetId: 'mail',
      meta: { host: s.host, port: s.port, user: s.user, from: s.from, secure: s.secure },
    }).catch(() => undefined);
    return { mail: { host: s.host, port: s.port, user: s.user, from: s.from, secure: s.secure, hasPassword: Boolean(s.pass), configured: mailConfigured(s) } };
  });

  /** Send a probe message so the operator can prove the credentials work. */
  app.post('/api/v1/admin/config/mail/test', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as { to?: unknown };
    const to = typeof body.to === 'string' ? body.to.trim() : '';
    if (!to.includes('@')) return reply.code(400).send({ error: 'ایمیل گیرنده معتبر لازم است' });
    if (!mailConfigured(await getMailSettings())) return reply.code(400).send({ error: 'SMTP تنظیم نشده است' });
    try {
      const r = await sendMail({
        to,
        subject: 'تست ایمیل کانژه',
        text: 'این یک ایمیل تست از تنظیمات SMTP کانژه است. اگر آن را می‌بینید، ارسال کار می‌کند.',
        html: htmlShell('تست ایمیل', '<p>این یک ایمیل تست از تنظیمات SMTP کانژه است. اگر آن را می‌بینید، ارسال کار می‌کند.</p>'),
      });
      return { ok: true, messageId: r.messageId };
    } catch (err) {
      return reply.code(502).send({ error: `ارسال ناموفق: ${(err as Error)?.message ?? 'unknown'}`.slice(0, 240) });
    }
  });

  /** Spend a verification token from the emailed link. */
  app.post('/api/v1/auth/verify-email', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: { type: 'object', required: ['token'], properties: { token: { type: 'string', minLength: 16, maxLength: 200 } } },
    },
  }, async (req, reply) => {
    const { token } = (req.body ?? {}) as { token?: unknown };
    if (typeof token !== 'string' || token.length < 16) return reply.code(400).send({ error: 'لینک تایید نامعتبر است.' });
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const row = await prisma.emailVerificationToken.findUnique({ where: { tokenHash: hash }, select: { id: true, userId: true, expiresAt: true } });
    if (!row || row.expiresAt.getTime() < Date.now()) {
      return reply.code(400).send({ error: 'لینک تایید منقضی یا نامعتبر است.' });
    }
    await prisma.$transaction([
      prisma.user.update({ where: { id: row.userId }, data: { emailVerifiedAt: new Date() } }),
      prisma.emailVerificationToken.deleteMany({ where: { userId: row.userId } }),
    ]);
    await recordAudit({ actorId: row.userId, action: 'auth.email_verified', targetType: 'user', targetId: row.userId }).catch(() => undefined);
    return { ok: true };
  });

  /** Ask for a fresh verification link (same reply whether or not the address exists). */
  app.post('/api/v1/auth/verify-email/resend', {
    config: { rateLimit: { max: 3, timeWindow: '5 minutes' } },
    schema: { body: { type: 'object', required: ['email'], properties: { email: { type: 'string', minLength: 3, maxLength: 320 } } } },
  }, async (req) => {
    const { email } = (req.body ?? {}) as { email?: unknown };
    if (typeof email === 'string' && email.includes('@')) {
      const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() }, select: { id: true, email: true, emailVerifiedAt: true } });
      if (user && !user.emailVerifiedAt) {
        void issueVerificationEmail(user.id, user.email, webBase).catch(() => undefined);
      }
    }
    return { ok: true };
  });
}

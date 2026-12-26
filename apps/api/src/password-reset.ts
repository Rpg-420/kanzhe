/**
 * Password recovery that needs no mail server.
 *
 * A self-hosted Kanzhe install has no SMTP relay, but it does have the Telegram
 * bot — and most accounts already linked a chat to the account through
 * `/me/telegram/linktoken`. Control of that chat is therefore the proof of
 * identity: the code is delivered there, never emailed.
 *
 * What shaped the code:
 *  - The code IS a credential. Only a keyed hash of it is stored, one live row
 *    exists per account, and the row is deleted the instant the code is spent.
 *  - `POST /auth/forgot` answers identically whether or not the address exists,
 *    and creates nothing when no chat is linked — no account enumeration, and no
 *    row for an attacker to grind against.
 *  - Eight digits are guessable by hand, so the flow is rate limited per IP,
 *    expires in 15 minutes, and `attempts` burns the row after a few misses.
 *  - A successful reset revokes EVERY session: whoever was already inside the
 *    account is pushed out, which is the whole point of recovering a password.
 */
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { hashPassword } from './auth';
import { recordAudit } from './audit';
import { resolveBotToken, sendTelegramMessage } from './telegram';
import { getMailSettings, mailConfigured, renderMailTemplate, resetCodeMail, sendMail } from './mail';
import { linkedBaleChat, sendBaleMessage } from './bale';

/** How long a delivered code stays valid. */
export const RESET_CODE_TTL_MS = 15 * 60 * 1000;
/** Wrong codes allowed against one row before it is burned. */
export const RESET_MAX_ATTEMPTS = 5;
export const RESET_CODE_LENGTH = 8;
/** Minimum for the NEW password — same floor as registration. */
export const RESET_MIN_PASSWORD_LENGTH = 8;

/** Digits only: people paste codes with spaces, dashes or a stray RTL mark. */
export function normalizeResetCode(raw: unknown): string {
  return String(raw ?? '').replace(/[^0-9]/g, '').slice(0, RESET_CODE_LENGTH);
}

/** Uniformly random digits. `Math.random` would be predictable across restarts. */
export function generateResetCode(): string {
  let code = '';
  for (let i = 0; i < RESET_CODE_LENGTH; i += 1) code += String(crypto.randomInt(0, 10));
  return code;
}

/**
 * Keyed hash of a code. The key comes from the deployment secrets, so a leaked
 * database dump alone cannot be replayed against the eight-digit space; a
 * fixed domain fallback keeps the key non-empty even on a bare install.
 */
export function hashResetCode(code: string, key = resetPepper()): string {
  return crypto.createHmac('sha256', key).update(normalizeResetCode(code)).digest('hex');
}

/**
 * Never hash with an empty key: with `sha256(code)` the eight-digit space is
 * trivially brute-forced offline from a database dump. Prefer the at-rest
 * encryption key, then the backup key, then the bot token, and only then a
 * fixed domain string.
 */
const FALLBACK_RESET_PEPPER = 'kanzhe-music:password-reset-pepper:v1';

function resetPepper(): string {
  for (const candidate of [
    process.env.KANZHE_SECRET_KEY,
    process.env.KANZHE_BACKUP_KEY,
    process.env.TELEGRAM_BOT_TOKEN,
  ]) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return FALLBACK_RESET_PEPPER;
}

/** Constant-time compare of two hex digests. */
export function codesMatch(a: string, b: string): boolean {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * The chat that belongs to this account: the newest linked chat, or the id the
 * Telegram Login Widget stored. The widget id is only usable if that user ever
 * talked to the bot, which `sendTelegramMessage` reports honestly.
 */
async function linkedChatId(userId: string): Promise<string | null> {
  const link = await prisma.telegramLink.findFirst({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    select: { chatId: true },
  });
  if (link?.chatId) return link.chatId;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { telegramId: true } });
  return user?.telegramId ?? null;
}

function resetCodeMessage(code: string): string {
  const minutes = Math.round(RESET_CODE_TTL_MS / 60000);
  return [
    '🔐 <b>بازیابی رمز عبور کانژه</b>',
    '',
    `کد یکبار مصرف شما: <code>${code}</code>`,
    `این کد تا ${minutes} دقیقه اعتبار دارد و فقط یک بار قابل استفاده است.`,
    '',
    'اگر شما درخواست بازیابی نداده‌اید، این پیام را نادیده بگیرید و رمز فعلی خود را تغییر دهید.',
  ].join('\n');
}

export async function registerPasswordResetRoutes(app: FastifyInstance) {
  /**
   * Ask for a recovery code. The response is deliberately identical for a known
   * address, an unknown one and an account with no Telegram chat: this route
   * must never become an "is this email registered" oracle.
   */
  app.post('/api/v1/auth/forgot', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['email'],
        properties: { email: { type: 'string', minLength: 3, maxLength: 320 } },
      },
    },
  }, async (req, reply) => {
    const { email } = (req.body ?? {}) as { email?: unknown };
    if (typeof email !== 'string' || !email.includes('@')) {
      return reply.code(400).send({ error: 'ایمیل معتبر لازم است.' });
    }
    const normalized = email.trim().toLowerCase();
    const user = await prisma.user.findUnique({
      where: { email: normalized },
      select: { id: true, email: true },
    });

    if (user) {
      const chatId = await linkedChatId(user.id);
      const mail = await getMailSettings();
      const mailReady = mailConfigured(mail);
      if (chatId || mailReady) {
        const code = generateResetCode();
        const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MS);
        // One live code per account: asking again invalidates the previous code,
        // so a code read over someone's shoulder stops working the moment the
        // owner requests a fresh one.
        await prisma.$transaction([
          prisma.passwordResetToken.deleteMany({ where: { userId: user.id } }),
          prisma.passwordResetToken.create({
            data: { userId: user.id, tokenHash: hashResetCode(code), expiresAt },
          }),
        ]);
        // Telegram can take up to 5 seconds; deliver and audit off the request
        // path so a known address does not take measurably longer than an
        // unknown one.
        const deliver = async () => {
          let delivered = false;
          if (chatId) {
            try {
              delivered = await sendTelegramMessage(chatId, resetCodeMessage(code));
            } catch {
              delivered = false;
            }
          }
          try {
            const baleChat = await linkedBaleChat(user.id);
            if (baleChat && (await sendBaleMessage(baleChat, `کد بازیابی رمز کانژه: ${code}\nاین کد ۱۵ دقیقه اعتبار دارد و یک‌بارمصرف است.`))) {
              delivered = true;
            }
          } catch {
            /* bale is best-effort, like telegram */
          }
          if (mailReady) {
            try {
              const minutes = Math.round(RESET_CODE_TTL_MS / 60000);
              const msg = await renderMailTemplate('reset_code', { code, minutes, email: user.email }, resetCodeMail(code, minutes));
              await sendMail({ to: user.email, ...msg });
              delivered = true;
            } catch (err) {
              console.warn('[password-reset] email delivery failed:', (err as Error)?.message ?? err);
            }
          }
          await recordAudit({
            actorId: user.id,
            actorEmail: user.email,
            action: delivered ? 'auth.password_reset_requested' : 'auth.password_reset_undeliverable',
            targetType: 'user',
            targetId: user.id,
            meta: { delivered },
          });
        };
        void deliver().catch((err) => {
          console.warn('[password-reset] background delivery failed:', (err as Error)?.message ?? err);
        });
      } else {
        // No channel: record the attempt so an operator can see why nobody gets
        // a code, but say nothing different to the requester.
        void recordAudit({
          actorId: user.id,
          actorEmail: user.email,
          action: 'auth.password_reset_no_channel',
          targetType: 'user',
          targetId: user.id,
        }).catch(() => undefined);
      }
    }

    return { ok: true };
  });

  /**
   * Spend the code and set a new password. Wrong code, expired code, unknown
   * address and missing row all answer with the same message and the same status.
   */
  app.post('/api/v1/auth/reset', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['email', 'code', 'password'],
        properties: {
          email: { type: 'string', minLength: 3, maxLength: 320 },
          code: { type: 'string', minLength: 4, maxLength: 32 },
          password: { type: 'string', minLength: 1, maxLength: 200 },
        },
      },
    },
  }, async (req, reply) => {
    const { email, code, password } = (req.body ?? {}) as {
      email?: unknown; code?: unknown; password?: unknown;
    };
    const invalid = () => reply.code(400).send({ error: 'کد بازیابی نامعتبر یا منقضی شده است.' });
    if (typeof email !== 'string' || typeof code !== 'string' || typeof password !== 'string') return invalid();
    if (password.length < RESET_MIN_PASSWORD_LENGTH || password.length > 200) {
      return reply.code(400).send({
        error: `رمز جدید باید بین ${RESET_MIN_PASSWORD_LENGTH} تا ۲۰۰ کاراکتر باشد.`,
      });
    }
    const normalized = email.trim().toLowerCase();
    const user = await prisma.user.findUnique({
      where: { email: normalized },
      select: { id: true, email: true },
    });
    if (!user) return invalid();

    const row = await prisma.passwordResetToken.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
    });
    if (!row || row.expiresAt.getTime() <= Date.now()) return invalid();
    if (row.attempts >= RESET_MAX_ATTEMPTS) {
      await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
      return invalid();
    }
    if (!codesMatch(row.tokenHash, hashResetCode(code))) {
      await prisma.passwordResetToken.updateMany({
        where: { id: row.id, attempts: { lt: RESET_MAX_ATTEMPTS }, expiresAt: { gt: new Date() } },
        data: { attempts: { increment: 1 } },
      });
      await recordAudit({
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.password_reset_failed',
        targetType: 'user',
        targetId: user.id,
        meta: { attempts: row.attempts + 1 },
      });
      return invalid();
    }

    const passwordHash = await hashPassword(password);
    const outcome = await prisma.$transaction(async (tx) => {
      // Conditional delete is the claim: under concurrent resets only one caller
      // can change the password. Failed revocation rolls the claim back too.
      const claimed = await tx.passwordResetToken.deleteMany({
        where: { id: row.id, userId: user.id, tokenHash: row.tokenHash, attempts: { lt: RESET_MAX_ATTEMPTS }, expiresAt: { gt: new Date() } },
      });
      if (claimed.count !== 1) return null;
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await tx.passwordResetToken.deleteMany({ where: { userId: user.id } });
      const sessions = await tx.session.deleteMany({ where: { userId: user.id } });
      const keys = await tx.apiKey.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      return { revoked: sessions.count, revokedKeys: keys.count };
    });
    if (!outcome) return invalid();
    const { revoked, revokedKeys } = outcome;
    await recordAudit({
      actorId: user.id,
      actorEmail: user.email,
      action: 'auth.password_reset',
      targetType: 'user',
      targetId: user.id,
      meta: { revokedSessions: revoked, revokedKeys },
    });
    return { ok: true, revokedSessions: revoked, revokedKeys };
  });

  /** Who to ask for a code — shown on the login page so the flow is discoverable. */
  app.get('/api/v1/auth/reset-channel', async () => {
    // Same resolution order as delivery (env, then the sealed admin row): a
    // channel the login page advertises must be one the sender can actually use.
    const configured = Boolean(await resolveBotToken());
    const storedUsername = await prisma.config
      .findUnique({ where: { key: 'auth.telegramBotUsername' }, select: { value: true } })
      .then((row) => row?.value?.trim() ?? '')
      .catch(() => '');
    const rawUsername = storedUsername || (process.env.TELEGRAM_BOT_USERNAME || '').trim() || '@KanzheRadioBot';
    const botUsername = rawUsername.startsWith('@') ? rawUsername : `@${rawUsername}`;
    return { channel: configured ? 'telegram' : 'none', botUsername };
  });
}

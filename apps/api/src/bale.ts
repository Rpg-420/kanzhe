/**
 * Bale (بله) bot channel — an Iranian messenger with a Telegram-compatible Bot
 * API, reachable directly from the Iran server (no relay needed). It mirrors
 * the Telegram chat-linking flow: the user sends `/linktoken` to the bot, puts
 * the signed token into the site (POST /api/v1/me/bale/linktoken), and the chat
 * is bound to the account (BaleLink row). Linked chats receive the same kind of
 * notifications as Telegram (password-reset code today; more callers can use
 * linkedBaleChat + sendBaleMessage).
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { readPublishedRelease } from './app-release';
import { createSupportTicket, getChatPrefs, isAdminChat, listPublicPlaylists, pendingReport, setChatPref, statusReport } from './bot-services';
import { userFromRequest } from './auth';
import { hasPersonalAccess, hasPersonalWrite } from './acl';
import { createChatLinkToken, readChatLinkToken } from './telegram';

export function baleApiBase(env: NodeJS.ProcessEnv = process.env): string {
  return (env.BALE_API_BASE || 'https://tapi.bale.ai').trim().replace(/\/+$/, '');
}

export function baleBotToken(): string {
  return (process.env.BALE_BOT_TOKEN || '').trim();
}

/** Send one plain-text message through the Bale bot. Never throws. */
/** Send a photo message by URL (Bale fetches the image). Returns false when rejected. */
/** Send a playable audio message by URL (Bale fetches the file from the CDN). */
export async function sendBaleAudio(
  chatId: string | number,
  audioUrl: string,
  caption = '',
  opts: { title?: string; performer?: string; token?: string } = {},
): Promise<boolean> {
  const token = opts.token ?? baleBotToken();
  if (!token) return false;
  try {
    const res = await fetch(`${baleApiBase()}/bot${token}/sendAudio`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        audio: audioUrl,
        ...(opts.title ? { title: opts.title.slice(0, 64) } : {}),
        ...(opts.performer ? { performer: opts.performer.slice(0, 64) } : {}),
        ...(caption ? { caption } : {}),
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return false;
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return j.ok === true;
  } catch {
    return false;
  }
}

/** Send a document by URL (Bale fetches it; Bale's servers are in Iran so kanzhe.ir is reachable). */
export async function sendBaleDocument(chatId: string | number, documentUrl: string, caption = '', opts: { token?: string } = {}): Promise<boolean> {
  const token = opts.token ?? baleBotToken();
  if (!token) return false;
  try {
    const res = await fetch(`${baleApiBase()}/bot${token}/sendDocument`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, document: documentUrl, ...(caption ? { caption } : {}) }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) return false;
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return j.ok === true;
  } catch {
    return false;
  }
}

/** Upload an OGG/Opus clip as a voice message (multipart, direct to Bale). */
export async function sendBaleVoice(chatId: string | number, ogg: Buffer, opts: { duration?: number; token?: string } = {}): Promise<boolean> {
  const token = opts.token ?? baleBotToken();
  if (!token) return false;
  try {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    if (opts.duration) fd.append('duration', String(Math.round(opts.duration)));
    fd.append('voice', new Blob([ogg as unknown as BlobPart], { type: 'audio/ogg' }), 'demo.ogg');
    const res = await fetch(`${baleApiBase()}/bot${token}/sendVoice`, { method: 'POST', body: fd, signal: AbortSignal.timeout(90000) });
    if (!res.ok) return false;
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return j.ok === true;
  } catch {
    return false;
  }
}

export async function sendBalePhoto(chatId: string | number, photoUrl: string, caption = '', opts: { token?: string } = {}): Promise<boolean> {
  const token = opts.token ?? baleBotToken();
  if (!token) return false;
  try {
    const res = await fetch(`${baleApiBase()}/bot${token}/sendPhoto`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, photo: photoUrl, ...(caption ? { caption } : {}) }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return false;
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return j.ok === true;
  } catch {
    return false;
  }
}

export async function sendBaleMessage(chatId: string | number, text: string, opts: { token?: string; replyMarkup?: unknown } = {}): Promise<boolean> {
  const token = opts.token ?? baleBotToken();
  if (!token || chatId === undefined || chatId === null || !String(chatId).trim() || !text) return false;
  try {
    const res = await fetch(`${baleApiBase()}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, ...(opts.replyMarkup !== undefined ? { reply_markup: opts.replyMarkup } : {}) }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The Bale chat bound to a user, if any (latest link wins). */
export async function linkedBaleChat(userId: string): Promise<string | null> {
  const link = await prisma.baleLink
    .findFirst({ where: { userId }, select: { chatId: true }, orderBy: { createdAt: 'desc' } })
    .catch(() => null);
  return link?.chatId ?? null;
}

export function registerBaleRoutes(app: FastifyInstance): void {
  async function me(req: { headers: Record<string, string | string[] | undefined> }) {
    const user = await userFromRequest(req);
    return user && hasPersonalAccess(user) ? user : null;
  }
  async function meWrite(req: { headers: Record<string, string | string[] | undefined> }) {
    const user = await userFromRequest(req);
    return user && hasPersonalWrite(user) ? user : null;
  }

  app.get('/api/v1/me/bale', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const link = await prisma.baleLink
      .findFirst({ where: { userId: user.id }, select: { chatId: true, createdAt: true }, orderBy: { createdAt: 'desc' } })
      .catch(() => null);
    return {
      linked: !!link,
      chatId: link?.chatId ?? null,
      createdAt: link?.createdAt.getTime() ?? null,
      botUsername: (process.env.BALE_BOT_USERNAME || '').trim(),
      available: Boolean(baleBotToken()),
    };
  });

  /** Redeem the signed token the bot sent to a chat (mirrors Telegram). */
  app.post('/api/v1/me/bale/linktoken', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { token } = (req.body ?? {}) as { token?: unknown };
    if (typeof token !== 'string' || !token.trim()) {
      return reply.code(400).send({ error: 'توکن لازم است — آن را از ربات بله بگیرید (/linktoken).' });
    }
    const parsed = readChatLinkToken(token.trim());
    if (!parsed) {
      return reply.code(403).send({ error: 'توکن نامعتبر یا منقضی است — در چت ربات دوباره /linktoken را بزن.' });
    }
    const chatId = String(parsed.chatId);
    await prisma.baleLink.upsert({ where: { chatId }, create: { chatId, userId: user.id }, update: { userId: user.id } });
    void sendBaleMessage(chatId, '✅ این چت به حساب کانژه شما متصل شد. از این پس کد بازیابی و اطلاع‌رسانی‌ها همین‌جا می‌آید. برای جدا کردن: /unlink').catch(() => false);
    return { ok: true, chatId };
  });

  app.delete('/api/v1/me/bale', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const res = await prisma.baleLink.deleteMany({ where: { userId: user.id } });
    return { ok: true, removed: res.count };
  });

  /**
   * Bale bot webhook. The user bot URL carries ?s=<BALE_WEBHOOK_SECRET>; the ops
   * bot has its own path (/api/v1/bale/admin-webhook) and token.
   * Commands: /start /help /linktoken /unlink /id.
   */
  function secretOk(req: { headers: Record<string, string | string[] | undefined>; query?: unknown }): boolean {
    const secret = (process.env.BALE_WEBHOOK_SECRET || '').trim();
    if (!secret) return process.env.NODE_ENV !== 'production';
    const q = String(((req.query ?? {}) as { s?: string }).s ?? '');
    const hdr = String(req.headers['x-bale-bot-api-secret-token'] ?? '');
    return q === secret || hdr === secret;
  }

  const BTN_MAP: Record<string, string> = {
    '🔎 جست‌وجو': '/search',
    '🔥 داغ‌ترین‌ها': '/hot',
    '🆕 تازه‌ها': '/new',
    '🎲 آهنگ تصادفی': '/random',
    '👤 پروفایل': '/profile',
    '⚙️ تنظیمات': '/settings',
    '📱 اپلیکیشن': '/app',
    '🛠 پشتیبانی': '/support',
    '📚 پلی‌لیست‌ها': '/playlists',
    '📊 وضعیت': '/status',
  };
  const mainMenuKeyboard = {
    keyboard: [
      [{ text: '🔎 جست‌وجو' }, { text: '🔥 داغ‌ترین‌ها' }],
      [{ text: '🆕 تازه‌ها' }, { text: '🎲 آهنگ تصادفی' }],
      [{ text: '👤 پروفایل' }, { text: '⚙️ تنظیمات' }],
      [{ text: '📱 اپلیکیشن' }, { text: '🛠 پشتیبانی' }],
      [{ text: '📚 پلی‌لیست‌ها' }, { text: '📊 وضعیت' }],
    ],
    resize_keyboard: true,
  };
  const awaitKey = (chatId: string | number) => `botAwait.bale.${chatId}`;
  const getAwait = async (chatId: string | number): Promise<string> => {
    const row = await prisma.config.findUnique({ where: { key: awaitKey(chatId) } }).catch(() => null);
    return row?.value ?? '';
  };
  const setAwait = async (chatId: string | number, v: string): Promise<void> => {
    await prisma.config.upsert({ where: { key: awaitKey(chatId) }, create: { key: awaitKey(chatId), value: v }, update: { value: v } }).catch(() => undefined);
  };

  async function handleBaleUpdate(req: { body?: unknown }, token: string): Promise<{ ok: boolean }> {
    const update = (req.body ?? {}) as { message?: { chat?: { id?: number | string }; text?: string } };
    const chatId = update.message?.chat?.id;
    let text = (update.message?.text ?? '').trim();
    if (chatId === undefined || !text) return { ok: true };
    const isButton = Boolean(BTN_MAP[text]);
    if (isButton) {
      text = BTN_MAP[text]!;
    } else if (!text.startsWith('/')) {
      const awaiting = await getAwait(chatId);
      if (awaiting === 'editname') {
        await setAwait(chatId, '');
        const name = text.slice(0, 40);
        const link = await prisma.baleLink.findUnique({ where: { chatId: String(chatId) }, select: { userId: true } }).catch(() => null);
        if (!link) await sendBaleMessage(chatId, 'حساب شما به این چت متصل نیست؛ ابتدا /linktoken.', { token });
        else if (name.length < 2) await sendBaleMessage(chatId, 'نام نمایشی باید حداقل ۲ کاراکتر باشد. دوباره /editname را بزن.', { token });
        else {
          await prisma.user.update({ where: { id: link.userId }, data: { displayName: name } }).catch(() => undefined);
          await sendBaleMessage(chatId, `✅ نام نمایشی به «${name}» تغییر کرد.`, { token });
        }
        return { ok: true };
      }
      if (awaiting === 'search') {
        await setAwait(chatId, '');
        text = `/search ${text}`;
      } else if (text === '🔎 جست‌وجو') {
        await setAwait(chatId, 'search');
        await sendBaleMessage(chatId, '🔎 نام آهنگ یا خواننده را در پیام بعدی بنویس.', { token });
        return { ok: true };
      } else {
        await sendBaleMessage(chatId, `برای جست‌وجو بنویسید:\n/search ${text.slice(0, 60)}\n\nراهنما: /help`, { token });
        return { ok: true };
      }
    }
    let cmd = text.startsWith('/') ? text.split(/\s+/)[0].replace(/@\S+$/, '').toLowerCase() : '';
    // Deep links: ble.ir/<bot>?start=app arrives as "/start app" → run /app.
    if (cmd === '/start') {
      const target = (text.split(/\s+/)[1] ?? '').toLowerCase();
      if (['app', 'support', 'new', 'hot', 'random', 'playlists', 'settings', 'profile', 'id'].includes(target)) {
        text = `/${target}`;
        cmd = `/${target}`;
      }
    }
    let replyText = '';
    if (cmd === '/start') {
      replyText = 'به ربات رسمی «رادیو کانژه» خوش آمدید! 🎧\n\n• اتصال چت به حساب: /linktoken و سپس وارد کردن توکن در سایت (پروفایل ← اتصال بله)\n• تازه‌ها: /new — تصادفی: /random — خواننده: /artist <نام>\n• اپلیکیشن: /app — پشتیبانی: /support — وب‌سایت: /site\n• /unlink — جدا کردن حساب · /id — شناسه‌ی چت · /help — راهنما\n\nhttps://kanzhe.ir';
    } else if (cmd === '/help') {
      replyText = 'دستورهای ربات:\n/start — خوش‌آمد\n/new — تازه‌ترین آهنگ‌ها\n/random — یک آهنگ تصادفی\n/hot — داغ‌ترین‌ها\n/profile — پروفایل من · /editname — ویرایش نام نمایشی\n/artist <نام خواننده> — آهنگ‌های یک خواننده\n/app — دریافت اپلیکیشن\n/support متن پیام — پشتیبانی\n/playlists — پلی‌لیست‌ها\n/settings — تنظیم اعلان‌ها\n/site — وب‌سایت کانژه\n/linktoken — گرفتن توکن اتصال این چت به حساب\n/unlink — جدا کردن این چت از حساب\n/id — نمایش شناسه‌ی این چت\n/help — همین راهنما';
    } else if (cmd === '/app') {
      const rel = await readPublishedRelease().catch(() => null);
      const main = rel?.apkUrl ?? 'https://kanzhe.ir/downloads/jamio-mobile-universal.apk';
      const alt = rel?.apkUrlUniversal && rel.apkUrlUniversal !== main ? `\nهمه‌دستگاه‌ها: ${rel.apkUrlUniversal}` : '';
      const fileSent = await sendBaleDocument(chatId, main, `📱 اپلیکیشن کانژه${rel?.versionName ? ` — نسخه ${rel.versionName}` : ''} (اندروید)`, { token }).catch(() => false);
      replyText = `${fileSent ? '✅ فایل اپلیکیشن بالا ارسال شد.\n' : ''}📱 اپلیکیشن کانژه${rel?.versionName ? ` — نسخه ${rel.versionName}` : ''} (اندروید):\n• arm64: ${main}${alt}\n\niOS: از وب نسخه‌ی موبایل استفاده کنید: https://m.kanzhe.ir/`;
    } else if (cmd === '/support') {
      const msg = text.replace(/^\/support\S*\s*/i, '').trim();
      if (msg) {
        const ticket = await createSupportTicket('bale', chatId, msg);
        replyText = `✅ پیام شما برای پشتیبانی ثبت شد (شماره: ${ticket.id.slice(0, 8)}).\nبه‌زودی همین‌جا یا با ایمیل پاسخ می‌دهیم.`;
      } else {
        replyText = '🛠 پشتیبانی کانژه:\nبرای ثبت پیام بنویس: /support متن پیامت\n\n📧 support@kanzhe.ir\n📝 ثبت درخواست: https://kanzhe.ir/requests\n\nپیام‌ها معمولاً تا ۲۴ ساعت پاسخ داده می‌شوند.';
      }
    } else if (cmd === '/settings') {
      const arg = text.split(/\s+/).slice(1).join(' ').trim().toLowerCase();
      const cur = await getChatPrefs('bale', chatId);
      let next = cur;
      if (arg === 'on' || arg === 'روشن' || arg === 'recap on') next = await setChatPref('bale', chatId, { recap: true });
      else if (arg === 'off' || arg === 'خاموش' || arg === 'recap off') next = await setChatPref('bale', chatId, { recap: false });
      replyText = `⚙️ تنظیمات اعلان‌های این چت\n\n• گزارش ماهانه: ${next.recap ? 'روشن 🔔' : 'خاموش 🔕'}\n\nبرای تغییر بفرست: /settings on یا /settings off\nکد بازیابی رمز همیشه فرستاده می‌شود.`;
    } else if (cmd === '/status') {
      replyText = (await isAdminChat('bale', chatId)) ? await statusReport() : 'این دستور فقط برای ادمین است.';
    } else if (cmd === '/pending') {
      replyText = (await isAdminChat('bale', chatId)) ? await pendingReport() : 'این دستور فقط برای ادمین است.';
    } else if (cmd === '/hot') {
      const hot = await prisma.playEvent.groupBy({ by: ['trackId'], _count: { _all: true }, orderBy: { _count: { trackId: 'desc' } }, take: 5 }).catch(() => [] as Array<{ trackId: string; _count: { _all: number } }>);
      const ids = hot.map((h) => h.trackId);
      const rows = ids.length > 0
        ? await prisma.track.findMany({ where: { id: { in: ids }, hiddenFromPublic: false }, select: { id: true, slug: true, title: true, artistName: true } }).catch(() => [])
        : [];
      const ordered = ids.map((id) => rows.find((r) => r.id === id)).filter(Boolean) as typeof rows;
      const list = ordered.length > 0 ? ordered : await prisma.track.findMany({ where: { hiddenFromPublic: false }, orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, slug: true, title: true, artistName: true } }).catch(() => []);
      replyText = list.length > 0
        ? '🔥 داغ‌ترین‌های کانژه:\n\n' + list.map((t, i) => `${i + 1}. ${t.title} — ${t.artistName}\nhttps://kanzhe.ir/track/${encodeURIComponent(t.slug || t.id)}`).join('\n\n')
        : 'فعلاً آهنگی ثبت نشده است.';
    } else if (cmd === '/playlists') {
      const lists = await listPublicPlaylists();
      replyText = lists.length > 0
        ? '🎧 پلی‌لیست‌های کانژه:\n\n' + lists.map((p, i) => `${i + 1}. ${p.title}\nhttps://kanzhe.ir/playlist/${encodeURIComponent(p.id)}`).join('\n\n')
        : 'فعلاً پلی‌لیست عمومی ثبت نشده است.';
    } else if (cmd === '/site') {
      replyText = '🔎 رادیو کانژه: https://kanzhe.ir';
    } else if (cmd === '/new') {
      const fresh = await prisma.track.findMany({
        where: { hiddenFromPublic: false },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, slug: true, title: true, artistName: true },
      }).catch(() => []);
      replyText = fresh.length > 0
        ? `🆕 تازه‌ترین آهنگ‌های کانژه:\n\n${fresh.map((t, i) => `${i + 1}. ${t.title} — ${t.artistName}\nhttps://kanzhe.ir/track/${encodeURIComponent(t.slug || t.id)}`).join('\n\n')}`
        : 'فعلاً آهنگی ثبت نشده است.';
    } else if (cmd === '/random') {
      const rows = await prisma.$queryRaw<Array<{ id: string; slug: string | null; title: string; artistName: string }>>`
        SELECT id, slug, title, "artistName" FROM "Track" WHERE "hiddenFromPublic" = false ORDER BY random() LIMIT 1
      `.catch(() => []);
      const t = rows[0];
      replyText = t
        ? `🎲 ${t.title}\n🎤 ${t.artistName}\n\n▶️ پخش: https://kanzhe.ir/track/${encodeURIComponent(t.slug || t.id)}`
        : 'فعلاً آهنگی برای پیشنهاد نیست.';
    } else if (cmd === '/artist') {
      const name = text.split(/\s+/).slice(1).join(' ').trim();
      if (!name) {
        replyText = 'نام خواننده را بعد از /artist بنویسید.';
      } else {
        const hits = await prisma.track.findMany({
          where: { hiddenFromPublic: false, artistName: { contains: name, mode: 'insensitive' } },
          take: 5,
          orderBy: { createdAt: 'desc' },
          select: { id: true, slug: true, title: true, artistName: true },
        }).catch(() => []);
        replyText = hits.length > 0
          ? `🎤 ${name}:\n\n${hits.map((t, i) => `${i + 1}. ${t.title}\nhttps://kanzhe.ir/track/${encodeURIComponent(t.slug || t.id)}`).join('\n\n')}`
          : `آهنگی از «${name}» پیدا نشد.`;
      }
    } else if (cmd === '/profile') {
      const link = await prisma.baleLink.findUnique({ where: { chatId: String(chatId) }, select: { userId: true } }).catch(() => null);
      if (!link) {
        replyText = '👤 حساب شما هنوز به این چت متصل نیست.\n/linktoken را بزن و توکن را در پروفایل سایت (https://kanzhe.ir/profile) وارد کن.';
      } else {
        const u = await prisma.user.findUnique({ where: { id: link.userId }, select: { displayName: true, username: true, email: true, phone: true, phoneVerifiedAt: true, role: true, createdAt: true } }).catch(() => null);
        replyText = u
          ? `👤 پروفایل شما\n\nنام نمایشی: ${u.displayName}\nنام کاربری: ${u.username ? '@' + u.username : '—'}\nایمیل: ${u.email}\nشماره: ${u.phone ? (u.phoneVerifiedAt ? '✅ ' : '') + u.phone : '— ثبت نشده'}\nنقش: ${u.role}\nعضویت: ${new Date(u.createdAt).toLocaleDateString('fa-IR')}\n\nبرای ویرایش نام نمایشی: /editname`
          : 'حساب یافت نشد.';
      }
    } else if (cmd === '/editname') {
      await setAwait(chatId, 'editname');
      replyText = '✏️ نام نمایشی جدیدت را در پیام بعدی بنویس (۲ تا ۴۰ کاراکتر).';
    } else if (cmd === '/linktoken') {
      try {
        const token2 = createChatLinkToken(String(chatId));
        replyText = `توکن اتصال این چت (اعتبار محدود):\n${token2}\n\nآن را در سایت کانژه، بخش پروفایل ← اتصال بله وارد کنید.`;
      } catch {
        replyText = 'ساخت توکن اتصال در حال حاضر ممکن نیست؛ لطفاً بعداً تلاش کنید.';
      }
    } else if (cmd === '/unlink') {
      try {
        const res = await prisma.baleLink.deleteMany({ where: { chatId: String(chatId) } });
        replyText = res.count > 0 ? 'این چت از حساب شما جدا شد. ✅' : 'این چت به هیچ حسابی متصل نیست.';
      } catch {
        replyText = 'جداسازی چت ناموفق بود؛ لطفاً بعداً تلاش کنید.';
      }
    } else if (cmd === '/id') {
      replyText = `شناسه‌ی این چت: ${chatId}`;
    } else if (text.startsWith('/')) {
      replyText = 'دستور ناشناخته است. برای دیدن دستورها /help را بزنید.';
    } else {
      replyText = `برای جست‌وجو در وب‌سایت از این لینک استفاده کنید: https://kanzhe.ir/search?q=${encodeURIComponent(text.slice(0, 60))}\n\n📱 /app · 🛠 /support · 📖 /help`;
    }
    if (replyText) {
      if (cmd === '/start') {
        const withMenu = await sendBaleMessage(chatId, replyText, { token, replyMarkup: mainMenuKeyboard });
        if (!withMenu) await sendBaleMessage(chatId, replyText, { token });
      } else {
        await sendBaleMessage(chatId, replyText, { token });
      }
    }
    return { ok: true };
  }

  app.post('/api/v1/bale/webhook', async (req, reply) => {
    if (!secretOk(req)) return reply.code(403).send({ error: 'forbidden' });
    return handleBaleUpdate(req, baleBotToken());
  });

  app.post('/api/v1/bale/admin-webhook', async (req, reply) => {
    if (!secretOk(req)) return reply.code(403).send({ error: 'forbidden' });
    return handleBaleUpdate(req, (process.env.BALE_ADMIN_BOT_TOKEN || '').trim());
  });
}

/**
 * Channel auto-posting: every CHANNEL_POST_INTERVAL_MIN minutes (default 60) one
 * post goes to the Telegram channel (TELEGRAM_CHANNEL_ID, e.g. @RadioKanzhe) and
 * the Bale channel (BALE_CHANNEL_ID, e.g. @radiokanzhe), rotating four formats
 * by an ever-increasing counter stored in Config (`channelPost.state`):
 *   0 → single track (newest-first rotation over the 300 newest public tracks)
 *   1 → «تازه‌های این هفته»: up to 3 fresh tracks
 *   2 → «خواننده‌ی این هفته»: an artist from the top-20 by track count + 3 songs
 *   3 → «یک آهنگ تصادفی»
 * The state makes restarts/replicas safe (never double-post in one interval).
 * With no channel id configured it is a no-op. Called by the scheduler tick.
 */
import { prisma } from './db';
import { callTelegram, resolveBotToken, sendTelegramAudio, sendTelegramAudioUpload, sendTelegramMessage, sendTelegramPhoto, sendTelegramVoice } from './telegram';
import { buildVoicePreview } from './voice-preview';
import { baleBotToken, sendBaleAudio, sendBaleMessage, sendBalePhoto, sendBaleVoice } from './bale';

export const CHANNEL_POST_STATE_KEY = 'channelPost.state';
const WINDOW = 300;
const KINDS = 4;

interface ChannelPostState {
  lastAt?: string;
  counter?: number;
}

interface PostTrack { id: string; slug: string | null; title: string; artistName: string; coverUrl?: string | null; streamUrl?: string | null; duration?: number | null }

function intervalMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.CHANNEL_POST_INTERVAL_MIN ?? 60);
  return Number.isFinite(n) && n >= 5 ? Math.floor(n) : 60;
}
const originOf = (env: NodeJS.ProcessEnv = process.env) => (env.PUBLIC_ORIGIN || 'https://kanzhe.ir').replace(/\/+$/, '');
const esc = (s: string) => s.replace(/[<>&]/g, '');
/** Telegram/Bale hashtags: one token, spaces→underscore, punctuation stripped. */
const hashtag = (s: string) => '#' + s.trim().replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_]/gu, '').slice(0, 40);
const tagsFor = (artist?: string, extra?: string) =>
  ['#رادیو_کانژه', '#موسیقی', artist ? hashtag(artist) : '', extra ?? ''].filter(Boolean).join(' ');
const linkOf = (origin: string, t: PostTrack) => `${origin}/track/${encodeURIComponent(t.slug || t.id)}`;

function renderPost(kind: number, counter: number, origin: string, items: PostTrack[], artist?: string): { html: string; plain: string; button: { url: string; label: string }; cover: string | null; audioTrack: PostTrack | null } {
  if (kind === 1) {
    const lines = items.map((t, i) => `${i + 1}. ${t.title} — ${t.artistName}`);
    const tags = tagsFor(undefined, '#تازه‌های_کانژه');
    const html = `🆕 <b>تازه‌های این هفته‌ی رادیو کانژه</b>\n\n${items.map((t, i) => `${i + 1}. <b>${esc(t.title)}</b> — ${esc(t.artistName)}\n🔗 ${linkOf(origin, t)}`).join('\n\n')}\n\n${tags}`;
    return { html, plain: `🆕 تازه‌های این هفته‌ی رادیو کانژه\n\n${lines.join('\n')}\n\n${tags}\n${origin}`, button: { url: `${origin}/new`, label: '🆕 تازه‌ها در کانژه' }, cover: items[0]?.coverUrl ?? null, audioTrack: null };
  }
  if (kind === 2 && artist) {
    const tags = tagsFor(artist, '#خواننده_هفته');
    const html = `🎤 <b>خواننده‌ی این هفته: ${esc(artist)}</b>\n\n${items.map((t, i) => `${i + 1}. <b>${esc(t.title)}</b>\n🔗 ${linkOf(origin, t)}`).join('\n\n')}\n\n${tags}`;
    return { html, plain: `🎤 خواننده‌ی این هفته: ${artist}\n\n${items.map((t, i) => `${i + 1}. ${t.title}`).join('\n')}\n\n${tags}\n${origin}`, button: { url: linkOf(origin, items[0]!), label: '▶️ بشنو در کانژه' }, cover: items[0]?.coverUrl ?? null, audioTrack: null };
  }
  if (kind === 3) {
    const t = items[0]!;
    return {
      html: `🎲 <b>یک آهنگ تصادفی از کانژه</b>\n\n🎵 <b>${esc(t.title)}</b>\n🎤 ${esc(t.artistName)}\n\n🎧 شاید امشب همین را بخواهی بشنوی\n\n${tagsFor(t.artistName, '#پیشنهاد_کانژه')}`,
      plain: `🎲 یک آهنگ تصادفی از کانژه\n\n🎵 ${t.title}\n🎤 ${t.artistName}\n\n${tagsFor(t.artistName, '#پیشنهاد_کانژه')}\n▶️ ${linkOf(origin, t)}`,
      button: { url: linkOf(origin, t), label: '▶️ پخش در کانژه' },
      cover: t.coverUrl ?? null,
      audioTrack: t,
    };
  }
  const t = items[counter % items.length]!;
  return {
    html: `🎵 <b>${esc(t.title)}</b>\n🎤 ${esc(t.artistName)}\n\n🎧 رادیو کانژه را همین حالا گوش کن\n\n${tagsFor(t.artistName)}`,
    plain: `🎵 ${t.title}\n🎤 ${t.artistName}\n\n${tagsFor(t.artistName)}\n▶️ پخش در کانژه:\n${linkOf(origin, t)}`,
    button: { url: linkOf(origin, t), label: '▶️ پخش در کانژه' },
    cover: t.coverUrl ?? null,
    audioTrack: t,
  };
}

export async function postNextChannelTrack(now = new Date(), opts: { force?: boolean } = {}): Promise<{ posted: boolean; track?: string; kind?: number; skipped?: string }> {
  const tgChannel = (process.env.TELEGRAM_CHANNEL_ID || '').trim();
  const baleChannel = (process.env.BALE_CHANNEL_ID || '').trim();
  if (!tgChannel && !baleChannel) return { posted: false, skipped: 'no-channel-configured' };

  const raw = await prisma.config.findUnique({ where: { key: CHANNEL_POST_STATE_KEY } }).catch(() => null);
  let state: ChannelPostState = {};
  try { state = raw?.value ? (JSON.parse(raw.value) as ChannelPostState) : {}; } catch { state = {}; }
  const last = state.lastAt ? Date.parse(state.lastAt) : 0;
  if (!opts.force && last && now.getTime() - last < intervalMinutes() * 60_000) return { posted: false, skipped: 'not-due' };

  const counter = Number.isFinite(state.counter) ? state.counter! : 0;
  const kind = counter % KINDS;
  const origin = originOf();
  const sel = { id: true, slug: true, title: true, artistName: true, coverUrl: true, streamUrl: true, duration: true } as const;

  let items: PostTrack[] = [];
  let artist: string | undefined;
  if (kind === 1) {
    const weekAgo = new Date(now.getTime() - 7 * 86400_000);
    items = await prisma.track.findMany({ where: { hiddenFromPublic: false, createdAt: { gte: weekAgo } }, orderBy: { createdAt: 'desc' }, take: 3, select: sel }).catch(() => []);
    if (items.length === 0) items = await prisma.track.findMany({ where: { hiddenFromPublic: false }, orderBy: { createdAt: 'desc' }, take: 3, select: sel }).catch(() => []);
  } else if (kind === 2) {
    // "Artist of the week" is about what is fresh: the all-time top artists are
    // the old Aparat/RadioJavan warehouses, so only artists with tracks added in
    // the last 90 days are considered.
    const fresh = new Date(now.getTime() - 90 * 86400_000);
    const top = await prisma.track.groupBy({
      by: ['artistName'],
      where: { hiddenFromPublic: false, artistName: { not: '' }, createdAt: { gte: fresh } },
      _count: { _all: true },
      orderBy: { _count: { artistName: 'desc' } },
      take: 25,
    }).catch(() => [] as Array<{ artistName: string }>);
    if (top.length > 0) {
      artist = top[Math.floor(counter / KINDS) % top.length]!.artistName;
      items = await prisma.track.findMany({ where: { hiddenFromPublic: false, artistName: artist }, orderBy: { createdAt: 'desc' }, take: 3, select: sel }).catch(() => []);
    }
  } else if (kind === 3) {
    // Random pick from the newest 2,000 tracks (last 90 days) instead of the
    // whole table: 93% of rows are the old Aparat/RadioJavan back catalogue.
    const freshFrom = new Date(now.getTime() - 90 * 86400_000);
    items = await prisma.$queryRaw<PostTrack[]>`
      SELECT id, slug, title, "artistName", "coverUrl", "streamUrl", duration FROM (
        SELECT id, slug, title, "artistName", "coverUrl", "streamUrl", duration
        FROM "Track"
        WHERE "hiddenFromPublic" = false AND "createdAt" >= ${freshFrom}
        ORDER BY "createdAt" DESC
        LIMIT 2000
      ) recent
      ORDER BY random()
      LIMIT 1
    `.catch(() => []);
  }
  if (kind !== 2 && kind !== 3 && items.length === 0) {
    const rows = await prisma.track.findMany({ where: { hiddenFromPublic: false }, orderBy: { createdAt: 'desc' }, take: WINDOW, select: sel }).catch(() => []);
    if (rows.length === 0) return { posted: false, skipped: 'no-tracks' };
    const i = Math.floor(counter / KINDS) % rows.length;
    items = [rows[i]!];
  }
  if (items.length === 0) return { posted: false, skipped: 'no-tracks' };

  const post = renderPost(kind, counter, origin, items, artist);
  // Source line on every post: forwards stay attributable to the channel/site.
  post.html = `${post.html}\n\n📢 کانال: <a href="https://t.me/RadioKanzhe">@RadioKanzhe</a> · 🌐 <a href="${origin}">kanzhe.ir</a>`;
  post.plain = `${post.plain}\n📢 کانال بله: @radiokanzhe · 🌐 kanzhe.ir`;
  const tgMarkup = { inline_keyboard: [[{ text: post.button.label, url: post.button.url }], [{ text: '🔎 وب‌سایت کانژه', url: origin }]] };
  let postedAny = false;

  const at = post.audioTrack;
  const hasAudio = Boolean(at && at.streamUrl && /^https?:\/\//.test(at.streamUrl));
  const hasCover = Boolean(post.cover && /^https?:\/\//.test(post.cover));

  if (tgChannel) {
    const token = await resolveBotToken();
    if (token) {
      let ok = false;
      // Order: cover photo with the description+hashtags+buttons first, then the
      // playable audio file right under it; text is the fallback.
      if (hasCover) {
        ok = await sendTelegramPhoto(tgChannel, post.cover!, { token, caption: post.html, replyMarkup: tgMarkup }).catch(() => false);
      }
      let voice: Buffer | null = null;
      if (hasAudio) {
        let sentAudio = false;
        // Upload the bytes with a human file name («artist - title.mp3») so the
        // channel and every forward show the song, not the CDN object key.
        const fileName = `${at!.artistName} - ${at!.title}.mp3`.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
        try {
          const res = await fetch(at!.streamUrl!, { signal: AbortSignal.timeout(45000) });
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length > 0 && buf.length <= 20 * 1024 * 1024) {
              sentAudio = await sendTelegramAudioUpload(tgChannel, buf, fileName || 'kanzhe.mp3', {
                token,
                title: at!.title,
                performer: at!.artistName,
                duration: at!.duration ?? undefined,
                thumbnail: at!.coverUrl ?? undefined,
                ...(hasCover ? {} : { caption: post.html }),
                ...(hasCover ? {} : { replyMarkup: tgMarkup }),
              }).catch(() => false);
            }
          }
        } catch { sentAudio = false; }
        if (!sentAudio) {
          sentAudio = await sendTelegramAudio(tgChannel, at!.streamUrl!, {
            token,
            title: at!.title,
            performer: at!.artistName,
            ...(hasCover ? {} : { caption: post.html }),
            duration: at!.duration ?? undefined,
            thumbnail: at!.coverUrl ?? undefined,
            ...(hasCover ? {} : { replyMarkup: tgMarkup }),
          }).catch(() => false);
        }
        if (sentAudio) ok = true;
        // Short voice demo right after the full track (generated once, cached).
        voice = await buildVoicePreview(at!.id, at!.streamUrl!, at!.duration).catch(() => null);
        if (voice) await sendTelegramVoice(tgChannel, voice, { token, duration: 24 }).catch(() => false);
      }
      if (!ok) {
        ok = await sendTelegramMessage(tgChannel, post.html, { token, replyMarkup: tgMarkup }).catch(() => false);
      }
      if (ok) postedAny = true;
    }
  }
  if (baleChannel && baleBotToken()) {
    let ok = false;
    if (hasCover) {
      ok = await sendBalePhoto(baleChannel, post.cover!, post.plain).catch(() => false);
    }
    if (hasAudio) {
      const baleAudioCaption = hasCover ? `🎵 ${at!.title} — ${at!.artistName}\n📢 @radiokanzhe · 🌐 kanzhe.ir` : post.plain;
      const sentAudio = await sendBaleAudio(baleChannel, at!.streamUrl!, baleAudioCaption, { title: at!.title, performer: at!.artistName }).catch(() => false);
      if (sentAudio) ok = true;
      const voice = await buildVoicePreview(at!.id, at!.streamUrl!, at!.duration).catch(() => null);
      if (voice) await sendBaleVoice(baleChannel, voice, { duration: 24 }).catch(() => false);
    }
    if (!ok) ok = await sendBaleMessage(baleChannel, post.plain).catch(() => false);
    if (ok) postedAny = true;
  }

  // Collection posts («تازه‌های هفته», «خواننده‌ی هفته») also carry a short voice
  // demo of the first track so every post has a playable preview.
  if (!at && items[0]?.streamUrl && /^https?:\/\//.test(items[0].streamUrl)) {
    const first = items[0];
    const voice = await buildVoicePreview(first.id, first.streamUrl!, first.duration).catch(() => null);
    if (voice) {
      if (tgChannel) {
        const token = await resolveBotToken();
        if (token) await sendTelegramVoice(tgChannel, voice, { token, duration: 24 }).catch(() => false);
      }
      if (baleChannel && baleBotToken()) await sendBaleVoice(baleChannel, voice, { duration: 24 }).catch(() => false);
    }
  }

  if (postedAny) {
    const next: ChannelPostState = { lastAt: now.toISOString(), counter: counter + 1 };
    await prisma.config.upsert({
      where: { key: CHANNEL_POST_STATE_KEY },
      create: { key: CHANNEL_POST_STATE_KEY, value: JSON.stringify(next) },
      update: { value: JSON.stringify(next) },
    }).catch(() => undefined);
  }
  return { posted: postedAny, track: items[0]!.id, kind };
}

/**
 * /channelpin — post the «آرشیو هات» index to both channels and pin it on
 * Telegram, so visitors can reach the site, the web archive and inline search
 * from the top of the channel.
 */
export async function postPinnedChannelIndex(): Promise<{ tg: boolean; bale: boolean }> {
  const tgChannel = (process.env.TELEGRAM_CHANNEL_ID || '').trim();
  const baleChannel = (process.env.BALE_CHANNEL_ID || '').trim();
  const origin = originOf();
  const botUser = (process.env.TELEGRAM_BOT_USERNAME || 'kanzhebot').replace(/^@/, '');
  const html = [
    '📌 <b>آرشیو هات رادیو کانژه</b>',
    '',
    '🎧 در این کانال آهنگ‌ها با کاور و فایل قابل‌پخش در تلگرام منتشر می‌شوند.',
    `🔎 وب‌سایت و پخش آنلاین: ${origin}`,
    `📚 آرشیو وب: ${origin}/archive`,
    `🤖 جست‌وجو در تلگرام: در هر چت بنویسید <code>@${botUser} نام آهنگ</code> تا آهنگ را همان‌جا پخش کنید.`,
    `📱 <a href="https://t.me/${botUser}?start=app">اپلیکیشن اندروید را در ربات بگیرید</a>`,
    `🛠 <a href="https://t.me/${botUser}?start=support">پشتیبانی — پیام به پشتیبانی در ربات</a>`,
  ].join('\n');
  const plain = [
    '📌 آرشیو هات رادیو کانژه',
    '',
    '🎧 آهنگ‌ها با کاور و فایل قابل‌پخش در بله منتشر می‌شوند.',
    `🔎 وب‌سایت و پخش آنلاین: ${origin}`,
    `📚 آرشیو وب: ${origin}/archive`,
    `🤖 جست‌وجو در ربات: @${botUser}`,
    `📱 اپلیکیشن اندروید در ربات: https://ble.ir/${botUser}?start=app`,
    `🛠 پشتیبانی در ربات: https://ble.ir/${botUser}?start=support`,
  ].join('\n');
  let tg = false;
  let bale = false;
  if (tgChannel) {
    const token = await resolveBotToken();
    if (token) {
      // Remember the currently pinned message so the replaced index is deleted
      // (no duplicate archive post left behind).
      let oldPinnedId: number | undefined;
      const before = await callTelegram('getChat', { chat_id: tgChannel }, token);
      const pm = (before.result as { pinned_message?: { message_id?: number } } | undefined)?.pinned_message;
      if (pm?.message_id) oldPinnedId = pm.message_id;
      const res = await callTelegram('sendMessage', {
        chat_id: tgChannel,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: [[{ text: '▶️ وب‌سایت کانژه', url: origin }, { text: '📚 آرشیو', url: `${origin}/archive` }], [{ text: '📱 دریافت اپلیکیشن', url: `https://t.me/${botUser}?start=app` }, { text: '🛠 پشتیبانی در ربات', url: `https://t.me/${botUser}?start=support` }], [{ text: `🤖 جست‌وجو: @${botUser}`, url: `https://t.me/${botUser}` }]] },
      }, token);
      tg = res.ok;
      const msgId = (res.result as { message_id?: number } | undefined)?.message_id;
      if (tg && msgId) {
        await callTelegram('pinChatMessage', { chat_id: tgChannel, message_id: msgId, disable_notification: true }, token).catch(() => ({ ok: false }));
        if (oldPinnedId && oldPinnedId !== msgId) {
          await callTelegram('deleteMessage', { chat_id: tgChannel, message_id: oldPinnedId }, token).catch(() => ({ ok: false }));
        }
      }
    }
  }
  if (baleChannel && baleBotToken()) {
    bale = await sendBaleMessage(baleChannel, plain).catch(() => false);
  }
  return { tg, bale };
}

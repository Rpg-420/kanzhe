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
import { resolveBotToken, sendTelegramMessage } from './telegram';
import { baleBotToken, sendBaleMessage } from './bale';

export const CHANNEL_POST_STATE_KEY = 'channelPost.state';
const WINDOW = 300;
const KINDS = 4;

interface ChannelPostState {
  lastAt?: string;
  counter?: number;
}

interface PostTrack { id: string; slug: string | null; title: string; artistName: string }

function intervalMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.CHANNEL_POST_INTERVAL_MIN ?? 60);
  return Number.isFinite(n) && n >= 5 ? Math.floor(n) : 60;
}
const originOf = (env: NodeJS.ProcessEnv = process.env) => (env.PUBLIC_ORIGIN || 'https://kanzhe.ir').replace(/\/+$/, '');
const esc = (s: string) => s.replace(/[<>&]/g, '');
const linkOf = (origin: string, t: PostTrack) => `${origin}/track/${encodeURIComponent(t.slug || t.id)}`;

function renderPost(kind: number, counter: number, origin: string, items: PostTrack[], artist?: string): { html: string; plain: string; button: { url: string; label: string } } {
  if (kind === 1) {
    const lines = items.map((t, i) => `${i + 1}. ${t.title} — ${t.artistName}`);
    const html = `🆕 <b>تازه‌های این هفته‌ی رادیو کانژه</b>\n\n${items.map((t, i) => `${i + 1}. <b>${esc(t.title)}</b> — ${esc(t.artistName)}\n🔗 ${linkOf(origin, t)}`).join('\n\n')}`;
    return { html, plain: `🆕 تازه‌های این هفته‌ی رادیو کانژه\n\n${lines.join('\n')}\n\n${origin}`, button: { url: `${origin}/new`, label: '🆕 تازه‌ها در کانژه' } };
  }
  if (kind === 2 && artist) {
    const html = `🎤 <b>خواننده‌ی این هفته: ${esc(artist)}</b>\n\n${items.map((t, i) => `${i + 1}. <b>${esc(t.title)}</b>\n🔗 ${linkOf(origin, t)}`).join('\n\n')}`;
    return { html, plain: `🎤 خواننده‌ی این هفته: ${artist}\n\n${items.map((t, i) => `${i + 1}. ${t.title}`).join('\n')}\n\n${origin}`, button: { url: linkOf(origin, items[0]!), label: '▶️ بشنو در کانژه' } };
  }
  if (kind === 3) {
    const t = items[0]!;
    return {
      html: `🎲 <b>یک آهنگ تصادفی از کانژه</b>\n\n🎵 <b>${esc(t.title)}</b>\n🎤 ${esc(t.artistName)}\n\n🎧 شاید امشب همین را بخواهی بشنوی`,
      plain: `🎲 یک آهنگ تصادفی از کانژه\n\n🎵 ${t.title}\n🎤 ${t.artistName}\n\n▶️ ${linkOf(origin, t)}`,
      button: { url: linkOf(origin, t), label: '▶️ پخش در کانژه' },
    };
  }
  const t = items[counter % items.length]!;
  return {
    html: `🎵 <b>${esc(t.title)}</b>\n🎤 ${esc(t.artistName)}\n\n🎧 رادیو کانژه را همین حالا گوش کن`,
    plain: `🎵 ${t.title}\n🎤 ${t.artistName}\n\n▶️ پخش در کانژه:\n${linkOf(origin, t)}`,
    button: { url: linkOf(origin, t), label: '▶️ پخش در کانژه' },
  };
}

export async function postNextChannelTrack(now = new Date()): Promise<{ posted: boolean; track?: string; kind?: number; skipped?: string }> {
  const tgChannel = (process.env.TELEGRAM_CHANNEL_ID || '').trim();
  const baleChannel = (process.env.BALE_CHANNEL_ID || '').trim();
  if (!tgChannel && !baleChannel) return { posted: false, skipped: 'no-channel-configured' };

  const raw = await prisma.config.findUnique({ where: { key: CHANNEL_POST_STATE_KEY } }).catch(() => null);
  let state: ChannelPostState = {};
  try { state = raw?.value ? (JSON.parse(raw.value) as ChannelPostState) : {}; } catch { state = {}; }
  const last = state.lastAt ? Date.parse(state.lastAt) : 0;
  if (last && now.getTime() - last < intervalMinutes() * 60_000) return { posted: false, skipped: 'not-due' };

  const counter = Number.isFinite(state.counter) ? state.counter! : 0;
  const kind = counter % KINDS;
  const origin = originOf();
  const sel = { id: true, slug: true, title: true, artistName: true } as const;

  let items: PostTrack[] = [];
  let artist: string | undefined;
  if (kind === 1) {
    const weekAgo = new Date(now.getTime() - 7 * 86400_000);
    items = await prisma.track.findMany({ where: { hiddenFromPublic: false, createdAt: { gte: weekAgo } }, orderBy: { createdAt: 'desc' }, take: 3, select: sel }).catch(() => []);
    if (items.length === 0) items = await prisma.track.findMany({ where: { hiddenFromPublic: false }, orderBy: { createdAt: 'desc' }, take: 3, select: sel }).catch(() => []);
  } else if (kind === 2) {
    const top = await prisma.track.groupBy({
      by: ['artistName'],
      where: { hiddenFromPublic: false, artistName: { not: '' } },
      _count: { _all: true },
      orderBy: { _count: { artistName: 'desc' } },
      take: 20,
    }).catch(() => [] as Array<{ artistName: string }>);
    if (top.length > 0) {
      artist = top[Math.floor(counter / KINDS) % top.length]!.artistName;
      items = await prisma.track.findMany({ where: { hiddenFromPublic: false, artistName: artist }, orderBy: { createdAt: 'desc' }, take: 3, select: sel }).catch(() => []);
    }
  } else if (kind === 3) {
    items = await prisma.$queryRaw<PostTrack[]>`
      SELECT id, slug, title, "artistName" FROM "Track" WHERE "hiddenFromPublic" = false ORDER BY random() LIMIT 1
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
  let postedAny = false;

  if (tgChannel) {
    const token = await resolveBotToken();
    if (token) {
      const ok = await sendTelegramMessage(tgChannel, post.html, {
        token,
        replyMarkup: { inline_keyboard: [[{ text: post.button.label, url: post.button.url }], [{ text: '🔎 وب‌سایت کانژه', url: origin }]] },
      }).catch(() => false);
      if (ok) postedAny = true;
    }
  }
  if (baleChannel && baleBotToken()) {
    const ok = await sendBaleMessage(baleChannel, post.plain).catch(() => false);
    if (ok) postedAny = true;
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

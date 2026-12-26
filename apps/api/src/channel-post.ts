/**
 * Channel auto-posting: every CHANNEL_POST_INTERVAL_MIN minutes (default 60) one
 * track is posted to the Telegram channel (TELEGRAM_CHANNEL_ID) and the Bale
 * channel (BALE_CHANNEL_ID) — newest-first rotation over the public catalogue,
 * with a «پخش در کانژه» button on Telegram. State is kept in Config
 * (`channelPost.state`) so restarts or a second replica never double-post and
 * the rotation continues where it stopped. The scheduler calls this on its tick;
 * with no channel id configured it is a no-op.
 */
import { prisma } from './db';
import { resolveBotToken, sendTelegramMessage } from './telegram';
import { baleBotToken, sendBaleMessage } from './bale';

export const CHANNEL_POST_STATE_KEY = 'channelPost.state';
/** How far back (newest public tracks) the rotation walks before repeating. */
const WINDOW = 300;

interface ChannelPostState {
  lastAt?: string;
  counter?: number;
}

function intervalMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.CHANNEL_POST_INTERVAL_MIN ?? 60);
  return Number.isFinite(n) && n >= 5 ? Math.floor(n) : 60;
}

function originOf(env: NodeJS.ProcessEnv = process.env): string {
  return (env.PUBLIC_ORIGIN || 'https://kanzhe.ir').replace(/\/+$/, '');
}

export async function postNextChannelTrack(now = new Date()): Promise<{ posted: boolean; track?: string; skipped?: string }> {
  const tgChannel = (process.env.TELEGRAM_CHANNEL_ID || '').trim();
  const baleChannel = (process.env.BALE_CHANNEL_ID || '').trim();
  if (!tgChannel && !baleChannel) return { posted: false, skipped: 'no-channel-configured' };

  const raw = await prisma.config.findUnique({ where: { key: CHANNEL_POST_STATE_KEY } }).catch(() => null);
  let state: ChannelPostState = {};
  try { state = raw?.value ? (JSON.parse(raw.value) as ChannelPostState) : {}; } catch { state = {}; }
  const last = state.lastAt ? Date.parse(state.lastAt) : 0;
  if (last && now.getTime() - last < intervalMinutes() * 60_000) return { posted: false, skipped: 'not-due' };

  const rows = await prisma.track.findMany({
    where: { hiddenFromPublic: false },
    orderBy: { createdAt: 'desc' },
    take: WINDOW,
    select: { id: true, slug: true, title: true, artistName: true, coverUrl: true },
  });
  if (rows.length === 0) return { posted: false, skipped: 'no-tracks' };
  const counter = Number.isFinite(state.counter) ? state.counter! : 0;
  const track = rows[counter % rows.length]!;
  const origin = originOf();
  const link = `${origin}/track/${encodeURIComponent(track.slug || track.id)}`;
  const esc = (s: string) => s.replace(/[<>&]/g, '');

  let postedAny = false;
  if (tgChannel) {
    const token = await resolveBotToken();
    if (token) {
      const ok = await sendTelegramMessage(
        tgChannel,
        `🎵 <b>${esc(track.title)}</b>\n🎤 ${esc(track.artistName)}\n\n🎧 رادیو کانژه را همین حالا گوش کن`,
        {
          token,
          disablePreview: false,
          replyMarkup: { inline_keyboard: [[{ text: '▶️ پخش در کانژه', url: link }], [{ text: '🔎 وب‌سایت کانژه', url: origin }]] },
        },
      ).catch(() => false);
      if (ok) postedAny = true;
    }
  }
  if (baleChannel && baleBotToken()) {
    const ok = await sendBaleMessage(baleChannel, `🎵 ${track.title}\n🎤 ${track.artistName}\n\n▶️ پخش در کانژه:\n${link}`).catch(() => false);
    if (ok) postedAny = true;
  }

  if (postedAny) {
    const next: ChannelPostState = { lastAt: now.toISOString(), counter: (counter + 1) % rows.length };
    await prisma.config.upsert({
      where: { key: CHANNEL_POST_STATE_KEY },
      create: { key: CHANNEL_POST_STATE_KEY, value: JSON.stringify(next) },
      update: { value: JSON.stringify(next) },
    }).catch(() => undefined);
  }
  return { posted: postedAny, track: track.id };
}

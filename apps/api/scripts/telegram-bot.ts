/**
 * Jamio Music Telegram bot (Phase 3) — long-polling; needs a bot token.
 *
 *   TELEGRAM_BOT_TOKEN=1234:abc npx tsx scripts/telegram-bot.ts
 *
 * Commands: /start · /search <query> (top 5 from the archive) · /now (rails).
 * Honest contract: it reads the live catalogue; it cannot play audio inline
 * (Telegram voice-note size limits), it links to the web player track page.
 */
import { PrismaClient } from '@prisma/client';

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEB_BASE = process.env.WEB_BASE ?? 'http://localhost:3100';
if (!TOKEN) { console.error('TELEGRAM_BOT_TOKEN تنظیم نشده — در env ست کن و دوباره اجرا کن.'); process.exit(1); }
const prisma = new PrismaClient();
const API = `https://api.telegram.org/bot${TOKEN}`;

let offset = 0;

async function tg(method: string, body: unknown) {
  const res = await fetch(`${API}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return res.json();
}

async function getUpdates(): Promise<Array<{ update_id: number; message?: { chat: { id: number }; text?: string } }>> {
  const data = (await tg('getUpdates', { offset, timeout: 25 })) as { ok: boolean; result?: any[] };
  return data.result ?? [];
}

async function main() {
  console.log('[jm-bot] long-polling…');
  for (;;) {
    try {
      for (const u of await getUpdates()) {
        offset = u.update_id + 1;
        const text = u.message?.text ?? '';
        const chatId = u.message?.chat.id;
        if (!chatId) continue;
        console.log('[jm-bot] update from', chatId, ':', text.slice(0, 40));
        if (text.startsWith('/start')) {
          await tg('sendMessage', { chat_id: chatId, text: 'سلام! به جامیو موزیک خوش اومدی 🎵\n/search <اسم آهنگ یا خواننده> — جستوجو در آرشیو\n/now — ترکهای پرمخاطب' });
        } else if (text.startsWith('/search ')) {
          const q = text.slice(8).trim();
          const tracks = await prisma.track.findMany({
            where: { OR: [{ title: { contains: q, mode: 'insensitive' } }, { artistName: { contains: q, mode: 'insensitive' } }] },
            take: 5,
          });
          await tg('sendMessage', {
            chat_id: chatId,
            text: tracks.length
              ? tracks.map((t) => `🎵 ${t.artistName} — ${t.title}\n${WEB_BASE}`).join('\n\n')
              : 'چیزی پیدا نشد.',
          });
        } else if (text.startsWith('/now')) {
          const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
          const ev = await prisma.playEvent.groupBy({ by: ['trackId'], where: { playedAt: { gte: since } }, _count: true, orderBy: { _count: { trackId: 'desc' } }, take: 5 });
          const ids = ev.map((e) => e.trackId);
          const tracks = ids.length ? await prisma.track.findMany({ where: { id: { in: ids } } }) : [];
          await tg('sendMessage', { chat_id: chatId, text: tracks.length ? `🔥 پرمخاطبهای هفته:\n${tracks.map((t) => `🎵 ${t.artistName} — ${t.title}`).join('\n')}` : 'این هفته آماری ثبت نشده.' });
        }
      }
    } catch (err: any) {
      console.warn('[jm-bot] poll error:', err?.message ?? err);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

main().finally(() => prisma.$disconnect());

/**
 * Monthly recap for the Telegram bot / admin operator. The builder is pure and
 * lives in telegram-recap.ts; this route only feeds it real PlayEvents and
 * returns a ready-to-send Persian message.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import {
  buildMonthlyRecap,
  formatRecapMessage,
  monthWindow,
  yearMonthKey,
  type RecapEvent,
} from './telegram-recap';

function parseMonthWindow(value: unknown): { start: Date; end: Date; key: string } | null {
  const text = typeof value === 'string' ? value.trim() : '';
  const win = monthWindow(text);
  return win ? { start: win.start, end: win.end, key: win.month } : null;
}

export async function registerRecapRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/telegram/recap', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const now = new Date();
    const fallback = yearMonthKey(now);
    const window = parseMonthWindow((req.query as { month?: unknown } | undefined)?.month ?? fallback);
    if (!window) return reply.code(400).send({ error: 'month must be YYYY-MM' });
    const rows = await prisma.playEvent.findMany({
      where: { playedAt: { gte: window.start, lt: window.end } },
      select: { trackId: true, playedAt: true, track: { select: { title: true, artistName: true, duration: true } } },
      take: 20_000,
      orderBy: { playedAt: 'desc' },
    });
    const events: RecapEvent[] = rows.map((row) => ({
      trackId: row.trackId,
      playedAt: row.playedAt,
      title: row.track.title,
      artistName: row.track.artistName,
      durationSeconds: row.track.duration,
    }));
    const recap = buildMonthlyRecap(events, { monthKey: window.key });
    // A month with zero plays is a normal state, not a server fault: the builder
    // answers null when there is nothing to summarise. Answering 500 made the
    // caller show an error card for a quiet month.
    if (!recap) return { recap: null, message: null, empty: true };
    return { recap, message: formatRecapMessage(recap) };
  });
}

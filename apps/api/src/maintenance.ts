/**
 * Scheduled maintenance that is not tied to a request: data retention and the
 * weekly zero-hit search digest. Both are no-ops on a fresh install.
 */
import crypto from 'node:crypto';
import { prisma } from './db';
import { currentRetentionWindows, retentionCutoff, type RetentionTargetKey } from './retention';
import { metric } from './observability';
import { normalizeFa } from './lib/search-core';
import { adminBotToken, telegramApiBase } from './telegram';
import { sendBaleMessage } from './bale';

const DIGEST_FLAG = 'searchDigestEnabled';
const DIGEST_KEY = 'search.digest.latest';
const DIGEST_CLAIM_KEY = 'search.digest.claim';
/** A `sending:` digest claim older than this is reclaimed after a crash. */
const DIGEST_STALE_CLAIM_MS = 15 * 60 * 1000;

/**
 * Cross-replica digest claim: a unique Config insert; stale `sending:` rows are
 * reclaimed with a conditional update so only one replica wins the send.
 */
async function claimDigest(now: Date): Promise<string | null> {
  const claim = `sending:${crypto.randomUUID()}`;
  try {
    await prisma.config.create({ data: { key: DIGEST_CLAIM_KEY, value: claim } });
    return claim;
  } catch (err) {
    if ((err as { code?: string }).code !== 'P2002') throw err;
    const existing = await prisma.config.findUnique({
      where: { key: DIGEST_CLAIM_KEY },
      select: { value: true, updatedAt: true },
    });
    if (!existing || !existing.value.startsWith('sending:')) return null;
    const staleBefore = new Date(now.getTime() - DIGEST_STALE_CLAIM_MS);
    if (!existing.updatedAt || existing.updatedAt.getTime() >= staleBefore.getTime()) return null;
    const res = await prisma.config.updateMany({
      where: { key: DIGEST_CLAIM_KEY, value: existing.value, updatedAt: { lt: staleBefore } },
      data: { value: claim },
    });
    return res.count > 0 ? claim : null;
  }
}

/**
 * Fold zero-hit queries with THE search canonical form before counting. A
 * second local `trim().toLocaleLowerCase('fa')` split the same query across
 * ZWNJ / Arabic-yeh / digit variants and made the digest under-report.
 */
export function rankDigestQueries(rows: readonly { query: string }[]): Array<{ query: string; count: number }> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = normalizeFa(row.query);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([query, count]) => ({ query, count }));
}

export function buildDigestText(rows: readonly { query: string; count: number }[]): string {
  if (rows.length === 0) return 'جستجوهای بی نتیجهای در هفتهٔ گذشته ثبت نشد.';
  const lines = rows.slice(0, 10).map((row, i) => `${i + 1}. ${row.query} (${row.count}×)`);
  return `خلاصهٔ جستجوهای بی نتیجهٔ هفت اخیر:\n${lines.join('\n')}`;
}

export async function runRetentionSweep(now = new Date()): Promise<Record<string, number>> {
  const windows = await currentRetentionWindows();
  const removed: Record<string, number> = {};
  for (const key of ['playEvent', 'searchQuery'] as RetentionTargetKey[]) {
    const cutoff = retentionCutoff(windows[key], now);
    if (!cutoff) continue;
    removed[key] = key === 'playEvent'
      ? (await prisma.playEvent.deleteMany({ where: { playedAt: { lt: cutoff } } })).count
      : (await prisma.searchQuery.deleteMany({ where: { createdAt: { lt: cutoff } } })).count;
    metric('maintenance.retention').inc({ table: key });
  }
  return removed;
}

export async function runSearchDigest(now = new Date()): Promise<{ sent: number; text: string; skipped: boolean }> {
  const flag = await prisma.config.findUnique({ where: { key: DIGEST_FLAG }, select: { value: true } });
  if (flag?.value === 'false') return { sent: 0, text: '', skipped: true };
  const last = await prisma.config.findUnique({ where: { key: 'search.digest.sentAt' }, select: { value: true } });
  if (last) {
    const at = Date.parse(last.value);
    if (Number.isFinite(at) && now.getTime() - at < 7 * 24 * 60 * 60 * 1000) {
      return { sent: 0, text: '', skipped: true };
    }
  }
  // Claim BEFORE computing/sending so two replicas cannot both deliver the digest.
  const claim = await claimDigest(now);
  if (!claim) return { sent: 0, text: '', skipped: true };
  try {
    const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const rows = await prisma.searchQuery.findMany({
      where: { createdAt: { gte: since }, resultCount: 0 },
      select: { query: true },
      take: 5000,
    });
    const top = rankDigestQueries(rows);
    const text = buildDigestText(top);
    metric('maintenance.search-digest').inc({ queries: String(top.length) });
    await prisma.config.upsert({ where: { key: DIGEST_KEY }, update: { value: text }, create: { key: DIGEST_KEY, value: text } });

    const token = adminBotToken();
    if (!token) {
      await prisma.config.upsert({
        where: { key: 'search.digest.sentAt' },
        update: { value: now.toISOString() },
        create: { key: 'search.digest.sentAt', value: now.toISOString() },
      });
      return { sent: 0, text, skipped: true };
    }
    const links = await prisma.telegramLink.findMany({
      where: { user: { role: 'superadmin' } },
      select: { chatId: true },
      take: 20,
    });
    let sent = 0;
    for (const link of links) {
      try {
        const res = await fetch(`${telegramApiBase()}/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: link.chatId, text }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) sent += 1;
      } catch { /* one dead chat must not stop the sweep */ }
    }
    // Bale ops chats (admin bot): BALE_ALERT_CHAT_ID + superadmin Bale links.
    const baleAdmin = (process.env.BALE_ADMIN_BOT_TOKEN || '').trim();
    if (baleAdmin) {
      const baleLinks = await prisma.baleLink
        .findMany({ where: { user: { role: 'superadmin' } }, select: { chatId: true }, take: 20 })
        .catch(() => []);
      const envBale = (process.env.BALE_ALERT_CHAT_ID ?? '').split(',').map((c) => c.trim()).filter(Boolean);
      const baleChats = [...new Set([...envBale, ...baleLinks.map((l) => l.chatId)])];
      for (const chatId of baleChats) {
        try {
          if (await sendBaleMessage(chatId, text.replace(/<[^>]+>/g, ''), { token: baleAdmin })) sent += 1;
        } catch { /* one dead chat must not stop the sweep */ }
      }
    }
    if (sent > 0) {
      await prisma.config.upsert({
        where: { key: 'search.digest.sentAt' },
        update: { value: now.toISOString() },
        create: { key: 'search.digest.sentAt', value: now.toISOString() },
      });
    }
    return { sent, text, skipped: sent === 0 };
  } finally {
    await prisma.config.deleteMany({ where: { key: DIGEST_CLAIM_KEY, value: claim } }).catch(() => undefined);
  }
}

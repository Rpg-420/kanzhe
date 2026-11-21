/**
 * Scheduled maintenance that is not tied to a request: data retention and the
 * weekly zero-hit search digest. Both are no-ops on a fresh install.
 */
import { prisma } from './db';
import { currentRetentionWindows, retentionCutoff, type RetentionTargetKey } from './retention';
import { metric } from './observability';
import { normalizeFa } from './lib/search-core';

const DIGEST_FLAG = 'searchDigestEnabled';
const DIGEST_KEY = 'search.digest.latest';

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
  await prisma.config.upsert({
    where: { key: 'search.digest.sentAt' },
    update: { value: now.toISOString() },
    create: { key: 'search.digest.sentAt', value: now.toISOString() },
  });

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { sent: 0, text, skipped: true };
  const links = await prisma.telegramLink.findMany({
    where: { user: { role: 'superadmin' } },
    select: { chatId: true },
    take: 20,
  });
  let sent = 0;
  for (const link of links) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: link.chatId, text }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) sent += 1;
    } catch { /* one dead chat must not stop the sweep */ }
  }
  return { sent, text, skipped: sent === 0 };
}

import { prisma } from '../src/db';
import { probeStreamDetails } from '../src/lib';

/**
 * Verify unmeasured rows in bulk.
 *
 * `hasMeasuredStream` is a promise that somebody checked the stream, and the bulk
 * Audius import leaves it false on purpose. The patrol covers forty a day, which
 * is fine for chart rows but not for seven thousand direct files: listings that
 * gate on the flag (trending, radio, blends) would stay empty for months.
 *
 * Only absolute http(s) URLs are probed here — a `/discover/...` resolver row costs
 * 20-40 s and belongs to the patrol. Concurrency is bounded so the import host does
 * not see a burst.
 *
 *   npx tsx scripts/verify-streams.ts [concurrency=8] [max=100000]
 */
const CONCURRENCY = Math.min(Math.max(Number(process.argv[2]) || 8, 1), 16);
const MAX = Math.max(Number(process.argv[3]) || 100000, 1);

const rows = await prisma.track.findMany({
  where: { hasMeasuredStream: false, streamUrl: { startsWith: 'http' } },
  select: { id: true, streamUrl: true, duration: true },
  take: MAX,
  // Newest-first meant the same window every run: once those rows were measured
  // (or kept failing), the older ones were never reached. Least-recently-probed
  // (never probed first) gives every row a turn and backs off failed ones.
  orderBy: [{ lastProbedAt: { sort: 'asc', nulls: 'first' } }],
});

console.log(`probing ${rows.length} row(s) with concurrency ${CONCURRENCY}`);

let healthy = 0;
let dead = 0;
let filledDuration = 0;
let index = 0;
const started = Date.now();

async function worker(): Promise<void> {
  for (;;) {
    const row = rows[index++];
    if (!row) return;
    const details = await probeStreamDetails(row.streamUrl).catch(() => null);
    if (details?.ok) {
      healthy += 1;
      // The probe knows the byte size; these sources serve CBR audio, so size over
      // bitrate is the real length when the provider gave none.
      const estimated = !row.duration && details.totalBytes ? Math.round(details.totalBytes / (192 * 125)) : 0;
      await prisma.track
        .update({
          where: { id: row.id },
          data: { hasMeasuredStream: true, lastProbedAt: new Date(), ...(estimated > 0 ? { duration: estimated } : {}) },
        })
        .catch(() => {});
      if (estimated > 0) filledDuration += 1;
    } else {
      dead += 1;
      await prisma.track.update({ where: { id: row.id }, data: { lastProbedAt: new Date() } }).catch(() => {});
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

const seconds = Math.round((Date.now() - started) / 1000);
const remaining = await prisma.track.count({ where: { hasMeasuredStream: false } });
console.log(`healthy=${healthy} dead=${dead} durations_filled=${filledDuration} in ${seconds}s | still unmeasured: ${remaining}`);
process.exit(0);

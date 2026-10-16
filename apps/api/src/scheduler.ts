import { retryDueDeliveries } from './webhooks';
import { fulfilDownloadTasks } from './downloads';
import { runDueJobs } from './jobs';
import { purgeOldAudit, AUDIT_RETENTION_KEY } from './audit';
import { getConfigNumber } from './config';

/**
 * In-process maintenance scheduler. There is no external cron in this stack, so
 * a single unref'd interval drives the sweeps that must happen even when nobody
 * opens the admin panel:
 *
 *   - retry due webhook deliveries (dead-letter backoff)
 *   - auto-fulfil download tasks the archive can now satisfy
 *   - run due scheduled jobs (source runs, backups, auto-playlists)
 *   - prune audit rows past the configured retention window (at most hourly)
 *
 * Disable with `JAMIO_SCHEDULER=0`. Set `JAMIO_SCHEDULER_MS` to change the tick.
 */
const TICK_MS = Math.max(10_000, Number(process.env.JAMIO_SCHEDULER_MS ?? 60_000));
/** Audit pruning is heavy-ish, so it runs at most once an hour regardless of tick. */
const PURGE_EVERY_MS = 60 * 60 * 1000;
let lastPurgeAt = 0;

export function startScheduler(): () => void {
  if (process.env.JAMIO_SCHEDULER === '0') {
    console.log('[scheduler] disabled via JAMIO_SCHEDULER=0');
    return () => {};
  }
  let running = false;
  const tick = async () => {
    if (running) return; // don't overlap a slow sweep
    running = true;
    try {
      const retried = await retryDueDeliveries();
      if (retried > 0) console.log(`[scheduler] retried ${retried} webhook deliver${retried === 1 ? 'y' : 'ies'}`);
    } catch (err) {
      console.warn('[scheduler] webhook sweep failed:', (err as Error)?.message ?? err);
    }
    try {
      const fulfilled = await fulfilDownloadTasks();
      if (fulfilled > 0) console.log(`[scheduler] auto-fulfilled ${fulfilled} download task(s)`);
    } catch (err) {
      console.warn('[scheduler] fulfil sweep failed:', (err as Error)?.message ?? err);
    }
    try {
      const ran = await runDueJobs();
      if (ran > 0) console.log(`[scheduler] ran ${ran} scheduled job(s)`);
    } catch (err) {
      console.warn('[scheduler] job sweep failed:', (err as Error)?.message ?? err);
    }
    if (Date.now() - lastPurgeAt >= PURGE_EVERY_MS) {
      lastPurgeAt = Date.now();
      try {
        const days = await getConfigNumber(AUDIT_RETENTION_KEY, 0);
        const purged = await purgeOldAudit(days);
        if (purged > 0) console.log(`[scheduler] pruned ${purged} audit row(s) older than ${days}d`);
      } catch (err) {
        console.warn('[scheduler] audit prune failed:', (err as Error)?.message ?? err);
      }
    }
    running = false;
  };
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  console.log(`[scheduler] started (tick=${TICK_MS}ms)`);
  return () => clearInterval(timer);
}

import { retryDueDeliveries } from './webhooks';
import { fulfilDownloadTasks } from './downloads';
import { runDueJobs } from './jobs';
import { purgeOldAudit, AUDIT_RETENTION_KEY } from './audit';
import { getConfigNumber } from './config';
import { pruneExpiredSessions } from './auth';
import { why } from './lib';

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

/**
 * Log a sweep failure once per distinct reason. A persistent cause — the
 * database being down, say — would otherwise print the same (multi-line) error
 * on every tick, hundreds of lines an hour for something the operator already
 * knows. A success clears the memory, so a *new* failure is always reported.
 */
function makeReporter(prefix: string) {
  let lastReason: string | null = null;
  return {
    fail(err: unknown) {
      const reason = why(err);
      if (reason === lastReason) return;
      lastReason = reason;
      console.warn(`${prefix} ${reason}`);
    },
    ok() {
      lastReason = null;
    },
  };
}

export function startScheduler(): () => void {
  if (process.env.JAMIO_SCHEDULER === '0') {
    console.log('[scheduler] disabled via JAMIO_SCHEDULER=0');
    return () => {};
  }
  const onWebhookFail = makeReporter('[scheduler] webhook sweep failed:');
  const onFulfilFail = makeReporter('[scheduler] fulfil sweep failed:');
  const onJobFail = makeReporter('[scheduler] job sweep failed:');
  const onPurgeFail = makeReporter('[scheduler] audit prune failed:');
  const onSessionFail = makeReporter('[scheduler] session prune failed:');
  let running = false;
  const tick = async () => {
    if (running) return; // don't overlap a slow sweep
    running = true;
    try {
      const retried = await retryDueDeliveries();
      onWebhookFail.ok();
      if (retried > 0) console.log(`[scheduler] retried ${retried} webhook deliver${retried === 1 ? 'y' : 'ies'}`);
    } catch (err) {
      onWebhookFail.fail(err);
    }
    try {
      const fulfilled = await fulfilDownloadTasks();
      onFulfilFail.ok();
      if (fulfilled > 0) console.log(`[scheduler] auto-fulfilled ${fulfilled} download task(s)`);
    } catch (err) {
      onFulfilFail.fail(err);
    }
    try {
      const ran = await runDueJobs();
      onJobFail.ok();
      if (ran > 0) console.log(`[scheduler] ran ${ran} scheduled job(s)`);
    } catch (err) {
      onJobFail.fail(err);
    }
    if (Date.now() - lastPurgeAt >= PURGE_EVERY_MS) {
      lastPurgeAt = Date.now();
      try {
        const days = await getConfigNumber(AUDIT_RETENTION_KEY, 0);
        const purged = await purgeOldAudit(days);
        onPurgeFail.ok();
        if (purged > 0) console.log(`[scheduler] pruned ${purged} audit row(s) older than ${days}d`);
      } catch (err) {
        onPurgeFail.fail(err);
      }
      try {
        const sessions = await pruneExpiredSessions();
        onSessionFail.ok();
        if (sessions > 0) console.log(`[scheduler] pruned ${sessions} expired session(s)`);
      } catch (err) {
        onSessionFail.fail(err);
      }
    }
    running = false;
  };
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  console.log(`[scheduler] started (tick=${TICK_MS}ms)`);
  return () => clearInterval(timer);
}

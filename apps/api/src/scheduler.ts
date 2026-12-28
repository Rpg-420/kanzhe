import { prisma } from './db';
import { retryDueDeliveries, reapStuckDeliveries } from './webhooks';
import { flushScrobbles } from './lastfm';
import { fulfilDownloadTasks } from './downloads';
import { runDueJobs } from './jobs';
import { purgeOldAudit, AUDIT_RETENTION_KEY } from './audit';
import { getConfigNumber } from './config';
import { pruneExpiredSessions } from './auth';
import { pruneEmptyRooms } from './rooms';
import { runDuePlaylistRules } from './playlist-rules';
import { generateSmartCatalogPlaylists } from './playlists-auto';
import { why } from './lib';
import { pushMonthlyRecaps } from './recap-push';
import { runRetentionSweep, runSearchDigest } from './maintenance';
import { runInfraDigest } from './infra-report';
import { postNextChannelTrack } from './channel-post';
import { pruneOldKaraokeTakes } from './karaoke';

/**
 * In-process maintenance scheduler. There is no external cron in this stack, so
 * a single unref'd interval drives the sweeps that must happen even when nobody
 * opens the admin panel:
 *
 *   - retry due webhook deliveries (dead-letter backoff)
 *   - flush due Last.fm scrobbles (same lease/backoff pattern)
 *   - auto-fulfil download tasks the archive can now satisfy
 *   - run due scheduled jobs (source runs, backups, auto-playlists)
 *   - re-run due auto-playlist rules (the operator rule builder)
 *   - prune audit rows past the configured retention window (at most hourly)
 *
 * Disable with `KANZHE_SCHEDULER=0`. Set `KANZHE_SCHEDULER_MS` to change the tick.
 */
export const DEFAULT_SCHEDULER_TICK_MS = 60_000;

export function schedulerTickMs(raw: unknown = process.env.KANZHE_SCHEDULER_MS): number {
  const configured = Number(raw ?? DEFAULT_SCHEDULER_TICK_MS);
  return Number.isFinite(configured)
    ? Math.max(10_000, Math.floor(configured))
    : DEFAULT_SCHEDULER_TICK_MS;
}

const TICK_MS = schedulerTickMs();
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
  if (process.env.KANZHE_SCHEDULER === '0') {
    console.log('[scheduler] disabled via KANZHE_SCHEDULER=0');
    return () => {};
  }
  const onWebhookFail = makeReporter('[scheduler] webhook sweep failed:');
  const onScrobbleFail = makeReporter('[scheduler] scrobble sweep failed:');
  const onFulfilFail = makeReporter('[scheduler] fulfil sweep failed:');
  const onJobFail = makeReporter('[scheduler] job sweep failed:');
  const onPurgeFail = makeReporter('[scheduler] audit prune failed:');
  const onSessionFail = makeReporter('[scheduler] session prune failed:');
  const onRoomFail = makeReporter('[scheduler] room prune failed:');
  const onRuleFail = makeReporter('[scheduler] playlist-rule sweep failed:');
  const onRecapFail = makeReporter('[scheduler] monthly recap failed:');
  const onRetentionFail = makeReporter('[scheduler] retention sweep failed:');
  const onDigestFail = makeReporter('[scheduler] search digest failed:');
  const onInfraDigestFail = makeReporter('[scheduler] infra digest failed:');
  const onLockFail = makeReporter('[scheduler] lock failed:');
  let running = false;
  /** The in-flight job sweep, so a long source run never blocks other sweeps. */
  let jobsInFlight: Promise<void> | null = null;
  // Session/room pruning used to live inside the hourly audit-purge gate (and
  // was skipped on its retry path), so expired rows survived for hours. Give
  // them their own cadence instead.
  const PRUNE_EVERY_MS = 10 * 60_000;
  let lastSessionPruneAt = 0;
  let lastRoomPruneAt = 0;

  /** Arbitrary constant shared by every replica: only one may sweep per tick. */
  const ADVISORY_LOCK_ID = 728_313_001;

  const sweeps = async () => {
    try {
      // Rows left PENDING by a crash between "created" and "delivered" were never
      // retried — flip stale ones to FAILED so the backoff sweep picks them up.
      const reaped = await reapStuckDeliveries();
      if (reaped > 0) console.log(`[scheduler] re-queued ${reaped} interrupted webhook deliver${reaped === 1 ? 'y' : 'ies'}`);
    } catch (err) {
      onWebhookFail.fail(err);
    }
    try {
      const retried = await retryDueDeliveries();
      onWebhookFail.ok();
      if (retried > 0) console.log(`[scheduler] retried ${retried} webhook deliver${retried === 1 ? 'y' : 'ies'}`);
    } catch (err) {
      onWebhookFail.fail(err);
    }
    // Silent no-op when the server has no Last.fm credentials or nobody linked.
    try {
      const scrobbled = await flushScrobbles();
      onScrobbleFail.ok();
      if (scrobbled > 0) console.log(`[scheduler] scrobbled ${scrobbled} play(s) to Last.fm`);
    } catch (err) {
      onScrobbleFail.fail(err);
    }
    try {
      const fulfilled = await fulfilDownloadTasks();
      onFulfilFail.ok();
      if (fulfilled > 0) console.log(`[scheduler] auto-fulfilled ${fulfilled} download task(s)`);
    } catch (err) {
      onFulfilFail.fail(err);
    }
    // A source run can hold the tick for many minutes. Running it inline meant
    // webhook retries, session pruning and every other sweep waited for it --
    // and because a tick never overlaps itself, all of them were skipped for
    // that whole window. The job claim (nextRunAt updateMany) is atomic, so a
    // second tick can never start the same job twice; only one job sweep runs
    // at a time through this guard.
    if (!jobsInFlight) {
      jobsInFlight = runDueJobs()
        .then((ran) => {
          onJobFail.ok();
          if (ran > 0) console.log(`[scheduler] ran ${ran} scheduled job(s)`);
        })
        .catch((err) => onJobFail.fail(err))
        .finally(() => {
          jobsInFlight = null;
        });
    }
    // Operator-defined auto-playlist rules: daily after 20 h, weekly after 6
    // days, manual never. At most 5 per tick keeps one sweep cheap. Each due
    // rule is claimed first with a conditional `lastRunAt` update, so this tick
    // cannot duplicate a rule an admin (or another replica) already started.
    try {
      const rules = await runDuePlaylistRules();
      onRuleFail.ok();
      if (rules > 0) {
        console.log(`[scheduler] ran ${rules} playlist rule(s)`);
        await generateSmartCatalogPlaylists().catch(() => []);
      }
    } catch (err) {
      onRuleFail.fail(err);
    }
    try {
      const recap = await pushMonthlyRecaps();
      onRecapFail.ok();
      if (recap.sent > 0) console.log(`[scheduler] sent ${recap.sent} monthly recap(s) for ${recap.month}`);
    } catch (err) {
      onRecapFail.fail(err);
    }
    // Retention is idempotent: the thresholds come from Config and a repeat
    // deletes zero rows. The digest self-gates to once per seven days.
    try {
      const removed = await runRetentionSweep();
      onRetentionFail.ok();
      if ((removed.playEvent ?? 0) + (removed.searchQuery ?? 0) > 0) {
        console.log(`[scheduler] retention removed ${removed.playEvent ?? 0} plays / ${removed.searchQuery ?? 0} searches`);
      }
    } catch (err) {
      onRetentionFail.fail(err);
    }
    try {
      const digest = await runSearchDigest();
      onDigestFail.ok();
      if (digest.sent > 0) console.log(`[scheduler] sent ${digest.sent} weekly search digest(s)`);
    } catch (err) {
      onDigestFail.fail(err);
    }
    try {
      const infra = await runInfraDigest();
      onInfraDigestFail.ok();
      if (infra.sent > 0) console.log(`[scheduler] sent ${infra.sent} infra digest(s)`);
    } catch (err) {
      onInfraDigestFail.fail(err);
    }
    try {
      const posted = await postNextChannelTrack();
      if (posted.posted) console.log(`[scheduler] channel post: ${posted.track ?? ''}`);
    } catch (err) {
      console.warn('[scheduler] channel post failed:', err instanceof Error ? err.message : err);
    }
    if (Date.now() - lastPurgeAt >= PURGE_EVERY_MS) {
      try {
        const days = await getConfigNumber(AUDIT_RETENTION_KEY, 0);
        const purged = await purgeOldAudit(days);
        // Also prune expired karaoke takes older than 30 days
        const prunedTakes = await pruneOldKaraokeTakes(30).catch(() => 0);
        if (prunedTakes > 0) console.log(`[scheduler] pruned ${prunedTakes} old karaoke take(s)`);
        // Only advance the clock once the work succeeded; a failed prune used to
        // wait another full hour before retrying.
        lastPurgeAt = Date.now();
        onPurgeFail.ok();
        if (purged > 0) console.log(`[scheduler] pruned ${purged} audit row(s) older than ${days}d`);
      } catch (err) {
        // A permanently failing prune (missing Config table, DB hiccup) used to
        // re-run three heavy sweeps on EVERY tick because the clock never moved.
        lastPurgeAt = Date.now() - PURGE_EVERY_MS + 5 * 60_000; // retry in 5 min
        onPurgeFail.fail(err);
      }
    }
    if (Date.now() - lastSessionPruneAt >= PRUNE_EVERY_MS) {
      try {
        const sessions = await pruneExpiredSessions();
        lastSessionPruneAt = Date.now();
        onSessionFail.ok();
        if (sessions > 0) console.log(`[scheduler] pruned ${sessions} expired session(s)`);
      } catch (err) {
        lastSessionPruneAt = Date.now() - PRUNE_EVERY_MS + 5 * 60_000;
        onSessionFail.fail(err);
      }
    }
    if (Date.now() - lastRoomPruneAt >= PRUNE_EVERY_MS) {
      try {
        const rooms = await pruneEmptyRooms();
        lastRoomPruneAt = Date.now();
        onRoomFail.ok();
        if (rooms > 0) console.log(`[scheduler] pruned ${rooms} empty room(s)`);
      } catch (err) {
        lastRoomPruneAt = Date.now() - PRUNE_EVERY_MS + 5 * 60_000;
        onRoomFail.fail(err);
      }
    }
  };

  const tick = async () => {
    if (running) return; // don't overlap a slow sweep in this process
    running = true;
    try {
      // The lock only decides WHICH replica sweeps this tick. It is released as
      // soon as that is known: holding it for the whole sweep pinned one DB
      // connection for up to ten minutes and (because the old code ran a source
      // run inside the transaction) stalled webhook retries cluster-wide.
      // Cross-replica safety now comes from the atomic claim each sweep does
      // (webhook lease, download-task claim, job claim).
      const mine = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(${ADVISORY_LOCK_ID}) AS locked`;
        return Boolean(rows[0]?.locked);
      }, { timeout: 10_000, maxWait: 10_000 });
      if (!mine) return; // another replica owns this tick
      await sweeps();
      onLockFail.ok();
    } catch (err) {
      onLockFail.fail(err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  console.log(`[scheduler] started (tick=${TICK_MS}ms)`);
  return () => clearInterval(timer);
}

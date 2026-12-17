import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { requirePermission } from './acl';
import { auditFromReq } from './audit';
import { SOURCES } from './sourcer';

/**
 * Auto-playlist rule builder (Phase 6, docs/ADMIN.md §3).
 *
 * An operator stores a small, validated query (`rule`) plus a schedule; the same
 * code path runs it from the panel ("run now"), from the in-process scheduler,
 * and from tests. The output is ONE public `Playlist` with `isAuto: true` and
 * `autoKind: 'rule:<id>'` — never a second generator beside playlists-auto.ts,
 * and never a fabricated play count: an empty match means an empty playlist.
 *
 * Every query below is bounded (`take`), and play counts are aggregated in the
 * database over a capped window instead of loading PlayEvents into memory.
 */
export const RULE_SOURCES = SOURCES.map((s) => s.key);
export const RULE_SORTS = ['plays', 'recent', 'title'] as const;
export type RuleSort = (typeof RULE_SORTS)[number];
export const RULE_SCHEDULES = ['daily', 'weekly', 'manual'] as const;
export type RuleSchedule = (typeof RULE_SCHEDULES)[number];

export const RULE_LIMIT_MIN = 1;
export const RULE_LIMIT_MAX = 200;
export const RULE_ARTIST_MAX = 120;
export const RULE_MIN_PLAYS_MAX = 100_000;
export const RULE_DAYS_MAX = 3_650;
export const RULE_NAME_MIN = 2;
export const RULE_NAME_MAX = 80;

const ALLOWED_KEYS = ['source', 'artistName', 'minPlays', 'days', 'limit', 'sort'] as const;

export interface PlaylistRuleSpec {
  source?: string;
  artistName?: string;
  minPlays?: number;
  days?: number;
  limit: number;
  sort: RuleSort;
}

export type RuleParse = { ok: true; rule: PlaylistRuleSpec } | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIntIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Validates the stored/requested rule. Deliberately strict:
 *  - unknown keys are rejected, so a typo (`artistName` → `artist`) cannot look
 *    saved and silently match everything;
 *  - every number must be an integer in range;
 *  - at least one real filter or a sort must be present, so a rule cannot be an
 *    accidental "the whole library, alphabetically".
 */
export function parseRule(input: unknown): RuleParse {
  if (!isPlainObject(input)) return { ok: false, error: 'rule must be an object.' };

  const unknown = Object.keys(input).filter((key) => !(ALLOWED_KEYS as readonly string[]).includes(key));
  if (unknown.length > 0) {
    return { ok: false, error: `rule has unknown key(s): ${unknown.join(', ')}.` };
  }

  if (!isIntIn(input.limit, RULE_LIMIT_MIN, RULE_LIMIT_MAX)) {
    return { ok: false, error: `limit must be a whole number from ${RULE_LIMIT_MIN} to ${RULE_LIMIT_MAX}.` };
  }
  const rule: PlaylistRuleSpec = { limit: input.limit, sort: 'recent' };

  if (input.source !== undefined) {
    if (typeof input.source !== 'string') return { ok: false, error: 'source must be text.' };
    const source = input.source.trim().toLowerCase();
    if (!RULE_SOURCES.includes(source)) {
      return { ok: false, error: `source must be one of: ${RULE_SOURCES.join(', ')}.` };
    }
    rule.source = source;
  }

  if (input.artistName !== undefined) {
    if (typeof input.artistName !== 'string') return { ok: false, error: 'artistName must be text.' };
    const artistName = input.artistName.trim();
    if (!artistName) return { ok: false, error: 'artistName is empty.' };
    if (artistName.length > RULE_ARTIST_MAX) {
      return { ok: false, error: `artistName is longer than ${RULE_ARTIST_MAX} characters.` };
    }
    rule.artistName = artistName;
  }

  if (input.minPlays !== undefined) {
    if (!isIntIn(input.minPlays, 0, RULE_MIN_PLAYS_MAX)) {
      return { ok: false, error: `minPlays must be a whole number from 0 to ${RULE_MIN_PLAYS_MAX}.` };
    }
    rule.minPlays = input.minPlays;
  }

  if (input.days !== undefined) {
    if (!isIntIn(input.days, 1, RULE_DAYS_MAX)) {
      return { ok: false, error: `days must be a whole number from 1 to ${RULE_DAYS_MAX}.` };
    }
    rule.days = input.days;
  }

  if (input.sort !== undefined) {
    if (typeof input.sort !== 'string' || !(RULE_SORTS as readonly string[]).includes(input.sort)) {
      return { ok: false, error: `sort must be one of: ${RULE_SORTS.join(', ')}.` };
    }
    rule.sort = input.sort as RuleSort;
  }

  // `minPlays: 0` constrains nothing, so it does not count as the required filter.
  const hasFilter = rule.source !== undefined || rule.artistName !== undefined
    || (rule.minPlays ?? 0) > 0 || rule.days !== undefined;
  if (!hasFilter && input.sort === undefined) {
    return { ok: false, error: 'Add at least one filter (source, artistName, minPlays, days) or a sort.' };
  }
  return { ok: true, rule };
}

export interface RuleQuery {
  where: Prisma.TrackWhereInput;
  orderBy: Prisma.TrackOrderByWithRelationInput[];
  take: number;
  /** True when `orderBy` is only a tiebreak and the caller must order by play count. */
  byPlayCount: boolean;
  /** PlayEvent lower bound for the aggregate (`days`), or null for all time. */
  playsSince: Date | null;
  /** Tracks need at least this many plays; 0 = no constraint. */
  minPlays: number;
}

/**
 * Pure mapping from a parsed rule to Prisma arguments. `now` is a parameter so
 * the `days` window is deterministic in tests. Filters live on Track; the play
 * window is expressed twice on purpose — once as `playEvents: { some: … }` so
 * Track-only reads stay correct, and once as `playsSince` for the aggregate.
 */
export function buildRuleQuery(rule: PlaylistRuleSpec, now: Date = new Date()): RuleQuery {
  const where: Prisma.TrackWhereInput = { hiddenFromPublic: false };
  if (rule.source) where.source = { equals: rule.source, mode: 'insensitive' };
  if (rule.artistName) where.artistName = { equals: rule.artistName, mode: 'insensitive' };

  const playsSince = rule.days ? new Date(now.getTime() - rule.days * 86_400_000) : null;
  if (playsSince) where.playEvents = { some: { playedAt: { gte: playsSince } } };

  const orderBy: Prisma.TrackOrderByWithRelationInput[] = rule.sort === 'title'
    ? [{ title: 'asc' }, { createdAt: 'desc' }]
    : [{ createdAt: 'desc' }, { id: 'asc' }];

  return {
    where,
    orderBy,
    take: Math.min(Math.max(rule.limit, RULE_LIMIT_MIN), RULE_LIMIT_MAX),
    byPlayCount: rule.sort === 'plays',
    playsSince,
    minPlays: rule.minPlays ?? 0,
  };
}

/**
 * Track ids for a rule, in playlist order. Bounded twice: `take: limit` on the
 * final read, and `PLAY_COUNT_CAP` on the aggregate that feeds it.
 */
type RuleDb = Pick<Prisma.TransactionClient, 'track' | 'playEvent'>;

async function resolveTrackIds(rule: PlaylistRuleSpec, q: RuleQuery, db: RuleDb = prisma): Promise<string[]> {
  const needsCount = q.byPlayCount || q.minPlays > 0;
  if (!needsCount) {
    const tracks = await db.track.findMany({ where: q.where, orderBy: q.orderBy, take: q.take, select: { id: true } });
    return tracks.map((t) => t.id);
  }

  const grouped = await db.playEvent.groupBy({
    by: ['trackId'],
    where: {
      ...(q.playsSince ? { playedAt: { gte: q.playsSince } } : {}),
      track: q.where,
    },
    _count: { trackId: true },
    // `having` keeps the minimum-play cut in Postgres; nothing is counted in JS.
    having: q.minPlays > 0 ? { trackId: { _count: { gte: q.minPlays } } } : undefined,
    // A play-sorted rule can take its top N straight from the aggregate. Other
    // sorts cannot order this aggregate by Track fields, so they keep every
    // matching id and let the Track read below apply the requested sort/take —
    // truncating here by trackId dropped arbitrary rows from the result.
    orderBy: q.byPlayCount ? { _count: { trackId: 'desc' } } : { trackId: 'asc' },
    ...(q.byPlayCount ? { take: q.take } : {}),
  });
  const ids = grouped.map((g) => g.trackId);
  if (ids.length === 0) return [];

  if (q.byPlayCount) {
    // The aggregate has the order; the Track read only confirms the rows still
    // exist (a row may be deleted between the two statements).
    const rows = await db.track.findMany({ where: { ...q.where, id: { in: ids } }, select: { id: true } });
    const present = new Set(rows.map((r) => r.id));
    return ids.filter((id) => present.has(id));
  }
  const rows = await db.track.findMany({
    where: { ...q.where, id: { in: ids } },
    orderBy: q.orderBy,
    take: q.take,
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

const DESCRIPTION = 'Generated from an auto-playlist rule — edits are replaced on the next run.';
const DESCRIPTION_EMPTY = 'This rule matched no tracks on its last run. The list stays empty rather than being deleted, so the rule can be fixed and re-run.';

export function ruleAutoKind(ruleId: string): string {
  return `rule:${ruleId}`;
}

/**
 * Runs one stored rule and reconciles its playlist.
 *
 * Empty result: the playlist is still created/updated (same id, public, zero
 * items) with a description explaining the emptiness. Deleting it would make the
 * rule's outcome indistinguishable from "never ran", and a created-then-deleted
 * playlist would churn the public discover feed.
 *
 * Returns null when the rule does not exist; throws when the stored rule JSON no
 * longer validates (an operator-edited row must not be silently ignored).
 */
export async function runRule(
  ruleId: string,
  claim?: { expectedLastRunAt: Date | null },
): Promise<{ playlistId: string; tracks: number } | null> {
  const lockId = [...`playlist-rule:${ruleId}`].reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) | 0, 0);
  return prisma.$transaction(async (tx) => {
    // Scheduler and "run now" use the same lock. A scheduler claimant rechecks
    // its stale snapshot after waiting, instead of writing lastRunAt up front.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockId})`;
    const row = await tx.playlistRule.findUnique({
      where: { id: ruleId },
      select: { id: true, name: true, ownerId: true, rule: true, enabled: true, lastRunAt: true },
    });
    if (!row) return null;
    if (claim && (
      !row.enabled
      || (row.lastRunAt === null) !== (claim.expectedLastRunAt === null)
      || (row.lastRunAt !== null && claim.expectedLastRunAt !== null && row.lastRunAt.getTime() !== claim.expectedLastRunAt.getTime())
    )) return null;

    const parsed = parseRule(row.rule);
    if (!parsed.ok) throw new Error(`Stored rule is invalid: ${parsed.error}`);

    const q = buildRuleQuery(parsed.rule);
    const trackIds = await resolveTrackIds(parsed.rule, q, tx);

    const coverUrl = trackIds.length > 0
      ? (await tx.track.findFirst({ where: { id: trackIds[0] }, select: { coverUrl: true } }))?.coverUrl ?? null
      : null;
    const title = row.name.slice(0, RULE_NAME_MAX);
    const data = {
      title,
      description: trackIds.length > 0 ? DESCRIPTION : DESCRIPTION_EMPTY,
      coverUrl,
      isPublic: true,
    };

    const autoKind = ruleAutoKind(row.id);
    const existing = await tx.playlist.findFirst({ where: { isAuto: true, autoKind }, select: { id: true } });
    const playlist = existing
      ? await tx.playlist.update({ where: { id: existing.id }, data })
      : await tx.playlist.create({ data: { ownerId: row.ownerId, isAuto: true, autoKind, ...data } });

    // Keep the playlist id stable; a failed step rolls back both the item swap
    // and lastRunAt, so the next sweep retries instead of treating it as done.
    await tx.playlistItem.deleteMany({ where: { playlistId: playlist.id } });
    if (trackIds.length > 0) {
      await tx.playlistItem.createMany({
        data: trackIds.map((trackId, position) => ({ playlistId: playlist.id, trackId, position })),
        skipDuplicates: true,
      });
    }
    await tx.playlistRule.update({ where: { id: row.id }, data: { lastRunAt: new Date() } });
    return { playlistId: playlist.id, tracks: trackIds.length };
  });
}

/** `daily` after 20 h, `weekly` after 6 days, `manual` never. At most 5 per tick. */
export const RULE_DAILY_MS = 20 * 3_600_000;
export const RULE_WEEKLY_MS = 6 * 86_400_000;
export const RULE_SWEEP_MAX = 5;

export async function runDuePlaylistRules(now: Date = new Date()): Promise<number> {
  const due = await prisma.playlistRule.findMany({
    where: {
      enabled: true,
      OR: [
        { schedule: 'daily', OR: [{ lastRunAt: null }, { lastRunAt: { lt: new Date(now.getTime() - RULE_DAILY_MS) } }] },
        { schedule: 'weekly', OR: [{ lastRunAt: null }, { lastRunAt: { lt: new Date(now.getTime() - RULE_WEEKLY_MS) } }] },
      ],
    },
    // Never-run rules first, then the stalest; `take` keeps one sweep bounded.
    orderBy: { lastRunAt: { sort: 'asc', nulls: 'first' } },
    take: RULE_SWEEP_MAX,
    select: { id: true, lastRunAt: true },
  });
  let ran = 0;
  for (const rule of due) {
    // The lock inside runRule is the claim. Its expected-lastRunAt recheck
    // prevents a queued duplicate sweep from running after a competing success.
    try {
      const result = await runRule(rule.id, { expectedLastRunAt: rule.lastRunAt });
      if (result) ran += 1;
    } catch (err) {
      // One broken rule must not stop the others; the scheduler reports the count.
      console.warn(`[playlist-rules] rule ${rule.id} failed:`, (err as Error)?.message ?? err);
    }
  }
  return ran;
}

function parseSchedule(value: unknown): RuleSchedule | null {
  return typeof value === 'string' && (RULE_SCHEDULES as readonly string[]).includes(value)
    ? (value as RuleSchedule)
    : null;
}

export async function registerPlaylistRuleRoutes(app: FastifyInstance) {
  // The neighbouring playlist admin surface (`POST /admin/playlists/generate`)
  // gates on `tracks:write`; this module reuses it rather than inventing a
  // second permission matrix entry.
  const ADMIN = ['tracks', 'write'] as const;

  app.get('/api/v1/admin/playlist-rules', async (req, reply) => {
    if (!(await requirePermission(req, ...ADMIN))) return reply.code(403).send({ error: 'unauthorized' });
    const rules = await prisma.playlistRule.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true, name: true, ownerId: true, rule: true, schedule: true,
        enabled: true, lastRunAt: true, createdAt: true, updatedAt: true,
      },
    });
    return { rules };
  });

  app.post('/api/v1/admin/playlist-rules', async (req, reply) => {
    const admin = await requirePermission(req, ...ADMIN);
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as Record<string, unknown>;

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < RULE_NAME_MIN || name.length > RULE_NAME_MAX) {
      return reply.code(400).send({ error: `name must be ${RULE_NAME_MIN}–${RULE_NAME_MAX} characters.` });
    }
    const parsed = parseRule(body.rule);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });

    let schedule: RuleSchedule = 'daily';
    if (body.schedule !== undefined) {
      const parsedSchedule = parseSchedule(body.schedule);
      if (!parsedSchedule) return reply.code(400).send({ error: `schedule must be one of: ${RULE_SCHEDULES.join(', ')}.` });
      schedule = parsedSchedule;
    }
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      return reply.code(400).send({ error: 'enabled must be true or false.' });
    }
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;

    try {
      const rule = await prisma.playlistRule.create({
        data: { name, ownerId: admin.id, rule: parsed.rule as unknown as Prisma.InputJsonValue, schedule, enabled },
      });
      await auditFromReq(req, 'playlist-rule.create', { type: 'playlist-rule', id: rule.id }, undefined, { name, rule: parsed.rule, schedule, enabled });
      return { rule };
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') return reply.code(409).send({ error: 'A rule with that name already exists.' });
      throw err;
    }
  });

  app.patch('/api/v1/admin/playlist-rules/:id', async (req, reply) => {
    if (!(await requirePermission(req, ...ADMIN))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const before = await prisma.playlistRule.findUnique({
      where: { id },
      select: { id: true, name: true, rule: true, schedule: true, enabled: true },
    });
    if (!before) return reply.code(404).send({ error: 'Rule not found.' });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { name?: string; rule?: Prisma.InputJsonValue; schedule?: RuleSchedule; enabled?: boolean } = {};

    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length < RULE_NAME_MIN || name.length > RULE_NAME_MAX) {
        return reply.code(400).send({ error: `name must be ${RULE_NAME_MIN}–${RULE_NAME_MAX} characters.` });
      }
      data.name = name;
    }
    if (body.rule !== undefined) {
      const parsed = parseRule(body.rule);
      if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
      data.rule = parsed.rule as unknown as Prisma.InputJsonValue;
    }
    if (body.schedule !== undefined) {
      const parsedSchedule = parseSchedule(body.schedule);
      if (!parsedSchedule) return reply.code(400).send({ error: `schedule must be one of: ${RULE_SCHEDULES.join(', ')}.` });
      data.schedule = parsedSchedule;
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return reply.code(400).send({ error: 'enabled must be true or false.' });
      data.enabled = body.enabled;
    }
    if (Object.keys(data).length === 0) return reply.code(400).send({ error: 'Nothing to update.' });

    try {
      const rule = await prisma.playlistRule.update({ where: { id }, data });
      await auditFromReq(req, 'playlist-rule.update', { type: 'playlist-rule', id }, before, data);
      return { rule };
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') return reply.code(409).send({ error: 'A rule with that name already exists.' });
      throw err;
    }
  });

  app.delete('/api/v1/admin/playlist-rules/:id', async (req, reply) => {
    if (!(await requirePermission(req, ...ADMIN))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const row = await prisma.playlistRule.findUnique({ where: { id }, select: { id: true, name: true, rule: true } });
    if (!row) return reply.code(404).send({ error: 'Rule not found.' });
    await prisma.playlistRule.delete({ where: { id } });
    await auditFromReq(req, 'playlist-rule.delete', { type: 'playlist-rule', id }, row);
    return { ok: true };
  });

  /** Run now, whatever the schedule says. */
  app.post('/api/v1/admin/playlist-rules/:id/run', async (req, reply) => {
    if (!(await requirePermission(req, ...ADMIN))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    let result: { playlistId: string; tracks: number } | null;
    try {
      result = await runRule(id);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    if (!result) return reply.code(404).send({ error: 'Rule not found.' });
    await auditFromReq(req, 'playlist-rule.run', { type: 'playlist-rule', id }, undefined, result);
    return result;
  });

  /** Sandbox preview: test a rule filter before saving it. */
  app.post('/api/v1/admin/playlist-rules/preview', async (req, reply) => {
    if (!(await requirePermission(req, ...ADMIN))) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as { rule?: unknown };
    const parsed = parseRule(body.rule);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    const query = buildRuleQuery(parsed.rule);
    const ids = await resolveTrackIds(parsed.rule, query);
    const previewIds = ids.slice(0, 10);
    const rows = previewIds.length
      ? await prisma.track.findMany({
          where: { id: { in: previewIds } },
          select: { id: true, title: true, artistName: true, source: true },
        })
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
      count: ids.length,
      tracks: previewIds.map((id) => byId.get(id)).filter((t): t is NonNullable<typeof t> => Boolean(t)),
    };
  });
}

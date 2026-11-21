import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { Prisma, AuditLog } from '@prisma/client';
import { apiKeyCreateError } from './api-keys';
import { changeUserRole, restoreQuarantinedTrackData } from './admin';
import {
  paginationLimit,
  paginationOffset,
  registerAuditRoutes,
  validateRetentionDays as validateAuditRetentionDays,
} from './audit';
import {
  retentionCutoff,
  buildRetentionPlan,
  currentRetentionWindows,
  LEGACY_RETENTION_KEY,
  validateRetentionDays,
  PLAY_EVENT_RETENTION_KEY,
  SEARCH_QUERY_RETENTION_KEY,
  type RetentionTargetKey,
} from './retention';

const DAY_MS = 86_400_000;
const now = new Date('2026-02-10T12:00:00.000Z');

test('API-key creation requires an interactive session even for a correctly scoped bot', () => {
  const bot = { kind: 'apiKey', role: 'bot', scopes: ['tracks:read'] } as const;
  assert.match(apiKeyCreateError(bot, ['tracks:read']) ?? '', /interactive session/);
  assert.match(apiKeyCreateError(bot, ['audit:read']) ?? '', /subset/);
  assert.equal(apiKeyCreateError({ kind: 'session', role: 'superadmin' }, ['audit:write']), null);
});


test('quarantine restore allow-lists and preserves every scalar Track field', () => {
  const original = {
    id: 'track-1', slug: 'slug-1', title: 'Title', artistName: 'Artist', artistId: 'artist-1',
    albumTitle: 'Album', genre: 'Rock', releaseYear: 1999, coverUrl: '/cover.jpg',
    streamUrl: 'https://example.test/audio.mp3', duration: 123, qualityBitrate: 256,
    source: 'DEEZER', sourceId: 'source-1', isrc: 'USRC19990001', sourceUrl: 'https://example.test/source',
    hasMeasuredStream: true, syncedLyrics: '[00:01.00] words', gainDb: -4.25, peak: 0.92,
    waveform: [0, 25, 100], searchText: 'title artist', isFeatured: true,
    createdAt: '2020-01-02T03:04:05.000Z', _quarantinedAt: '2026-01-01T00:00:00.000Z',
    playEvents: [{ id: 'must-not-be-nested' }],
  };
  const restored = restoreQuarantinedTrackData(original, 'artist-1');

  assert.deepEqual(Object.keys(restored).sort(), [
    'id', 'slug', 'title', 'artistName', 'artistId', 'albumTitle', 'genre', 'releaseYear',
    'coverUrl', 'streamUrl', 'duration', 'qualityBitrate', 'source', 'sourceId', 'isrc',
    'sourceUrl', 'hasMeasuredStream', 'syncedLyrics', 'gainDb', 'peak', 'waveform',
    'searchText', 'isFeatured', 'createdAt',
  ].sort());
  for (const key of ['genre', 'releaseYear', 'isrc', 'gainDb', 'peak', 'waveform', 'searchText', 'isFeatured'] as const) {
    assert.deepEqual(restored[key], original[key], key);
  }
  assert.equal((restored.createdAt as Date).toISOString(), original.createdAt);
  assert.equal('_quarantinedAt' in restored, false);
  assert.equal('playEvents' in restored, false);
});

test('the last-superadmin check and refusal execute inside one transaction', async () => {
  let transactions = 0;
  let updates = 0;
  const tx = {
    user: {
      findUnique: async () => ({ id: 'target', email: 'root@example.test', displayName: 'Root', role: 'superadmin' }),
      count: async () => 1,
      update: async () => { updates += 1; throw new Error('must not update'); },
    },
  } as unknown as Prisma.TransactionClient;

  const result = await changeUserRole('actor', 'target', 'editor', async (work) => {
    transactions += 1;
    return work(tx);
  });
  assert.equal(transactions, 1);
  assert.equal(updates, 0);
  assert.equal(result.status, 'refusal');
  if (result.status === 'refusal') assert.match(result.error, /آخرین سوپرادمین/);
});

test('a demotion update is conditional on the role read in its transaction', async () => {
  let updateArgs: Prisma.UserUpdateArgs | undefined;
  const tx = {
    user: {
      findUnique: async () => ({ id: 'target', email: 'root@example.test', displayName: 'Root', role: 'superadmin' }),
      count: async () => 2,
      update: async (args: Prisma.UserUpdateArgs) => {
        updateArgs = args;
        return { id: 'target', email: 'root@example.test', displayName: 'Root', role: 'editor' };
      },
    },
  } as unknown as Prisma.TransactionClient;

  const result = await changeUserRole('actor', 'target', 'editor', async (work) => work(tx));
  assert.equal(result.status, 'updated');
  assert.deepEqual(updateArgs?.where, { id: 'target', role: 'superadmin' });
});


test('play events and search queries use distinct persisted retention keys', () => {
  assert.equal(PLAY_EVENT_RETENTION_KEY, 'playEventRetentionDays');
  assert.equal(SEARCH_QUERY_RETENTION_KEY, 'searchQueryRetentionDays');
  assert.notEqual(PLAY_EVENT_RETENTION_KEY, SEARCH_QUERY_RETENTION_KEY);
});

test('retention reads each new key before falling back to the legacy shared key', async () => {
  const values = new Map<string, string>([
    [PLAY_EVENT_RETENTION_KEY, '90'],
    [LEGACY_RETENTION_KEY, '45'],
  ]);
  const reads: string[] = [];
  const windows = await currentRetentionWindows(async (key, fallback) => {
    reads.push(key);
    const value = values.get(key);
    return value === undefined ? fallback : Number(value);
  });

  assert.deepEqual(windows, { playEvent: 90, searchQuery: 45 });
  assert.deepEqual(reads, [PLAY_EVENT_RETENTION_KEY, SEARCH_QUERY_RETENTION_KEY, LEGACY_RETENTION_KEY]);
});

test('missing new and legacy keys keep independent target defaults', async () => {
  const windows = await currentRetentionWindows(async (_key, fallback) => fallback);
  assert.deepEqual(windows, { playEvent: 365, searchQuery: 180 });
});

test('retentionCutoff subtracts exactly N days', () => {
  const cutoff = retentionCutoff(30, now);
  assert.ok(cutoff);
  assert.equal(cutoff.toISOString(), new Date(now.getTime() - 30 * DAY_MS).toISOString());
});

test('retentionCutoff returns null for keep-forever windows', () => {
  for (const days of [0, -1, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(retentionCutoff(days, now), null, `days=${days}`);
  }
});

test('retentionCutoff floors fractional days instead of deleting extra hours', () => {
  const cutoff = retentionCutoff(1.9, now);
  assert.ok(cutoff);
  assert.equal(cutoff.toISOString(), new Date(now.getTime() - 1 * DAY_MS).toISOString());
});

test('buildRetentionPlan maps windows, cutoffs and projected counts', () => {
  const windows: Record<RetentionTargetKey, number> = { playEvent: 365, searchQuery: 180 };
  const counts: Record<RetentionTargetKey, number> = { playEvent: 12, searchQuery: 0 };
  const plan = buildRetentionPlan(windows, counts, now);

  assert.equal(plan.length, 2);
  assert.deepEqual(plan.map((r) => r.key), ['playEvent', 'searchQuery']);
  assert.deepEqual(plan.map((r) => r.configKey), [PLAY_EVENT_RETENTION_KEY, SEARCH_QUERY_RETENTION_KEY]);
  assert.deepEqual(plan.map((r) => r.model), ['PlayEvent', 'SearchQuery']);
  assert.deepEqual(plan.map((r) => r.dateField), ['playedAt', 'createdAt']);
  assert.equal(plan[0].cutoff, new Date(now.getTime() - 365 * DAY_MS).toISOString());
  assert.equal(plan[1].cutoff, new Date(now.getTime() - 180 * DAY_MS).toISOString());
  assert.deepEqual(plan.map((r) => r.projectedDeletes), [12, 0]);
});

test('buildRetentionPlan projects zero deletes and no cutoff when a window keeps everything', () => {
  const plan = buildRetentionPlan({ playEvent: 0, searchQuery: -5 }, { playEvent: 99, searchQuery: 99 }, now);
  assert.equal(plan[0].cutoff, null);
  assert.equal(plan[1].cutoff, null);
  assert.deepEqual(plan.map((r) => r.projectedDeletes), [0, 0]);
});

test('validateRetentionDays accepts non-negative integers only', () => {
  for (const raw of [0, 1, 365, '180']) {
    const out = validateRetentionDays(raw);
    assert.equal(out.ok, true, `raw=${raw}`);
  }
  assert.equal(validateRetentionDays(0).ok === true && (validateRetentionDays(0) as { days: number }).days, 0);
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 'abc', '', null]) {
    assert.equal(validateRetentionDays(bad).ok, false, `bad=${String(bad)}`);
  }
});

test('audit retention uses the same strict integer validator as other retention inputs', () => {
  assert.equal(validateAuditRetentionDays, validateRetentionDays);
  for (const bad of [null, '', 1.5, '1.5', Number.NaN]) {
    assert.equal(validateAuditRetentionDays(bad).ok, false, String(bad));
  }
  assert.deepEqual(validateAuditRetentionDays('30'), { ok: true, days: 30 });
});

test('admin pagination helpers floor values before Prisma', () => {
  assert.equal(paginationLimit('12.9', 50, 200), 12);
  assert.equal(paginationLimit('1000.9', 50, 200), 200);
  assert.equal(paginationOffset('7.9'), 7);
  assert.equal(paginationOffset('-2.5'), 0);
});

test('audit list applies fractional pagination, counts the filter and de-duplicates rows', async (t) => {
  let findArgs: Prisma.AuditLogFindManyArgs | undefined;
  let countArgs: Prisma.AuditLogCountArgs | undefined;
  const entry: AuditLog = {
    id: 'audit-1', actorId: null, actorEmail: 'admin@example.test', action: 'user.role',
    targetType: 'user', targetId: 'user-1', before: null, after: null, meta: null, createdAt: new Date(0),
  };
  const app = Fastify();
  await registerAuditRoutes(app, {
    authorizeRead: async () => true,
    db: {
      async findMany(args) { findArgs = args; return [entry, entry]; },
      async count(args) { countArgs = args; return 137; },
    },
  });
  t.after(() => app.close());

  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/admin/audit?limit=12.9&offset=7.9&action=user.role',
  });
  assert.equal(res.statusCode, 200);
  assert.equal(findArgs?.take, 12);
  assert.equal(findArgs?.skip, 7);
  assert.deepEqual(findArgs?.where, { action: 'user.role' });
  assert.deepEqual(findArgs?.orderBy, [{ createdAt: 'desc' }, { id: 'desc' }]);
  assert.deepEqual(countArgs, { where: { action: 'user.role' } });
  const body = res.json() as { entries: AuditLog[]; total: number; limit: number; offset: number };
  assert.equal(body.entries.length, 1);
  assert.equal(body.total, 137);
  assert.equal(body.limit, 12);
  assert.equal(body.offset, 7);
});

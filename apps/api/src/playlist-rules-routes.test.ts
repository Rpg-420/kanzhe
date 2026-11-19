import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { buildApp } from './server';
import { createSession, hashPassword } from './auth';
import { runDuePlaylistRules, ruleAutoKind } from './playlist-rules';

/**
 * DB-backed tests for the admin rule-builder routes and the generation they
 * drive. Every row is stamped so a parallel test file cannot collide, and the
 * seeded tracks carry real PlayEvents — the counts asserted below are the rows
 * this test inserted, not invented numbers.
 */
let app: FastifyInstance | null = null;
let db = false;

const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const PASSWORD = 'Passw0rd!rules';
const ARTIST = `Rule Artist ${stamp}`;
const users: string[] = [];
const tracks: string[] = [];
const playEvents: string[] = [];
const ruleIds: string[] = [];
const playlistIds: string[] = [];

let editor: { id: string; token: string };
let plain: { id: string; token: string };
let alpha = '';
let beta = '';
let gamma = '';

async function makeUser(role: string, label: string) {
  const user = await prisma.user.create({
    data: {
      email: `rule-${label}-${stamp}@jamiomusic.test`,
      displayName: `Rule ${label} ${stamp.slice(-4)}`,
      passwordHash: await hashPassword(PASSWORD),
      role,
    },
    select: { id: true },
  });
  users.push(user.id);
  const { token } = await createSession(user.id);
  return { id: user.id, token };
}

async function makeTrack(slug: string, title: string) {
  const track = await prisma.track.create({
    data: {
      slug: `${slug}-${stamp}`,
      title: `${title} ${stamp}`,
      artistName: ARTIST,
      streamUrl: `/api/v1/media/${slug}-${stamp}`,
      source: 'radiojavan',
      duration: 200,
    },
    select: { id: true },
  });
  tracks.push(track.id);
  return track.id;
}

async function addPlays(trackId: string, count: number) {
  for (let i = 0; i < count; i += 1) {
    const row = await prisma.playEvent.create({ data: { trackId, playedAt: new Date(Date.now() - i * 60_000) }, select: { id: true } });
    playEvents.push(row.id);
  }
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

function createRule(token: string, payload: unknown) {
  return app!.inject({
    method: 'POST',
    url: '/api/v1/admin/playlist-rules',
    headers: auth(token),
    payload: payload as Record<string, unknown>,
  });
}

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;

  editor = await makeUser('editor', 'editor');
  plain = await makeUser('user', 'plain');
  alpha = await makeTrack('rule-alpha', 'Alpha');
  beta = await makeTrack('rule-beta', 'Beta');
  gamma = await makeTrack('rule-gamma', 'Gamma');
  // Alpha 3 plays, Beta 1, Gamma none — the ordering asserted below.
  await addPlays(alpha, 3);
  await addPlays(beta, 1);
});

after(async () => {
  if (!db || !app) return;
  await prisma.playlistRule.deleteMany({ where: { id: { in: ruleIds } } }).catch(() => undefined);
  await prisma.playlistItem.deleteMany({ where: { playlistId: { in: playlistIds } } }).catch(() => undefined);
  await prisma.playlist.deleteMany({ where: { id: { in: playlistIds } } }).catch(() => undefined);
  await prisma.playEvent.deleteMany({ where: { id: { in: playEvents } } }).catch(() => undefined);
  await prisma.track.deleteMany({ where: { id: { in: tracks } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('creating, listing, patching and deleting a rule', async () => {
  const created = await createRule(editor.token, {
    name: `Rule one ${stamp}`,
    rule: { source: 'radiojavan', artistName: ARTIST, limit: 10 },
  });
  assert.equal(created.statusCode, 200, created.body);
  const rule = (created.json() as { rule: { id: string; name: string; schedule: string; enabled: boolean; rule: unknown } }).rule;
  ruleIds.push(rule.id);
  assert.equal(rule.schedule, 'daily', 'default schedule');
  assert.equal(rule.enabled, true);

  const listed = await app!.inject({ method: 'GET', url: '/api/v1/admin/playlist-rules', headers: auth(editor.token) });
  assert.equal(listed.statusCode, 200, listed.body);
  const rules = (listed.json() as { rules: Array<{ id: string; name: string }> }).rules;
  assert.ok(rules.some((r) => r.id === rule.id));

  const patched = await app!.inject({
    method: 'PATCH',
    url: `/api/v1/admin/playlist-rules/${rule.id}`,
    headers: auth(editor.token),
    payload: { name: `Rule one renamed ${stamp}`, schedule: 'weekly', enabled: false },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  const after = (patched.json() as { rule: { name: string; schedule: string; enabled: boolean } }).rule;
  assert.equal(after.name, `Rule one renamed ${stamp}`);
  assert.equal(after.schedule, 'weekly');
  assert.equal(after.enabled, false);

  const empty = await app!.inject({
    method: 'PATCH',
    url: `/api/v1/admin/playlist-rules/${rule.id}`,
    headers: auth(editor.token),
    payload: {},
  });
  assert.equal(empty.statusCode, 400, 'an empty PATCH is refused');

  const removed = await app!.inject({ method: 'DELETE', url: `/api/v1/admin/playlist-rules/${rule.id}`, headers: auth(editor.token) });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.deepEqual(removed.json(), { ok: true });

  const again = await app!.inject({ method: 'DELETE', url: `/api/v1/admin/playlist-rules/${rule.id}`, headers: auth(editor.token) });
  assert.equal(again.statusCode, 404);
});

withDb('rule admin routes refuse anonymous callers and plain users', async () => {
  const anonymous = await app!.inject({ method: 'GET', url: '/api/v1/admin/playlist-rules' });
  assert.equal(anonymous.statusCode, 403);

  const plainUser = await createRule(plain.token, { name: `Nope ${stamp}`, rule: { artistName: ARTIST, limit: 5 } });
  assert.equal(plainUser.statusCode, 403, plainUser.body);
});

withDb('a rule with an unknown key answers 400 and stores nothing', async () => {
  const res = await createRule(editor.token, { name: `Typo ${stamp}`, rule: { artist: ARTIST, limit: 5 } });
  assert.equal(res.statusCode, 400, res.body);
  assert.match((res.json() as { error: string }).error, /unknown key/i);
  assert.equal(await prisma.playlistRule.count({ where: { name: `Typo ${stamp}` } }), 0);

  const badSchedule = await createRule(editor.token, { name: `Bad sched ${stamp}`, rule: { artistName: ARTIST, limit: 5 }, schedule: 'hourly' });
  assert.equal(badSchedule.statusCode, 400, badSchedule.body);
});

withDb('running a rule builds one public auto playlist in play-count order', async () => {
  const created = await createRule(editor.token, {
    name: `Top of ${stamp}`,
    rule: { source: 'radiojavan', artistName: ARTIST, minPlays: 1, limit: 10, sort: 'plays' },
    schedule: 'manual',
  });
  assert.equal(created.statusCode, 200, created.body);
  const ruleId = (created.json() as { rule: { id: string } }).rule.id;
  ruleIds.push(ruleId);

  const run = await app!.inject({ method: 'POST', url: `/api/v1/admin/playlist-rules/${ruleId}/run`, headers: auth(editor.token) });
  assert.equal(run.statusCode, 200, run.body);
  const result = run.json() as { playlistId: string; tracks: number };
  playlistIds.push(result.playlistId);
  assert.equal(result.tracks, 2, 'Gamma has no plays, so minPlays: 1 excludes it');
  assert.equal(await prisma.playEvent.count({ where: { trackId: gamma } }), 0);

  const playlist = await prisma.playlist.findUniqueOrThrow({
    where: { id: result.playlistId },
    include: { items: { orderBy: { position: 'asc' }, select: { position: true, trackId: true } } },
  });
  assert.equal(playlist.title, `Top of ${stamp}`);
  assert.equal(playlist.isAuto, true);
  assert.equal(playlist.autoKind, ruleAutoKind(ruleId));
  assert.equal(playlist.isPublic, true);
  assert.equal(playlist.ownerId, editor.id);
  assert.deepEqual(playlist.items, [
    { position: 0, trackId: alpha },
    { position: 1, trackId: beta },
  ]);

  const stored = await prisma.playlistRule.findUniqueOrThrow({ where: { id: ruleId }, select: { lastRunAt: true } });
  assert.ok(stored.lastRunAt instanceof Date, 'lastRunAt is recorded');

  // A second run reuses the playlist id and does not double the items.
  const second = await app!.inject({ method: 'POST', url: `/api/v1/admin/playlist-rules/${ruleId}/run`, headers: auth(editor.token) });
  assert.equal(second.statusCode, 200, second.body);
  assert.equal((second.json() as { playlistId: string }).playlistId, result.playlistId);
  assert.equal(await prisma.playlistItem.count({ where: { playlistId: result.playlistId } }), 2);
  assert.equal(await prisma.playlist.count({ where: { isAuto: true, autoKind: ruleAutoKind(ruleId) } }), 1);
});

withDb('an empty result leaves an empty, explained playlist instead of crashing', async () => {
  const created = await createRule(editor.token, {
    name: `Nobody ${stamp}`,
    rule: { artistName: `No Such Artist ${stamp}`, limit: 5 },
    schedule: 'manual',
  });
  assert.equal(created.statusCode, 200, created.body);
  const ruleId = (created.json() as { rule: { id: string } }).rule.id;
  ruleIds.push(ruleId);

  const run = await app!.inject({ method: 'POST', url: `/api/v1/admin/playlist-rules/${ruleId}/run`, headers: auth(editor.token) });
  assert.equal(run.statusCode, 200, run.body);
  const result = run.json() as { playlistId: string; tracks: number };
  playlistIds.push(result.playlistId);
  assert.equal(result.tracks, 0);

  const playlist = await prisma.playlist.findUniqueOrThrow({ where: { id: result.playlistId }, include: { items: true } });
  assert.equal(playlist.isAuto, true);
  assert.equal(playlist.items.length, 0);
  assert.match(playlist.description ?? '', /no tracks/i, 'the empty state is documented on the row');

  const missing = await app!.inject({ method: 'POST', url: '/api/v1/admin/playlist-rules/no-such-rule/run', headers: auth(editor.token) });
  assert.equal(missing.statusCode, 404);
});

withDb('the sweep runs due rules only: daily after 20h, weekly after 6d, manual never', async () => {
  const now = new Date();
  const manual = await prisma.playlistRule.create({
    data: {
      name: `Manual ${stamp}`,
      ownerId: editor.id,
      rule: { artistName: ARTIST, limit: 5 } as unknown as Prisma.InputJsonValue,
      schedule: 'manual',
      lastRunAt: null,
    },
    select: { id: true },
  });
  const staleDaily = await prisma.playlistRule.create({
    data: {
      name: `Stale daily ${stamp}`,
      ownerId: editor.id,
      rule: { artistName: ARTIST, limit: 5 } as unknown as Prisma.InputJsonValue,
      schedule: 'daily',
      lastRunAt: new Date(now.getTime() - 21 * 3_600_000),
    },
    select: { id: true },
  });
  const freshWeekly = await prisma.playlistRule.create({
    data: {
      name: `Fresh weekly ${stamp}`,
      ownerId: editor.id,
      rule: { artistName: ARTIST, limit: 5 } as unknown as Prisma.InputJsonValue,
      schedule: 'weekly',
      lastRunAt: new Date(now.getTime() - 24 * 3_600_000),
    },
    select: { id: true },
  });
  ruleIds.push(manual.id, staleDaily.id, freshWeekly.id);

  const ran = await runDuePlaylistRules(now);
  assert.ok(ran >= 1, 'the stale daily rule ran');

  const [manualAfter, dailyAfter, weeklyAfter] = await Promise.all([
    prisma.playlistRule.findUniqueOrThrow({ where: { id: manual.id }, select: { lastRunAt: true } }),
    prisma.playlistRule.findUniqueOrThrow({ where: { id: staleDaily.id }, select: { lastRunAt: true } }),
    prisma.playlistRule.findUniqueOrThrow({ where: { id: freshWeekly.id }, select: { lastRunAt: true } }),
  ]);
  assert.equal(manualAfter.lastRunAt, null, 'manual rules are never swept');
  assert.ok(dailyAfter.lastRunAt && dailyAfter.lastRunAt.getTime() > now.getTime() - 60_000, 'the daily rule re-ran');
  assert.equal(weeklyAfter.lastRunAt?.getTime(), now.getTime() - 24 * 3_600_000, 'a weekly rule under 6 days old is untouched');

  const dailyPlaylist = await prisma.playlist.findFirst({
    where: { isAuto: true, autoKind: ruleAutoKind(staleDaily.id) },
    select: { id: true, isPublic: true },
  });
  assert.ok(dailyPlaylist, 'the sweep produced the rule playlist');
  playlistIds.push(dailyPlaylist.id);
  assert.equal(dailyPlaylist.isPublic, true);
});

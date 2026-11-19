import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { createSession, hashPassword } from './auth';

/**
 * DB-backed tests for /api/v1/tracks/:id/comments. Users are created directly
 * (not through /auth/register) so the 5/min registration limiter is not part of
 * these tests, and every row carries a stamp so a parallel run cannot collide.
 */
let app: FastifyInstance | null = null;
let db = false;

const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const PASSWORD = 'Passw0rd!comments';
const users: string[] = [];
const tracks: string[] = [];

let author: { id: string; token: string };
let editor: { id: string; token: string };
let stranger: { id: string; token: string };
let plainUser: { id: string; token: string };
let trackId = '';
let otherTrackId = '';
let unknownDurationTrackId = '';

async function makeUser(role: string, label: string) {
  const user = await prisma.user.create({
    data: {
      email: `cmt-${label}-${stamp}@jamiomusic.test`,
      displayName: `Comment ${label} ${stamp.slice(-4)}`,
      passwordHash: await hashPassword(PASSWORD),
      role,
    },
    select: { id: true },
  });
  users.push(user.id);
  const { token } = await createSession(user.id);
  return { id: user.id, token };
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function makeTrack(slug: string, title: string, duration: number) {
  const track = await prisma.track.create({
    data: { slug: `${slug}-${stamp}`, title: `${title} ${stamp}`, artistName: `Comments ${stamp}`, streamUrl: `/api/v1/media/${slug}-${stamp}`, duration },
    select: { id: true },
  });
  tracks.push(track.id);
  return track.id;
}

function postComment(track: string, token: string | null, payload: unknown) {
  return app!.inject({
    method: 'POST',
    url: `/api/v1/tracks/${track}/comments`,
    ...(token ? { headers: auth(token) } : {}),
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

  author = await makeUser('user', 'author');
  editor = await makeUser('editor', 'editor');
  stranger = await makeUser('user', 'stranger');
  plainUser = await makeUser('user', 'plain');
  trackId = await makeTrack('cmt-a', 'Comment track A', 180);
  otherTrackId = await makeTrack('cmt-b', 'Comment track B', 240);
  unknownDurationTrackId = await makeTrack('cmt-c', 'Comment track C', 0);
});

after(async () => {
  if (!db || !app) return;
  await prisma.trackComment.deleteMany({ where: { trackId: { in: tracks } } }).catch(() => undefined);
  await prisma.track.deleteMany({ where: { id: { in: tracks } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('a track with no comments answers publicly with an empty list', async () => {
  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${otherTrackId}/comments` });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual((res.json() as { comments: unknown[] }).comments, []);

  const missing = await app!.inject({ method: 'GET', url: '/api/v1/tracks/no-such-track/comments' });
  assert.equal(missing.statusCode, 404);
});

withDb('posting a comment requires a session', async () => {
  const res = await postComment(trackId, null, { atSeconds: 1, body: 'anon' });
  assert.equal(res.statusCode, 401, res.body);
});

withDb('the list is public, timeline-ordered, windowed and capped', async () => {
  const late = await postComment(trackId, author.token, { atSeconds: 150, body: 'outro note' });
  assert.equal(late.statusCode, 200, late.body);
  const early = await postComment(trackId, author.token, { atSeconds: 3, body: 'intro note' });
  assert.equal(early.statusCode, 200, early.body);

  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${trackId}/comments` });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { comments: Array<{ atSeconds: number; body: string; author: { id: string; displayName: string } } & Record<string, unknown>> };
  assert.ok(body.comments.length >= 2);
  const mine = body.comments.filter((c) => c.body === 'intro note' || c.body === 'outro note');
  assert.deepEqual(mine.map((c) => c.atSeconds), [3, 150], 'ascending by atSeconds');
  for (const comment of body.comments) {
    assert.deepEqual(Object.keys(comment).sort(), ['atSeconds', 'author', 'body', 'createdAt', 'id']);
    assert.deepEqual(Object.keys(comment.author).sort(), ['displayName', 'id']);
  }

  const windowed = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${trackId}/comments?from=100&to=179` });
  assert.equal(windowed.statusCode, 200, windowed.body);
  const windowedBody = windowed.json() as { comments: Array<{ atSeconds: number }> };
  assert.ok(windowedBody.comments.length >= 1);
  assert.ok(windowedBody.comments.every((c) => c.atSeconds >= 100 && c.atSeconds <= 179));

  const bounded = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${trackId}/comments?limit=1` });
  assert.equal((bounded.json() as { comments: unknown[] }).comments.length, 1);

  const huge = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${trackId}/comments?limit=9999` });
  assert.ok((huge.json() as { comments: unknown[] }).comments.length <= 200);

  const bad = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${trackId}/comments?from=abc` });
  assert.equal(bad.statusCode, 400, bad.body);
});

withDb('empty, oversized and badly-timed bodies answer 400', async () => {
  const cases: Array<[unknown, RegExp]> = [
    [{ atSeconds: 5, body: '   ' }, /empty/],
    [{ atSeconds: 5, body: 'x'.repeat(301) }, /300/],
    [{ atSeconds: -1, body: 'negative' }, /negative/],
    [{ atSeconds: 1.5, body: 'fractional' }, /whole number/],
    [{ atSeconds: 5 }, /must be text/],
  ];
  for (const [payload, pattern] of cases) {
    const res = await postComment(trackId, plainUser.token, payload);
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    assert.match((res.json() as { error: string }).error, pattern);
  }
  // Nothing was stored by the rejected attempts.
  const count = await prisma.trackComment.count({ where: { trackId, userId: plainUser.id } });
  assert.equal(count, 0);
});

withDb('atSeconds is clamped to the track duration', async () => {
  const res = await postComment(trackId, author.token, { atSeconds: 9_999, body: 'clamped note' });
  assert.equal(res.statusCode, 200, res.body);
  const comment = (res.json() as { comment: { atSeconds: number; body: string } }).comment;
  assert.equal(comment.atSeconds, 180);
  assert.equal(comment.body, 'clamped note');

  // duration 0 = unmeasured, so a plausible timestamp is kept as-is.
  const unknown = await postComment(unknownDurationTrackId, author.token, { atSeconds: 5_000, body: 'unknown duration' });
  assert.equal(unknown.statusCode, 200, unknown.body);
  assert.equal((unknown.json() as { comment: { atSeconds: number } }).comment.atSeconds, 5_000);
});

withDb('the author can delete their own comment', async () => {
  const created = await postComment(trackId, author.token, { atSeconds: 30, body: 'delete me' });
  const commentId = (created.json() as { comment: { id: string } }).comment.id;
  const res = await app!.inject({
    method: 'DELETE',
    url: `/api/v1/tracks/${trackId}/comments/${commentId}`,
    headers: auth(author.token),
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { deleted: true });
  assert.equal(await prisma.trackComment.count({ where: { id: commentId } }), 0);
});

withDb('an editor with tracks:write can moderate someone else\'s comment', async () => {
  const created = await postComment(trackId, author.token, { atSeconds: 31, body: 'moderate me' });
  const commentId = (created.json() as { comment: { id: string } }).comment.id;
  const res = await app!.inject({
    method: 'DELETE',
    url: `/api/v1/tracks/${trackId}/comments/${commentId}`,
    headers: auth(editor.token),
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(await prisma.trackComment.count({ where: { id: commentId } }), 0);
});

withDb('a stranger gets 403 and a mismatched track gets 404', async () => {
  const created = await postComment(trackId, author.token, { atSeconds: 32, body: 'keep me' });
  const commentId = (created.json() as { comment: { id: string } }).comment.id;

  const forbidden = await app!.inject({
    method: 'DELETE',
    url: `/api/v1/tracks/${trackId}/comments/${commentId}`,
    headers: auth(stranger.token),
  });
  assert.equal(forbidden.statusCode, 403, forbidden.body);
  assert.equal(await prisma.trackComment.count({ where: { id: commentId } }), 1, 'still there');

  // The comment exists, but not on the track the URL names.
  const mismatched = await app!.inject({
    method: 'DELETE',
    url: `/api/v1/tracks/${otherTrackId}/comments/${commentId}`,
    headers: auth(author.token),
  });
  assert.equal(mismatched.statusCode, 404, mismatched.body);

  const anonymous = await app!.inject({ method: 'DELETE', url: `/api/v1/tracks/${trackId}/comments/${commentId}` });
  assert.equal(anonymous.statusCode, 401);
});

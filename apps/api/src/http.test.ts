import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { createSession } from './auth';

/**
 * HTTP-level regression tests — the first ones in this repo that drive real
 * routes through `app.inject()` instead of testing pure helpers. Every case here
 * is a bug that shipped: an anonymous invite-code leak, a private playlist
 * published by the string "false", a 500 with a Prisma stack for a bad id, and
 * a disk path leaking from the public track route.
 *
 * They need a live database (like backup.integration.test.ts) and are skipped
 * without `DATABASE_URL`, so plain `npm test` stays green.
 */
let app: FastifyInstance | null = null;
let db = false;

const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const OWNER = `http-owner-${stamp}@kanzhe.test`;
const OTHER = `http-other-${stamp}@kanzhe.test`;
const PASSWORD = 'Passw0rd!test';
const created: { users: string[]; playlists: string[]; tracks: string[] } = { users: [], playlists: [], tracks: [] };

interface Authed {
  token: string;
  user: { id: string; email: string; role: string };
}

async function register(email: string): Promise<Authed> {
  const res = await app!.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: PASSWORD, displayName: email.split('@')[0] },
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as Authed;
  created.users.push(body.user.id);
  return body;
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

/** One registration shared by the tests that only need "some account" (the register
 *  limiter is 5/min per IP, so every saved registration matters). */
let ownerAuth: Authed | null = null;
async function ensureOwner(): Promise<Authed> {
  if (!ownerAuth) ownerAuth = await register(OWNER);
  return ownerAuth;
}

before(async () => {
  if (!process.env.DATABASE_URL) return;
  // On a fresh database the first registration becomes superadmin when this
  // env var is unset, which would turn the "plain user is denied" assertions
  // into false failures. Pin the bootstrap identity to an unrelated address.
  process.env.ADMIN_BOOTSTRAP_EMAIL = 'bootstrap-not-a-test-account@kanzhe.test';
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;
});

after(async () => {
  if (!db || !app) return;
  // Cascades handle the rest; delete in FK-safe order.
  await prisma.playlistItem.deleteMany({ where: { playlistId: { in: created.playlists } } }).catch(() => undefined);
  await prisma.playlist.deleteMany({ where: { id: { in: created.playlists } } }).catch(() => undefined);
  await prisma.track.deleteMany({ where: { id: { in: created.tracks } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: created.users } } }).catch(() => undefined);
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    // Explicit skip (not a silent pass) so CI shows what did not run.
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('a repeated, bracketed or NUL-bearing query param is not a 500', async () => {
  // Fastify parses ?search=a&search=b into an array and ?search[x]=a into an
  // object; handlers read strings, so this used to crash with
  // "q.search?.trim is not a function" (a 500 any anonymous URL could trigger).
  // A NUL byte reached Postgres and came back as 22021 → 500 for the same reason.
  for (const url of [
    '/api/v1/archive?search=a&search=b',
    '/api/v1/archive?search[x]=a',
    '/api/v1/archive?limit=2&limit=5',
    '/api/v1/archive?search=%00',
    '/api/v1/archive?genre=%00',
  ]) {
    const res = await app!.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 200, `${url} → ${res.statusCode} ${res.body.slice(0, 200)}`);
  }
  // A NUL in a path param is rejected as a bad request, never a server error.
  const param = await app!.inject({ method: 'GET', url: '/api/v1/tracks/%00' });
  assert.ok(param.statusCode < 500, `/api/v1/tracks/%00 → ${param.statusCode}`);
});

withDb('GET /playlists/discover never returns an invite code', async () => {
  const owner = await ensureOwner();
  const create = await app!.inject({
    method: 'POST',
    url: '/api/v1/playlists',
    headers: auth(owner.token),
    payload: { title: `Leak probe ${stamp}`, isPublic: true },
  });
  assert.equal(create.statusCode, 200, create.body);
  const playlistId = (create.json() as { playlist: { id: string } }).playlist.id;
  created.playlists.push(playlistId);

  const invite = await app!.inject({
    method: 'POST',
    url: `/api/v1/playlists/${playlistId}/invite`,
    headers: auth(owner.token),
    payload: {},
  });
  assert.equal(invite.statusCode, 200, invite.body);
  const code = (invite.json() as { inviteCode: string }).inviteCode;
  assert.ok(code.length >= 8);

  // A public playlist only appears in discover once it has an item.
  const track = await prisma.track.create({
    data: {
      slug: `http-probe-${stamp}`,
      title: `Probe ${stamp}`,
      artistName: 'HTTP Test',
      streamUrl: `/api/v1/media/http-probe-${stamp}`,
    },
  });
  created.tracks.push(track.id);
  await app!.inject({
    method: 'POST',
    url: `/api/v1/playlists/${playlistId}/items`,
    headers: auth(owner.token),
    payload: { trackId: track.id },
  });

  const discover = await app!.inject({ method: 'GET', url: '/api/v1/playlists/discover' });
  assert.equal(discover.statusCode, 200);
  const body = discover.json() as { playlists: Array<Record<string, unknown>> };
  for (const pl of body.playlists) {
    assert.equal('inviteCode' in pl, false, 'discover must not expose inviteCode');
    assert.equal('inviteRole' in pl, false, 'discover must not expose inviteRole');
  }
  // …but the code is still real: joining with it works.
  const joiner = await register(OTHER);
  const join = await app!.inject({
    method: 'POST',
    url: '/api/v1/playlists/join',
    headers: auth(joiner.token),
    payload: { code },
  });
  assert.equal(join.statusCode, 200, join.body);
});

withDb('isPublic: "false" stays private', async () => {
  const owner = await ensureOwner();
  const res = await app!.inject({
    method: 'POST',
    url: '/api/v1/playlists',
    headers: auth(owner.token),
    payload: { title: `String false ${stamp}`, isPublic: 'false' },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { playlist: { id: string; isPublic: boolean } };
  created.playlists.push(body.playlist.id);
  assert.equal(body.playlist.isPublic, false, 'Boolean("false") used to publish the list');
});

withDb('adding an unknown track to a playlist answers 404, not a Prisma stack', async () => {
  const owner = await ensureOwner();
  const create = await app!.inject({
    method: 'POST',
    url: '/api/v1/playlists',
    headers: auth(owner.token),
    payload: { title: `Item probe ${stamp}` },
  });
  const playlistId = (create.json() as { playlist: { id: string } }).playlist.id;
  created.playlists.push(playlistId);

  const res = await app!.inject({
    method: 'POST',
    url: `/api/v1/playlists/${playlistId}/items`,
    headers: auth(owner.token),
    payload: { trackId: 'no-such-track' },
  });
  assert.equal(res.statusCode, 404, res.body);
  assert.equal(res.body.includes('prisma'), false, 'the response must not echo a Prisma message');
  assert.equal(res.body.includes('routes.ts'), false, 'the response must not leak a source path');

  const wrongType = await app!.inject({
    method: 'POST',
    url: `/api/v1/playlists/${playlistId}/items`,
    headers: auth(owner.token),
    payload: { trackId: { evil: true } },
  });
  assert.equal(wrongType.statusCode, 400, wrongType.body);
});

withDb('public track payloads never carry sourceUrl/searchText', async () => {
  const track = await prisma.track.create({
    data: {
      slug: `http-secret-${stamp}`,
      title: `Secret ${stamp}`,
      artistName: 'HTTP Test',
      streamUrl: `/api/v1/media/http-secret-${stamp}`,
      sourceUrl: 'D:\\music\\secret.mp3',
      sourceId: `manual-secret-${stamp}`,
      searchText: 'secret corpus',
    },
  });
  created.tracks.push(track.id);

  const detail = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${track.id}` });
  assert.equal(detail.statusCode, 200);
  const body = detail.json() as { track: Record<string, unknown> };
  for (const key of ['sourceUrl', 'searchText', 'sourceId', 'syncedLyrics']) {
    assert.equal(key in body.track, false, `${key} must not leave the API`);
  }
  assert.equal(typeof body.track.streamUrl, 'string', 'streamUrl is what the player needs');

  const list = await app!.inject({ method: 'GET', url: '/api/v1/tracks' });
  const rows = (list.json() as { tracks: Array<Record<string, unknown>> }).tracks;
  for (const row of rows) assert.equal('sourceUrl' in row, false);
});

withDb('a quarantined track is not readable by id', async () => {
  const track = await prisma.track.create({
    data: {
      slug: `http-hidden-${stamp}`,
      title: `Hidden ${stamp}`,
      artistName: 'HTTP Test',
      streamUrl: `https://example.com/hidden-${stamp}.mp3`,
      sourceId: `manual-hidden-${stamp}`,
      hiddenFromPublic: true,
      hiddenReason: 'quarantine:http-404',
    },
  });
  created.tracks.push(track.id);

  // The slug route and every list already drop it; these two reads answered 200
  // with a streamUrl for the same row, which is what made quarantine porous.
  const detail = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${track.id}` });
  assert.equal(detail.statusCode, 404, detail.body);
  const waveform = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${track.id}/waveform` });
  assert.equal(waveform.statusCode, 404, waveform.body);
});

withDb('changing the password revokes the other sessions', async () => {
  const owner = await register(`http-pw-${stamp}@kanzhe.test`);
  const second = await app!.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: `http-pw-${stamp}@kanzhe.test`, password: PASSWORD },
  });
  assert.equal(second.statusCode, 200, second.body);
  const secondToken = (second.json() as Authed).token;

  const change = await app!.inject({
    method: 'POST',
    url: '/api/v1/auth/password',
    headers: auth(owner.token),
    payload: { currentPassword: PASSWORD, newPassword: 'An0ther!pass' },
  });
  assert.equal(change.statusCode, 200, change.body);

  // The session that asked keeps working…
  const kept = await app!.inject({ method: 'GET', url: '/api/v1/auth/me', headers: auth(owner.token) });
  assert.equal(kept.statusCode, 200);
  // …the other one does not.
  const revoked = await app!.inject({ method: 'GET', url: '/api/v1/auth/me', headers: auth(secondToken) });
  assert.equal(revoked.statusCode, 401);

  const wrong = await app!.inject({
    method: 'POST',
    url: '/api/v1/auth/password',
    headers: auth(owner.token),
    payload: { currentPassword: 'not-the-password', newPassword: 'An0ther!pass2' },
  });
  assert.equal(wrong.statusCode, 401, wrong.body);
});

// ── Phase 4: radio / export / loudness ───────────────────────────────────────
withDb('GET /tracks/:id/radio 404s for an unknown track', async () => {
  const res = await app!.inject({ method: 'GET', url: '/api/v1/tracks/no-such-track/radio' });
  assert.equal(res.statusCode, 404, res.body);
});

withDb('GET /tracks/:id/radio returns a bounded similar set with no server-only fields', async () => {
  const artistName = `Radio Artist ${stamp}`;
  const seedTrack = await prisma.track.create({
    data: {
      slug: `http-radio-seed-${stamp}`,
      title: `Radio Seed ${stamp}`,
      artistName,
      streamUrl: `/api/v1/media/http-radio-seed-${stamp}`,
      sourceUrl: 'D:\\music\\radio.mp3',
      searchText: `radio seed ${stamp} ｜ رادیو ｜ rdsd`,
      // Radio only offers rows with a measured, playable stream.
      hasMeasuredStream: true,
    },
  });
  const sibling = await prisma.track.create({
    data: {
      slug: `http-radio-sibling-${stamp}`,
      title: `Radio Sibling ${stamp}`,
      artistName,
      streamUrl: `/api/v1/media/http-radio-sibling-${stamp}`,
      searchText: `radio sibling ${stamp}`,
      hasMeasuredStream: true,
    },
  });
  created.tracks.push(seedTrack.id, sibling.id);

  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${seedTrack.id}/radio?limit=5` });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { seed: Record<string, unknown>; tracks: Array<Record<string, unknown>> };
  assert.equal(body.seed.id, seedTrack.id);
  assert.ok(body.tracks.some((t) => t.id === sibling.id), 'same-artist sibling must be offered');
  assert.equal(body.tracks.some((t) => t.id === seedTrack.id), false, 'the seed is never its own radio');
  assert.ok(body.tracks.length <= 5);
  for (const row of [body.seed, ...body.tracks]) {
    for (const key of ['sourceUrl', 'searchText', 'syncedLyrics']) {
      assert.equal(key in row, false, `${key} must not leave the radio payload`);
    }
  }
  // limit is validated by the route schema instead of silently truncating.
  const tooBig = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${seedTrack.id}/radio?limit=999` });
  assert.equal(tooBig.statusCode, 400, tooBig.body);
});

withDb('GET /me/export needs a session and hands back an attachment without secrets', async () => {
  const anonymous = await app!.inject({ method: 'GET', url: '/api/v1/me/export' });
  assert.equal(anonymous.statusCode, 401);

  const owner = await ensureOwner();
  // Seed one of each section so the document proves the joins, not just the keys.
  const track = await prisma.track.create({
    data: {
      slug: `http-export-${stamp}`,
      title: `Export ${stamp}`,
      artistName: 'HTTP Export',
      albumTitle: 'Export Album',
      streamUrl: `/api/v1/media/http-export-${stamp}`,
      sourceUrl: 'D:\\music\\export.mp3',
    },
  });
  created.tracks.push(track.id);
  const playlist = await app!.inject({
    method: 'POST',
    url: '/api/v1/playlists',
    headers: auth(owner.token),
    payload: { title: `Export list ${stamp}` },
  });
  const playlistId = (playlist.json() as { playlist: { id: string } }).playlist.id;
  created.playlists.push(playlistId);
  await app!.inject({
    method: 'POST',
    url: `/api/v1/playlists/${playlistId}/items`,
    headers: auth(owner.token),
    payload: { trackId: track.id },
  });
  await app!.inject({
    method: 'POST',
    url: `/api/v1/tracks/${track.id}/plays`,
    headers: auth(owner.token),
    payload: {},
  });

  const res = await app!.inject({ method: 'GET', url: '/api/v1/me/export', headers: auth(owner.token) });
  assert.equal(res.statusCode, 200, res.body);
  assert.match(res.headers['content-disposition'] as string, /^attachment; filename="kanzhe-export-\d{4}-\d{2}-\d{2}\.json"$/);
  const body = res.json() as {
    version: number;
    user: { email: string; createdAt: string };
    playlists: Array<{ title: string; items: Array<{ title: string }> }>;
    history: Array<{ title: string; playedAt: string }>;
    likes: unknown[];
    profiles: unknown[];
  };
  assert.equal(body.version, 1);
  assert.equal(body.user.email, OWNER);
  assert.ok(body.user.createdAt);
  assert.ok(Array.isArray(body.profiles) && Array.isArray(body.likes));
  assert.ok(body.playlists.some((p) => p.title === `Export list ${stamp}` && p.items.some((i) => i.title === track.title)));
  assert.ok(body.history.some((h) => h.title === track.title));

  for (const forbidden of ['passwordHash', 'sessionKey', 'inviteCode', 'streamUrl', 'sourceUrl', 'searchText', 'tokenHash', 'kanzhe_']) {
    assert.equal(res.body.includes(forbidden), false, `${forbidden} leaked into the export`);
  }
});

withDb('PATCH /admin/tracks/:id/gain is ACL-gated, validated and audited', async () => {
  const track = await prisma.track.create({
    data: {
      slug: `http-gain-${stamp}`,
      title: `Gain ${stamp}`,
      artistName: 'HTTP Gain',
      streamUrl: `/api/v1/media/http-gain-${stamp}`,
    },
  });
  created.tracks.push(track.id);

  const plain = await ensureOwner();
  const denied = await app!.inject({
    method: 'PATCH',
    url: `/api/v1/admin/tracks/${track.id}/gain`,
    headers: auth(plain.token),
    payload: { gainDb: -7, peak: 0.9 },
  });
  assert.equal(denied.statusCode, 403, denied.body);

  // A superadmin session created directly: no extra registration (the limiter is
  // 5/min per IP) and no dependence on who happened to register first.
  const admin = await prisma.user.create({
    data: { email: `http-gain-admin-${stamp}@kanzhe.test`, displayName: 'gain admin', passwordHash: 'x:y', role: 'superadmin' },
    select: { id: true },
  });
  created.users.push(admin.id);
  const { token } = await createSession(admin.id);

  const bad = await app!.inject({
    method: 'PATCH',
    url: `/api/v1/admin/tracks/${track.id}/gain`,
    headers: auth(token),
    payload: { gainDb: 31, peak: 0.9 },
  });
  assert.equal(bad.statusCode, 400, bad.body);
  const badPeak = await app!.inject({
    method: 'PATCH',
    url: `/api/v1/admin/tracks/${track.id}/gain`,
    headers: auth(token),
    payload: { gainDb: -7, peak: 0 },
  });
  assert.equal(badPeak.statusCode, 400, badPeak.body);

  const ok = await app!.inject({
    method: 'PATCH',
    url: `/api/v1/admin/tracks/${track.id}/gain`,
    headers: auth(token),
    payload: { gainDb: -7.5, peak: 0.98 },
  });
  assert.equal(ok.statusCode, 200, ok.body);
  const updated = (ok.json() as { track: { gainDb: number; peak: number } }).track;
  assert.equal(updated.gainDb, -7.5);
  assert.equal(updated.peak, 0.98);
  assert.equal('sourceUrl' in (ok.json() as { track: Record<string, unknown> }).track, false);

  // The public payload now carries loudness so a player can normalise.
  const detail = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${track.id}` });
  const detailTrack = (detail.json() as { track: Record<string, unknown> }).track;
  assert.equal(detailTrack.gainDb, -7.5);
  assert.equal(detailTrack.peak, 0.98);

  const audit = await prisma.auditLog.findFirst({ where: { action: 'track.gain', targetId: track.id }, orderBy: { createdAt: 'desc' } });
  assert.ok(audit, 'a gain change must be audited');
  assert.equal((audit!.before as { gainDb: number | null }).gainDb, null);
  assert.equal((audit!.after as { gainDb: number | null }).gainDb, -7.5);

  const missing = await app!.inject({
    method: 'PATCH',
    url: '/api/v1/admin/tracks/no-such-track/gain',
    headers: auth(token),
    payload: { gainDb: 1, peak: 0.5 },
  });
  assert.equal(missing.statusCode, 404, missing.body);
});

withDb('POST /admin/tracks/:id/measure-loudness refuses what ffmpeg must not read', async () => {
  const track = await prisma.track.create({
    data: {
      slug: `http-measure-${stamp}`,
      title: `Measure ${stamp}`,
      artistName: 'HTTP Measure',
      // Served by this API: ffmpeg would have to call back into us, so the route
      // must refuse it instead of inventing a hostname.
      streamUrl: `/api/v1/media/http-measure-${stamp}`,
      sourceUrl: 'D:\\music\\outside-the-import-root.mp3',
    },
  });
  created.tracks.push(track.id);

  const plain = await ensureOwner();
  const denied = await app!.inject({
    method: 'POST',
    url: `/api/v1/admin/tracks/${track.id}/measure-loudness`,
    headers: auth(plain.token),
  });
  assert.equal(denied.statusCode, 403, denied.body);

  const admin = await prisma.user.create({
    data: { email: `http-measure-admin-${stamp}@kanzhe.test`, displayName: 'measure admin', passwordHash: 'x:y', role: 'superadmin' },
    select: { id: true },
  });
  created.users.push(admin.id);
  const { token } = await createSession(admin.id);

  // A path outside KANZHE_IMPORT_DIR plus a self-referential stream URL: nothing
  // here is a measurable source, and the row must stay untouched.
  const noSource = await app!.inject({
    method: 'POST',
    url: `/api/v1/admin/tracks/${track.id}/measure-loudness`,
    headers: auth(token),
  });
  assert.equal(noSource.statusCode, 400, noSource.body);
  assert.match((noSource.json() as { error: string }).error, /no measurable audio source/);
  const after = await prisma.track.findUniqueOrThrow({ where: { id: track.id }, select: { gainDb: true, peak: true } });
  assert.equal(after.gainDb, null);
  assert.equal(after.peak, null);

  const missing = await app!.inject({
    method: 'POST',
    url: '/api/v1/admin/tracks/no-such-track/measure-loudness',
    headers: auth(token),
  });
  assert.equal(missing.statusCode, 404, missing.body);
});

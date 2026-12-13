import { test } from 'node:test';
import assert from 'node:assert/strict';
import fastify from 'fastify';
import { prisma } from './db';
import { registerLiveRadioRoutes } from './live-radio';
import { createSession } from './auth';

/**
 * `/api/v1/me/dashboard` built its streak from `toISOString().slice(0, 10)`, i.e. a
 * UTC day. In Tehran (UTC+03:30) that puts every play before 03:30 on the previous
 * day, so a listener who played tonight and last night was reported as a one-day —
 * often zero-day — streak. This walks the real route against the real database,
 * because the bug lived in the join between the two.
 */
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

test('the listening streak counts local calendar days, not UTC days', async (t) => {
  if (!process.env.DATABASE_URL) return t.skip('needs DATABASE_URL');
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    return t.skip('database unreachable');
  }

  const app = fastify();
  await registerLiveRadioRoutes(app);
  await app.ready();

  let userId: string | null = null;
  let trackId: string | null = null;
  try {
    const user = await prisma.user.create({
      data: { email: `streak-${stamp}@test.local`, displayName: 'Streak Test', passwordHash: 'x' },
    });
    userId = user.id;

    const track = await prisma.track.create({
      data: {
        slug: `streak-${stamp}`,
        title: `Streak ${stamp}`,
        artistName: 'Test Artist',
        streamUrl: 'http://127.0.0.1:1/none.mp3',
        source: 'LOCAL',
      },
    });
    trackId = track.id;

    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    await prisma.playEvent.createMany({
      data: [
        // Today, just after local midnight.
        { userId: user.id, trackId: track.id, playedAt: new Date(midnight.getTime() + 30 * 60_000) },
        // Yesterday, just before local midnight: a different local day, but the
        // same UTC day as the play above.
        { userId: user.id, trackId: track.id, playedAt: new Date(midnight.getTime() - 30 * 60_000) },
      ],
    });

    const { token } = await createSession(user.id);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/me/dashboard',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 200, res.body.slice(0, 200));
    assert.equal(res.json().streakDays, 2);
  } finally {
    // The track delete cascades the play events; the user goes last.
    if (trackId) await prisma.track.delete({ where: { id: trackId } }).catch(() => undefined);
    if (userId) await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    await app.close();
  }
});

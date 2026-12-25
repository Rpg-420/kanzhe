import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import {
  bandwidthMeterEnabled,
  bandwidthReport,
  classifyBandwidthRoute,
  flushBandwidth,
  recordBandwidth,
  resetBandwidthBuffer,
  type BandwidthStore,
} from './bandwidth';

test('classifyBandwidthRoute maps the metered paths and ignores the rest', () => {
  assert.equal(classifyBandwidthRoute('/api/v1/stream/t1?variant=v2'), 'stream');
  assert.equal(classifyBandwidthRoute('/api/v1/media/slug'), 'media');
  assert.equal(classifyBandwidthRoute('/api/v1/covers/abc.jpg'), 'covers');
  assert.equal(classifyBandwidthRoute('/downloads/kanzhe-mobile.apk'), 'downloads');
  assert.equal(classifyBandwidthRoute('/api/v1/tracks'), null);
  assert.equal(classifyBandwidthRoute(''), null);
});

test('bandwidthMeterEnabled is off unless MEDIA_BANDWIDTH_METER is set to a truthy value', () => {
  assert.equal(bandwidthMeterEnabled({}), false);
  assert.equal(bandwidthMeterEnabled({ MEDIA_BANDWIDTH_METER: 'false' }), false);
  assert.equal(bandwidthMeterEnabled({ MEDIA_BANDWIDTH_METER: 'false' }), false);
  for (const v of ['1', 'true', 'YES', 'on']) assert.equal(bandwidthMeterEnabled({ MEDIA_BANDWIDTH_METER: v }), true, v);
});

test('recordBandwidth is a no-op when the meter is disabled and ignores non-metered routes', async () => {
  resetBandwidthBuffer();
  recordBandwidth({ url: '/api/v1/stream/t1', bytes: 1000, day: '2099-01-01', env: {} });
  recordBandwidth({ url: '/api/v1/tracks', bytes: 1000, day: '2099-01-01', force: true });
  recordBandwidth({ url: '/api/v1/stream/t1', bytes: 0, day: '2099-01-01', force: true });
  let calls = 0;
  const fake = {
    bandwidthSample: {
      upsert: async () => { calls += 1; return {}; },
    },
  } as unknown as BandwidthStore;
  const res = await flushBandwidth(fake);
  assert.deepEqual(res, { flushed: 0, bytes: 0, requests: 0 });
  assert.equal(calls, 0, 'nothing buffered → no DB writes');
});

let db = false;
const DAY = '2099-01-02';

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  await prisma.bandwidthSample.deleteMany({ where: { day: DAY } });
  resetBandwidthBuffer();
});

after(async () => {
  resetBandwidthBuffer();
  if (db) await prisma.bandwidthSample.deleteMany({ where: { day: DAY } }).catch(() => undefined);
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('flush writes atomic increments and the report aggregates by day and route', async () => {
  resetBandwidthBuffer();
  recordBandwidth({ url: '/api/v1/stream/t1', bytes: 1000, day: DAY, force: true });
  recordBandwidth({ url: '/api/v1/stream/t2', bytes: 500, day: DAY, force: true });
  recordBandwidth({ url: '/api/v1/covers/x.jpg', bytes: 200, day: DAY, force: true });
  recordBandwidth({ url: '/api/v1/tracks', bytes: 9999, day: DAY, force: true });
  const first = await flushBandwidth();
  assert.equal(first.flushed, 2);
  assert.equal(first.bytes, 1700);
  assert.equal(first.requests, 3);

  // A second flush adds to the same rows instead of overwriting them.
  recordBandwidth({ url: '/api/v1/stream/t3', bytes: 300, day: DAY, force: true });
  const second = await flushBandwidth();
  assert.equal(second.flushed, 1);
  const empty = await flushBandwidth();
  assert.deepEqual(empty, { flushed: 0, bytes: 0, requests: 0 });

  const report = await bandwidthReport({ days: 30, now: new Date('2099-01-03T00:00:00Z') });
  const streamRow = report.rows.find((r) => r.day === DAY && r.route === 'stream');
  assert.equal(streamRow?.bytes, 1800);
  assert.equal(streamRow?.requests, 3);
  const coversRow = report.rows.find((r) => r.day === DAY && r.route === 'covers');
  assert.equal(coversRow?.bytes, 200);
  assert.equal(report.rows.some((r) => r.route === 'other'), false);
  assert.equal(report.byRoute[0].route, 'stream');
  assert.ok(report.totals.bytes >= 2000);
  assert.ok(report.totals.requests >= 4);
  assert.equal(report.days, 30);
});

withDb('bandwidthReport excludes days outside the window and clamps days', async () => {
  const old = await bandwidthReport({ days: 90, now: new Date('2000-01-01T00:00:00Z') });
  assert.equal(old.rows.some((r) => r.day === DAY), false, 'future day is outside an old window');
  const clamped = await bandwidthReport({ days: 999, now: new Date('2099-01-03T00:00:00Z') });
  assert.equal(clamped.days, 90);
});

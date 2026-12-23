import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recapMonthWindow, previousMonthKey, recapSentKey, truncateMessage, pushMonthlyRecaps, claimRecapMonth } from './recap-push';
import { prisma } from './db';

test('recapSentKey is stable per month key', () => {
  assert.equal(recapSentKey('2026-11'), 'recap.sent.2026-11');
  assert.notEqual(recapSentKey('2026-11'), recapSentKey('2026-12'));
});

test('truncateMessage keeps short messages and bounds long ones', () => {
  assert.equal(truncateMessage('سلام'), 'سلام');
  const long = 'x'.repeat(5000);
  const clipped = truncateMessage(long, 100);
  assert.equal(clipped.length, 100);
  assert.ok(clipped.endsWith('…'));
});

test('an existing monthly claim wins atomically before any delivery', async () => {
  const previousToken = process.env.TELEGRAM_BOT_TOKEN;
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  const originalFetch = globalThis.fetch;
  const originals = {
    configFindUnique: prisma.config.findUnique,
    configCreate: prisma.config.create,
    linksFindMany: prisma.telegramLink.findMany,
    eventsFindMany: prisma.playEvent.findMany,
  };
  let deliveries = 0;
  Object.assign(prisma.config, {
    findUnique: async () => null,
    create: async () => { throw Object.assign(new Error('claimed'), { code: 'P2002' }); },
  });
  Object.assign(prisma.telegramLink, { findMany: async () => [{ chatId: 'chat-1', userId: 'u1' }] });
  Object.assign(prisma.playEvent, {
    findMany: async () => [{
      userId: 'u1',
      trackId: 'track-1',
      playedAt: new Date('2026-11-15T12:00:00.000Z'),
      track: { title: 'Track', artistName: 'Artist', duration: 180 },
    }],
  });
  globalThis.fetch = async () => {
    deliveries += 1;
    return new Response('{}', { status: 200 });
  };
  try {
    const result = await pushMonthlyRecaps(new Date('2026-11-20T12:00:00.000Z'));
    // November's recap covers the last complete month, October.
    assert.deepEqual(result, { sent: 0, skipped: true, month: '2026-10' });
    assert.equal(deliveries, 0, 'a competing claimant stops all Telegram sends');
  } finally {
    Object.assign(prisma.config, { findUnique: originals.configFindUnique, create: originals.configCreate });
    Object.assign(prisma.telegramLink, { findMany: originals.linksFindMany });
    Object.assign(prisma.playEvent, { findMany: originals.eventsFindMany });
    globalThis.fetch = originalFetch;
    if (previousToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = previousToken;
  }
});

test('a stale sending claim is reclaimed conditionally; a fresh one blocks', async () => {
  const originals = {
    create: prisma.config.create,
    findUnique: prisma.config.findUnique,
    updateMany: prisma.config.updateMany,
  };
  let updates = 0;
  Object.assign(prisma.config, {
    create: async () => { throw Object.assign(new Error('exists'), { code: 'P2002' }); },
    findUnique: async () => ({ value: 'sending:old', updatedAt: new Date('2026-01-01T00:00:00Z') }),
    updateMany: async () => { updates += 1; return { count: 1 }; },
  });
  try {
    const claim = await claimRecapMonth('2026-11', Date.parse('2026-01-01T01:00:00Z'));
    assert.ok(claim?.startsWith('sending:'));
    assert.equal(updates, 1);

    Object.assign(prisma.config, {
      findUnique: async () => ({ value: 'sending:new', updatedAt: new Date('2026-01-01T00:55:00Z') }),
    });
    updates = 0;
    const blocked = await claimRecapMonth('2026-11', Date.parse('2026-01-01T01:00:00Z'));
    assert.equal(blocked, null);
    assert.equal(updates, 0);
  } finally {
    Object.assign(prisma.config, originals);
  }
});

test('recapMonthWindow starts at local midnight in Asia/Tehran', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Tehran';
    const localMidnight = new Date(2026, 8, 1, 0, 0, 0);
    const window = recapMonthWindow(localMidnight);
    assert.equal(window.month, '2026-09');
    assert.equal(window.start.getTime(), localMidnight.getTime());
    assert.equal(window.start.toISOString(), '2026-08-31T20:30:00.000Z');
    assert.equal(window.end.toISOString(), '2026-09-30T20:30:00.000Z');
    // The instant 30 minutes after local midnight belongs to September.
    const localJustAfter = new Date(2026, 8, 1, 0, 30);
    const recapped = recapMonthWindow(localJustAfter);
    assert.equal(recapped.month, '2026-09');
    assert.ok(recapped.start.getTime() < localJustAfter.getTime());
    assert.ok(recapped.end.getTime() > localJustAfter.getTime());
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});


test('previousMonthKey crosses the year boundary in Tehran time', () => {
  const prev = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Tehran';
    assert.equal(previousMonthKey(new Date(2026, 0, 1, 0, 30)), '2025-12');
    assert.equal(previousMonthKey(new Date(2026, 11, 31, 23, 59)), '2026-11');
    assert.equal(previousMonthKey(new Date(2026, 9, 15, 12, 0)), '2026-09');
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
});

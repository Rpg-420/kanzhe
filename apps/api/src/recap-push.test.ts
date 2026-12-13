import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recapMonthWindow, recapSentKey, truncateMessage, pushMonthlyRecaps } from './recap-push';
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
  Object.assign(prisma.telegramLink, { findMany: async () => [{ chatId: 'chat-1' }] });
  Object.assign(prisma.playEvent, {
    findMany: async () => [{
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
    assert.deepEqual(result, { sent: 0, skipped: true, month: '2026-11' });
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

test('the recap window follows the local calendar month', () => {
  // Local Sept 1st, 00:30 in Tehran is Aug 31st in UTC. The window used to start
  // at the UTC 1st (03:30 Tehran), so this month's earliest plays fell outside it.
  const justPastMidnight = new Date(2026, 8, 1, 0, 30);
  const window = recapMonthWindow(justPastMidnight);
  assert.equal(window.month, '2026-09');
  assert.equal(window.start.getFullYear(), 2026);
  assert.equal(window.start.getMonth(), 8);
  assert.equal(window.start.getDate(), 1);
  assert.equal(window.start.getHours(), 0);
  assert.equal(window.end.getMonth(), 9);
  assert.equal(window.end.getDate(), 1);
  assert.ok(window.start.getTime() < justPastMidnight.getTime());
  // The window is half-open: the 1st of next month belongs to the next recap.
  assert.ok(window.end.getTime() > justPastMidnight.getTime());
  // A year boundary rolls over correctly (Dey 1405 → Farvardin 1406).
  const jan = recapMonthWindow(new Date(2026, 0, 15, 10, 0));
  assert.equal(jan.month, '2026-01');
  assert.equal(jan.end.getFullYear(), 2026);
  assert.equal(jan.end.getMonth(), 1);
});

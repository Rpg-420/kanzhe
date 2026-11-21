import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recapSentKey, truncateMessage, pushMonthlyRecaps } from './recap-push';
import { prisma } from './db';

test('recapSentKey is stable per UTC month', () => {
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

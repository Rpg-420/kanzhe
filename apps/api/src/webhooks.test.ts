import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type { Prisma, Webhook, WebhookDelivery } from '@prisma/client';
import {
  WEBHOOK_DLQ_WHERE,
  WEBHOOK_EVENTS,
  normalizeWebhookEvents,
  registerWebhookRoutes,
  type WebhookReadDb,
} from './webhooks';
import { MAX_DELIVERY_ATTEMPTS } from './retry';

const hook = (): Webhook => ({
  id: 'h1',
  url: 'https://example.test/hook',
  secret: 's3cret',
  events: ['ingest.completed'],
  enabled: true,
  lastStatus: null,
  lastDeliveryAt: null,
  createdAt: new Date(0),
} as unknown as Webhook);

const delivery = (): WebhookDelivery & { webhook: { url: string } } => ({
  id: 'd1',
  webhookId: 'h1',
  event: 'ingest.completed',
  payload: {},
  status: 'FAILED',
  attempts: MAX_DELIVERY_ATTEMPTS,
  responseStatus: 500,
  error: 'HTTP 500',
  nextAttemptAt: null,
  deliveredAt: null,
  createdAt: new Date(1),
  webhook: { url: 'https://example.test/hook' },
} as unknown as WebhookDelivery & { webhook: { url: string } });

function fakeDb(overrides: Partial<WebhookReadDb> = {}): WebhookReadDb {
  return {
    async webhookFindMany() { return []; },
    async deliveryCount() { return 0; },
    async deliveryFindMany() { return []; },
    ...overrides,
  };
}

test('an explicitly empty event subscription stays empty instead of meaning all events', () => {
  assert.deepEqual(normalizeWebhookEvents(undefined), WEBHOOK_EVENTS);
  assert.deepEqual(normalizeWebhookEvents([]), []);
  assert.deepEqual(normalizeWebhookEvents(['ingest.completed', 'unknown']), ['ingest.completed']);
  assert.deepEqual(normalizeWebhookEvents(['unknown']), []);
});

test('the DLQ predicate means FAILED with exhausted attempts', () => {
  assert.deepEqual(WEBHOOK_DLQ_WHERE, {
    status: 'FAILED',
    attempts: { gte: MAX_DELIVERY_ATTEMPTS },
  });
});

test('GET /api/v1/admin/webhooks counts exhausted deliveries and masks the secret', async (t) => {
  let countWhere: Prisma.WebhookDeliveryWhereInput | undefined;
  const app: FastifyInstance = Fastify();
  await registerWebhookRoutes(app, {
    authorizeRead: async () => true,
    db: fakeDb({
      async webhookFindMany() { return [hook()]; },
      async deliveryCount(args) { countWhere = args.where; return 3; },
    }),
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/webhooks' });
  assert.equal(res.statusCode, 200);
  const body = res.json() as {
    failedDeliveries: number;
    maxAttempts: number;
    webhooks: Array<Record<string, unknown> & { hasSecret: boolean }>;
  };
  assert.equal(body.failedDeliveries, 3);
  assert.equal(body.maxAttempts, MAX_DELIVERY_ATTEMPTS);
  assert.deepEqual(countWhere, WEBHOOK_DLQ_WHERE);
  assert.equal(body.webhooks[0].secret, undefined);
  assert.equal(body.webhooks[0].hasSecret, true);
});

test('GET /api/v1/admin/webhooks/deliveries/dead filters exhausted attempts and bounds the page', async (t) => {
  let seenArgs: Prisma.WebhookDeliveryFindManyArgs | undefined;
  const app: FastifyInstance = Fastify();
  await registerWebhookRoutes(app, {
    authorizeRead: async () => true,
    db: fakeDb({
      async deliveryFindMany(args) { seenArgs = args; return [delivery()]; },
    }),
  });
  t.after(() => app.close());

  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/admin/webhooks/deliveries/dead?limit=12.9',
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seenArgs?.where, WEBHOOK_DLQ_WHERE);
  assert.equal(seenArgs?.take, 12, 'fractional page sizes are floored before Prisma');
  const body = res.json() as { deliveries: unknown[]; maxAttempts: number };
  assert.equal(body.deliveries.length, 1);
  assert.equal(body.maxAttempts, MAX_DELIVERY_ATTEMPTS);
});

test('webhook read routes are 403 without permission and never read the DB', async (t) => {
  const boom = fakeDb({
    async webhookFindMany() { throw new Error('DB must not be touched'); },
    async deliveryCount() { throw new Error('DB must not be touched'); },
    async deliveryFindMany() { throw new Error('DB must not be touched'); },
  });
  const app: FastifyInstance = Fastify();
  await registerWebhookRoutes(app, { db: boom });
  t.after(() => app.close());

  for (const url of ['/api/v1/admin/webhooks', '/api/v1/admin/webhooks/deliveries/dead']) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 403, url);
    assert.deepEqual(res.json(), { error: 'unauthorized' });
  }
});

test('webhook read routes answer 503 when the DB fails', async (t) => {
  const broken = fakeDb({
    async webhookFindMany() { throw new Error('db down'); },
    async deliveryCount() { throw new Error('db down'); },
    async deliveryFindMany() { throw new Error('db down'); },
  });
  const app: FastifyInstance = Fastify();
  await registerWebhookRoutes(app, { authorizeRead: async () => true, db: broken });
  t.after(() => app.close());

  for (const url of ['/api/v1/admin/webhooks', '/api/v1/admin/webhooks/deliveries/dead']) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 503, url);
    assert.deepEqual(res.json(), { error: 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.' });
  }
});

import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma, Webhook, WebhookDelivery } from '@prisma/client';
import { prisma } from './db';
import { auditFromReq, paginationLimit } from './audit';
import { requirePermission } from './acl';
import { backoffFor, MAX_DELIVERY_ATTEMPTS } from './retry';
import { assertPublicUrl, UnsafeUrlError } from './lib/url-guard';
import { safeFetch } from './lib/safe-fetch';
import { openSecretSafe, sealSecret } from './lib/secrets';

/**
 * Outbound webhooks — bots subscribe once instead of polling the ingest ledger.
 *
 * Delivery never blocks an ingest run (callers fire-and-forget) and every
 * attempt is logged as a `WebhookDelivery` row: success, or FAILED with the
 * response/error and a `nextAttemptAt` backoff. Failed deliveries form a
 * dead-letter queue the admin panel can inspect and retry, so an unreachable
 * endpoint is visible and recoverable instead of silent. If a `secret` is set,
 * the body is signed with `X-Kanzhe-Signature: sha256=<hmac>`.
 */
export type WebhookEvent = 'ingest.completed' | 'ingest.partial' | 'ingest.failed' | 'download.fulfilled';
export const WEBHOOK_EVENTS: WebhookEvent[] = ['ingest.completed', 'ingest.partial', 'ingest.failed', 'download.fulfilled'];

export const DB_UNAVAILABLE_ERROR = 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.';

/** Only an omitted subscription defaults to all; an explicit empty list stays empty. */
export function normalizeWebhookEvents(events: unknown): WebhookEvent[] {
  const requested = events === undefined ? WEBHOOK_EVENTS : Array.isArray(events) ? events : [];
  return requested.filter((event): event is WebhookEvent => WEBHOOK_EVENTS.includes(event as WebhookEvent));
}

/**
 * The dead-letter queue is *exhausted* deliveries, not every FAILED row: a
 * delivery still inside its backoff window is expected and will be retried.
 * Shared with the metrics card so the two counts cannot disagree.
 */
export const WEBHOOK_DLQ_WHERE: Prisma.WebhookDeliveryWhereInput = {
  status: 'FAILED',
  attempts: { gte: MAX_DELIVERY_ATTEMPTS },
};

/** Narrow DB seam for the two admin read routes (accepts real query args so
 * tests can assert the DLQ predicate, not a fake that hides it). */
export interface WebhookReadDb {
  webhookFindMany(args: Prisma.WebhookFindManyArgs): Promise<Webhook[]>;
  deliveryCount(args: Prisma.WebhookDeliveryCountArgs): Promise<number>;
  deliveryFindMany(
    args: Prisma.WebhookDeliveryFindManyArgs,
  ): Promise<Array<WebhookDelivery & { webhook: { url: string } }>>;
}

export const prismaWebhookReadDb: WebhookReadDb = {
  webhookFindMany: (args) => prisma.webhook.findMany(args) as Promise<Webhook[]>,
  deliveryCount: (args) => prisma.webhookDelivery.count(args),
  deliveryFindMany: (args) =>
    prisma.webhookDelivery.findMany(args) as Promise<Array<WebhookDelivery & { webhook: { url: string } }>>,
};

export interface WebhookReadRouteOptions {
  /** Test seam only; production always goes through `requirePermission`. */
  authorizeRead?: (req: FastifyRequest) => boolean | Promise<boolean>;
  /** Test seam only; defaults to the real Prisma-backed reads. */
  db?: WebhookReadDb;
}

function sign(secret: string, timestamp: string, body: string): string {
  // `sha256=<hex>` is the format the docs promise and the format receivers
  // (Stripe-style) already parse; a bare hex digest broke every verifier.
  // The signed string is `<timestamp>.<body>` so a captured request cannot be
  // replayed forever — receivers reject a timestamp older than a few minutes.
  return `sha256=${crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

interface DeliveryResult {
  status: number;
  error?: string;
}

async function deliver(url: string, secret: string | null, body: string): Promise<DeliveryResult> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'KanzheRadio-Webhook/1' };
  if (secret) {
    // The stored secret may be sealed (lib/secrets.ts). A row that will not open
    // fails the delivery loudly instead of going out unsigned, because a receiver
    // that requires a signature would otherwise reject it with no explanation.
    const signingKey = openSecretSafe(secret);
    if (!signingKey) return { status: 0, error: 'signing secret unavailable (set KANZHE_SECRET_KEY)' };
    headers['x-kanzhe-signature'] = sign(signingKey, timestamp, body);
    headers['x-kanzhe-timestamp'] = timestamp;
  }
  try {
    const target = await assertPublicUrl(url);
    // Never follow redirects: the next hop has not passed the SSRF guard.
    const res = await safeFetch(target, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(5000) });
    // We only need the status: drain/cancel the body so the socket returns to the
    // shared pinned agent instead of sitting claimed until the body timeout.
    await res.body?.cancel().catch(() => undefined);
    if (res.status >= 300 && res.status < 400) return { status: res.status, error: `unexpected redirect (HTTP ${res.status})` };
    return { status: res.status };
  } catch (err) {
    return { status: 0, error: err instanceof UnsafeUrlError ? err.message : 'network error / timeout' };
  }
}

/** Never expose the signing secret once it is stored. */
function maskWebhook<T extends { secret: string | null }>(hook: T): Omit<T, 'secret'> & { hasSecret: boolean } {
  const { secret, ...rest } = hook;
  return { ...rest, hasSecret: Boolean(secret) };
}

interface HookTarget {
  id: string;
  url: string;
  secret: string | null;
}

/** Perform one delivery attempt and persist its outcome. Returns the HTTP status (0 = network fail). */
async function attempt(deliveryId: string, hook: HookTarget): Promise<number> {
  const d = await prisma.webhookDelivery.findUnique({ where: { id: deliveryId } });
  if (!d) return -1;
  // A delivered row must never be sent again: `retry` on a SUCCESS row replayed a
  // payload the receiver had already processed (and there is no idempotency key).
  if (d.status === 'SUCCESS') return d.responseStatus ?? 200;
  // Count the attempt atomically before the network call so a concurrent tick and
  // an admin click cannot both land on `attempts + 1` and lose one increment.
  const bumped = await prisma.webhookDelivery.update({
    where: { id: deliveryId },
    data: { attempts: { increment: 1 } },
    select: { attempts: true },
  });
  const result = await deliver(hook.url, hook.secret, JSON.stringify(d.payload));
  const status = result.status;
  const attempts = bumped.attempts;
  const ok = status >= 200 && status < 300;
  await prisma.webhookDelivery
    .update({
      where: { id: deliveryId },
      data: {
        status: ok ? 'SUCCESS' : 'FAILED',
        responseStatus: status || null,
        error: ok ? null : (result.error ?? `HTTP ${status}`),
        nextAttemptAt: ok ? null : backoffFor(attempts),
        deliveredAt: ok ? new Date() : null,
      },
    })
    .catch(() => {});
  await prisma.webhook
    .update({ where: { id: hook.id }, data: { lastStatus: status, lastDeliveryAt: new Date() } })
    .catch(() => {});
  return status;
}

/** Fire-and-forget POST to every enabled hook subscribed to `event`; logs each attempt. */
export async function dispatchWebhooks(event: WebhookEvent, data: Record<string, unknown>): Promise<void> {
  let hooks: Array<HookTarget & { events: string[] }>;
  try {
    hooks = await prisma.webhook.findMany({ where: { enabled: true }, select: { id: true, url: true, secret: true, events: true } });
  } catch {
    return; // table missing / DB down — ingest must not fail because of hooks
  }
  const targets = hooks.filter((h) => h.events.includes(event));
  if (targets.length === 0) return;
  const payload = { event, at: new Date().toISOString(), data };
  await Promise.allSettled(
    targets.map(async (h) => {
      let deliveryId: string;
      try {
        const row = await prisma.webhookDelivery.create({
          data: { webhookId: h.id, event, payload: payload as never, status: 'PENDING' },
        });
        deliveryId = row.id;
      } catch {
        return; // delivery table missing — skip logging, don't break ingest
      }
      await attempt(deliveryId, h);
    }),
  );
}

/** Retry a single delivery (admin action). Returns the resulting status (0 fail, -1 missing). */
export async function retryDelivery(id: string): Promise<number> {
  const d = await prisma.webhookDelivery.findUnique({ where: { id }, include: { webhook: true } });
  if (!d) return -1;
  if (d.status === 'SUCCESS') return -2; // already delivered — the route answers 409
  if (d.status !== 'FAILED') return -3; // PENDING/other rows are not retryable
  // Same conditional lease as the scheduler's due sweep: push nextAttemptAt
  // forward only if it still has the value we read. An admin click and a tick
  // racing on one delivery cannot both pass the lease and send it twice.
  const lease = await prisma.webhookDelivery.updateMany({
    where: { id, status: 'FAILED', nextAttemptAt: d.nextAttemptAt },
    data: { nextAttemptAt: new Date(Date.now() + 60_000) },
  });
  if (lease.count === 0) return -3; // another worker claimed it first
  return attempt(id, { id: d.webhook.id, url: d.webhook.url, secret: d.webhook.secret });
}

/**
 * Retry every FAILED delivery that is due and hasn't exhausted its attempts.
 * Called by the background scheduler and on demand from the admin panel.
 *
 * Each row is leased (nextAttemptAt pushed a minute out) with a conditional
 * updateMany, so the scheduler tick and a panel click cannot deliver the same
 * payload twice.
 */
export async function retryDueDeliveries(limit = 25): Promise<number> {
  let due;
  try {
    due = await prisma.webhookDelivery.findMany({
      where: { status: 'FAILED', attempts: { lt: MAX_DELIVERY_ATTEMPTS }, nextAttemptAt: { lte: new Date() } },
      include: { webhook: { select: { id: true, url: true, secret: true, enabled: true } } },
      orderBy: { nextAttemptAt: 'asc' },
      take: limit,
    });
  } catch {
    return 0;
  }
  let retried = 0;
  for (const d of due) {
    if (!d.webhook.enabled) continue;
    const lease = await prisma.webhookDelivery.updateMany({
      where: { id: d.id, status: 'FAILED', nextAttemptAt: d.nextAttemptAt },
      data: { nextAttemptAt: new Date(Date.now() + 60_000) },
    });
    if (lease.count === 0) continue;
    await attempt(d.id, { id: d.webhook.id, url: d.webhook.url, secret: d.webhook.secret });
    retried += 1;
  }
  return retried;
}

/**
 * Re-arm dead-letter rows (attempts exhausted) and retry them once. The plain
 * due sweep deliberately skips exhausted rows, so a DLQ "retry all" button
 * that called it retried nothing.
 */
export async function retryDeadDeliveries(limit = 50): Promise<number> {
  try {
    const dead = await prisma.webhookDelivery.findMany({
      where: WEBHOOK_DLQ_WHERE,
      select: { id: true },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    if (dead.length === 0) return 0;
    await prisma.webhookDelivery.updateMany({
      where: { id: { in: dead.map((d) => d.id) }, status: 'FAILED', attempts: { gte: MAX_DELIVERY_ATTEMPTS } },
      data: { attempts: 0, nextAttemptAt: new Date() },
    });
  } catch {
    return 0;
  }
  return retryDueDeliveries(limit);
}

/**
 * A process that dies between "row created" and "delivered" leaves the row
 * PENDING forever — nothing retried those, so the event was silently lost.
 * Flip anything stale to FAILED (with the normal backoff) so the retry sweep
 * picks it up.
 */
export async function reapStuckDeliveries(olderThanMinutes = 10): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60_000);
  try {
    const res = await prisma.webhookDelivery.updateMany({
      where: { status: 'PENDING', createdAt: { lt: cutoff } },
      data: { status: 'FAILED', error: 'delivery interrupted before it was sent', nextAttemptAt: new Date() },
    });
    return res.count;
  } catch {
    return 0;
  }
}

async function requireAdmin(req: { headers: Record<string, string | string[] | undefined> }) {
  return requirePermission(req, 'webhooks', 'write');
}

export async function registerWebhookRoutes(app: FastifyInstance, options: WebhookReadRouteOptions = {}) {
  const readDb = options.db ?? prismaWebhookReadDb;
  const allowedRead = async (req: FastifyRequest) =>
    options.authorizeRead ? await options.authorizeRead(req) : !!(await requirePermission(req, 'webhooks', 'read'));
  app.get('/api/v1/admin/webhooks', async (req, reply) => {
    if (!(await allowedRead(req))) return reply.code(403).send({ error: 'unauthorized' });
    try {
      const [hooks, failed] = await Promise.all([
        readDb.webhookFindMany({ orderBy: { createdAt: 'desc' } }),
        readDb.deliveryCount({ where: WEBHOOK_DLQ_WHERE }),
      ]);
      return { webhooks: hooks.map(maskWebhook), events: WEBHOOK_EVENTS, failedDeliveries: failed, maxAttempts: MAX_DELIVERY_ATTEMPTS };
    } catch {
      return reply.code(503).send({ error: DB_UNAVAILABLE_ERROR });
    }
  });

  app.post('/api/v1/admin/webhooks', {
    schema: {
      body: {
        type: 'object',
        required: ['url'],
        properties: {
          url: { type: 'string', minLength: 8, maxLength: 2000 },
          secret: { type: 'string', maxLength: 200 },
          events: { type: 'array', items: { type: 'string' }, maxItems: 10 },
        },
      },
    },
  }, async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { url, secret, events } = (req.body ?? {}) as { url?: string; secret?: string; events?: string[] };
    if (!url || !/^https?:\/\//.test(url)) return reply.code(400).send({ error: 'url معتبر (http/https) لازم است' });
    try {
      await assertPublicUrl(url);
    } catch {
      return reply.code(400).send({ error: 'webhook url باید یک آدرس عمومی http(s) باشد (آدرس داخلی/خصوصی مجاز نیست)' });
    }
    const evs = normalizeWebhookEvents(events);
    const webhook = await prisma.webhook.create({
      data: { url: url.trim(), secret: sealSecret(secret?.trim() || null), events: evs },
    });
    await auditFromReq(req, 'webhook.create', { type: 'webhook', id: webhook.id }, undefined, { url: webhook.url, events: webhook.events });
    return { webhook: maskWebhook(webhook) };
  });

  /** Edit a hook: events, URL and secret. Unknown fields were silently ignored before. */
  app.patch('/api/v1/admin/webhooks/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          url: { type: 'string', minLength: 8, maxLength: 2000 },
          secret: { type: 'string', maxLength: 200, nullable: true },
          events: { type: 'array', items: { type: 'string' }, maxItems: 10 },
        },
      },
    },
  }, async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const { events, url, secret } = (req.body ?? {}) as { events?: string[]; url?: string; secret?: string | null };
    const existing = await prisma.webhook.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not found' });
    const data: { events?: string[]; url?: string; secret?: string | null } = {};
    if (events !== undefined) data.events = normalizeWebhookEvents(events);
    if (url !== undefined) {
      if (!/^https?:\/\//.test(url)) return reply.code(400).send({ error: 'url معتبر (http/https) لازم است' });
      try {
        await assertPublicUrl(url);
      } catch {
        return reply.code(400).send({ error: 'webhook url باید یک آدرس عمومی http(s) باشد (آدرس داخلی/خصوصی مجاز نیست)' });
      }
      data.url = url.trim();
    }
    // `secret: null` clears it; a string replaces it; undefined leaves it alone.
    if (secret !== undefined) data.secret = typeof secret === 'string' && secret.trim() ? sealSecret(secret.trim()) : null;
    const webhook = await prisma.webhook.update({ where: { id }, data });
    await auditFromReq(req, 'webhook.update', { type: 'webhook', id }, undefined, {
      events: webhook.events,
      url: webhook.url,
      secretChanged: data.secret !== undefined,
    });
    return { webhook: maskWebhook(webhook) };
  });

  /** The dead-letter queue: FAILED deliveries whose attempts are exhausted. */
  app.get('/api/v1/admin/webhooks/deliveries/dead', async (req, reply) => {
    if (!(await allowedRead(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { limit } = (req.query ?? {}) as { limit?: string };
    const take = paginationLimit(limit, 50, 200);
    try {
      const [deliveries, total] = await Promise.all([
        readDb.deliveryFindMany({
          where: WEBHOOK_DLQ_WHERE,
          include: { webhook: { select: { url: true } } },
          orderBy: { createdAt: 'desc' },
          take,
        }),
        readDb.deliveryCount({ where: WEBHOOK_DLQ_WHERE }),
      ]);
      return { deliveries, total, maxAttempts: MAX_DELIVERY_ATTEMPTS };
    } catch {
      return reply.code(503).send({ error: DB_UNAVAILABLE_ERROR });
    }
  });

  /** Retry all due FAILED deliveries now (same work the scheduler tick does). */
  app.post('/api/v1/admin/webhooks/deliveries/retry-due', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const retried = await retryDueDeliveries(50);
    await auditFromReq(req, 'webhook.retry-due', { type: 'webhook', id: 'bulk' }, undefined, { retried });
    return { retried };
  });

  /** Re-arm the dead-letter queue and retry one round now. */
  app.post('/api/v1/admin/webhooks/deliveries/retry-dead', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const retried = await retryDeadDeliveries(50);
    await auditFromReq(req, 'webhook.retry-dead', { type: 'webhook', id: 'dlq' }, undefined, { retried });
    return { retried };
  });

  /** Retry one delivery by id. */
  app.post('/api/v1/admin/webhooks/deliveries/:id/retry', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const status = await retryDelivery(id);
    if (status === -1) return reply.code(404).send({ error: 'not found' });
    if (status === -2) return reply.code(409).send({ error: 'این تحویل قبلاً موفق بوده و دوباره ارسال نمی‌شود.' });
    if (status === -3) return reply.code(409).send({ error: 'این تحویل همین حالا توسط کار دیگری در حال تلاش مجدد است.' });
    await auditFromReq(req, 'webhook.delivery.retry', { type: 'delivery', id }, undefined, { status });
    return { ok: status >= 200 && status < 300, status };
  });

  /** Delivery history for one hook. */
  app.get('/api/v1/admin/webhooks/:id/deliveries', async (req, reply) => {
    if (!(await requirePermission(req, 'webhooks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const { status, limit } = (req.query ?? {}) as { status?: string; limit?: string };
    const take = paginationLimit(limit, 50, 200);
    const deliveries = await prisma.webhookDelivery.findMany({
      where: { webhookId: id, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
      take,
    });
    return { deliveries, maxAttempts: MAX_DELIVERY_ATTEMPTS };
  });

  /** Send a sample payload now, so an operator can verify the endpoint. */
  app.post('/api/v1/admin/webhooks/:id/test', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const hook = await prisma.webhook.findUnique({ where: { id } });
    if (!hook) return reply.code(404).send({ error: 'not found' });
    const body = JSON.stringify({ event: 'ping', at: new Date().toISOString(), data: { hello: 'kanzhe' } });
    const result = await deliver(hook.url, hook.secret, body);
    const status = result.status;
    await prisma.webhook.update({ where: { id }, data: { lastStatus: status, lastDeliveryAt: new Date() } }).catch(() => {});
    await auditFromReq(req, 'webhook.test', { type: 'webhook', id }, undefined, { status });
    if (status === 0) return reply.code(502).send({ ok: false, status, error: result.error ?? 'delivery failed' });
    return { ok: status >= 200 && status < 300, status, error: result.error };
  });

  /** Rotate the signing secret without recreating the hook (old one stops working). */
  app.post('/api/v1/admin/webhooks/:id/rotate-secret', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const hook = await prisma.webhook.findUnique({ where: { id } });
    if (!hook) return reply.code(404).send({ error: 'not found' });
    const { secret } = (req.body ?? {}) as { secret?: string };
    const next = typeof secret === 'string' && secret.trim() ? secret.trim() : crypto.randomBytes(24).toString('hex');
    await prisma.webhook.update({ where: { id }, data: { secret: sealSecret(next) } });
    await auditFromReq(req, 'webhook.rotate-secret', { type: 'webhook', id }, undefined, { rotated: true });
    // The new secret is returned in the clear exactly once, like an API key; the
    // row keeps only the sealed copy.
    return { ok: true, secret: next };
  });

  app.delete('/api/v1/admin/webhooks/:id', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    await prisma.webhook.deleteMany({ where: { id } });
    await auditFromReq(req, 'webhook.delete', { type: 'webhook', id });
    return { ok: true };
  });
}

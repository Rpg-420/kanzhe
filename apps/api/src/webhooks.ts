import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { auditFromReq } from './audit';

/**
 * Outbound webhooks — bots subscribe once instead of polling the ingest ledger.
 *
 * Delivery is fire-and-forget (never blocks an ingest run) and best-effort: the
 * last status/at is recorded on the row so the admin panel can show whether the
 * endpoint is actually reachable. If a `secret` is set, the body is signed with
 * `X-Jamio-Signature: sha256=<hmac>`.
 */
export type WebhookEvent = 'ingest.completed' | 'download.fulfilled';
export const WEBHOOK_EVENTS: WebhookEvent[] = ['ingest.completed', 'download.fulfilled'];

function sign(secret: string, body: string): string {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

async function deliver(url: string, secret: string | null, body: string): Promise<number> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'JamioMusic-Webhook/1' };
  if (secret) headers['x-jamio-signature'] = sign(secret, body);
  try {
    const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) });
    return res.status;
  } catch {
    return 0; // network failure / timeout
  }
}

/** Fire-and-forget POST to every enabled hook subscribed to `event`. */
export async function dispatchWebhooks(event: WebhookEvent, data: Record<string, unknown>): Promise<void> {
  let hooks: Array<{ id: string; url: string; secret: string | null; events: string[] }>;
  try {
    hooks = await prisma.webhook.findMany({ where: { enabled: true }, select: { id: true, url: true, secret: true, events: true } });
  } catch {
    return; // table missing / DB down — ingest must not fail because of hooks
  }
  const targets = hooks.filter((h) => h.events.includes(event));
  if (targets.length === 0) return;
  const body = JSON.stringify({ event, at: new Date().toISOString(), data });
  await Promise.allSettled(
    targets.map(async (h) => {
      const status = await deliver(h.url, h.secret, body);
      await prisma.webhook.update({ where: { id: h.id }, data: { lastStatus: status, lastDeliveryAt: new Date() } }).catch(() => {});
    }),
  );
}

async function requireAdmin(req: { headers: Record<string, string | string[] | undefined> }) {
  const user = await userFromRequest(req);
  if (!user || !['superadmin', 'editor'].includes(user.role)) return null;
  return user;
}

export async function registerWebhookRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/webhooks', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const webhooks = await prisma.webhook.findMany({ orderBy: { createdAt: 'desc' } });
    return { webhooks, events: WEBHOOK_EVENTS };
  });

  app.post('/api/v1/admin/webhooks', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { url, secret, events } = (req.body ?? {}) as { url?: string; secret?: string; events?: string[] };
    if (!url || !/^https?:\/\//.test(url)) return reply.code(400).send({ error: 'url معتبر (http/https) لازم است' });
    const evs = (events?.length ? events : WEBHOOK_EVENTS).filter((e): e is WebhookEvent => WEBHOOK_EVENTS.includes(e as WebhookEvent));
    const webhook = await prisma.webhook.create({
      data: { url: url.trim(), secret: secret?.trim() || null, events: evs.length ? evs : WEBHOOK_EVENTS },
    });
    await auditFromReq(req, 'webhook.create', { type: 'webhook', id: webhook.id }, undefined, { url: webhook.url, events: webhook.events });
    return { webhook };
  });

  /** Send a sample payload now, so an operator can verify the endpoint. */
  app.post('/api/v1/admin/webhooks/:id/test', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const hook = await prisma.webhook.findUnique({ where: { id } });
    if (!hook) return reply.code(404).send({ error: 'not found' });
    const body = JSON.stringify({ event: 'ping', at: new Date().toISOString(), data: { hello: 'jamio' } });
    const status = await deliver(hook.url, hook.secret, body);
    await prisma.webhook.update({ where: { id }, data: { lastStatus: status, lastDeliveryAt: new Date() } }).catch(() => {});
    await auditFromReq(req, 'webhook.test', { type: 'webhook', id }, undefined, { status });
    if (status === 0) return reply.code(502).send({ ok: false, status, error: 'delivery failed' });
    return { ok: status >= 200 && status < 300, status };
  });

  app.delete('/api/v1/admin/webhooks/:id', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    await prisma.webhook.deleteMany({ where: { id } });
    await auditFromReq(req, 'webhook.delete', { type: 'webhook', id });
    return { ok: true };
  });
}

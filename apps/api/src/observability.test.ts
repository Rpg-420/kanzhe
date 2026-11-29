import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import {
  REQUEST_ID_HEADER,
  isValidRequestId,
  durationMs,
  formatAccessLog,
  redactUrlSecrets,
  requestId,
  registerObservability,
  isValidCounterName,
  labelKey,
  inc,
  snapshot,
  resetMetrics,
  metric,
  registerMetricsRoutes,
} from './observability';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ── pure helpers ──────────────────────────────────────────────────────────

test('isValidRequestId accepts safe tokens and rejects injection / junk', () => {
  assert.equal(isValidRequestId('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isValidRequestId('client-abc_1.2:3'), true);
  assert.equal(isValidRequestId(''), false);
  assert.equal(isValidRequestId('has space'), false);
  assert.equal(isValidRequestId('a\r\nb'), false);
  assert.equal(isValidRequestId('x'.repeat(129)), false);
  assert.equal(isValidRequestId(42), false);
  assert.equal(isValidRequestId(['x']), false);
});

test('durationMs converts hrtime nanoseconds to rounded milliseconds', () => {
  assert.equal(durationMs(0n, 1_500_000n), 1.5);
  assert.equal(durationMs(0n, 1_234_567n), 1.235);
  assert.equal(durationMs(10n, 10n), 0);
});

test('redactUrlSecrets redacts credential parameters without dropping filters', () => {
  assert.equal(
    redactUrlSecrets('/api/v1/admin/users?q=ali&access_token=secret-value&page=2'),
    '/api/v1/admin/users?q=ali&access_token=%5Bredacted%5D&page=2',
  );
  assert.equal(redactUrlSecrets('/api/v1/tracks?q=peace'), '/api/v1/tracks?q=peace');
});

test('formatAccessLog emits only the five whitelisted fields', () => {
  const line = formatAccessLog({ method: 'GET', url: '/x', status: 200, duration: 1.234, requestId: 'abc' });
  assert.equal(line, '{"method":"GET","url":"/x","status":200,"duration":1.234,"requestId":"abc"}');

  // Even if a caller hands the formatter a full request-shaped object, no
  // authorization / cookie material can reach the serialized line.
  const leaky = {
    method: 'GET', url: '/x', status: 200, duration: 0, requestId: 'abc',
    authorization: 'Bearer TOPSECRET',
    cookie: 'session=COOKIETOKEN',
    headers: { authorization: 'Bearer TOPSECRET', cookie: 'session=COOKIETOKEN' },
  };
  const out = formatAccessLog(leaky as Parameters<typeof formatAccessLog>[0]);
  assert.ok(!out.includes('TOPSECRET'));
  assert.ok(!out.includes('COOKIETOKEN'));
  assert.ok(!out.includes('authorization'));
  assert.ok(!out.includes('cookie'));
  assert.deepEqual(Object.keys(JSON.parse(out)).sort(), ['duration', 'method', 'requestId', 'status', 'url']);
});

// ── counter registry ──────────────────────────────────────────────────────

test('isValidCounterName and labelKey are deterministic', () => {
  assert.equal(isValidCounterName('http_requests_total'), true);
  assert.equal(isValidCounterName('_x:9'), true);
  assert.equal(isValidCounterName('9bad'), false);
  assert.equal(isValidCounterName('has space'), false);
  assert.equal(labelKey({ b: '2', a: '1' }), 'a=1,b=2');
  assert.equal(labelKey({ a: '1', b: '2' }), 'a=1,b=2');
  assert.equal(labelKey(), '');
});

test('counter registry aggregates totals and label buckets, snapshot is a copy', () => {
  resetMetrics();
  inc('http_requests_total');
  inc('http_requests_total', { status: '200', method: 'GET' });
  inc('http_requests_total', { method: 'GET', status: '200' });
  inc('http_requests_total', { status: '500' });
  inc('another_total');

  const result = snapshot();
  assert.deepEqual(result.counters.map((c) => c.name), ['another_total', 'http_requests_total']);
  const http = result.counters[1];
  assert.equal(http.total, 4);
  assert.deepEqual(http.byLabel, { '': 1, 'method=GET,status=200': 2, 'status=500': 1 });

  http.total = 999; // mutating the snapshot must not affect the registry
  assert.equal(snapshot().counters[1].total, 4);
});

test('metric(name) records into the same registry via both call forms', () => {
  resetMetrics();
  const m = metric('cache_misses_total');
  m({ region: 'eu' });
  m.inc({ region: 'eu' });
  m();
  assert.deepEqual(snapshot(), {
    counters: [{ name: 'cache_misses_total', total: 3, byLabel: { '': 1, 'region=eu': 2 } }],
  });
});

test('invalid counter names are rejected', () => {
  assert.throws(() => inc(''), TypeError);
  assert.throws(() => inc('bad name'), TypeError);
  assert.throws(() => metric('9bad'), TypeError);
});

test('maintenance counters with dots/hyphens are accepted (scheduler regression)', () => {
  // These are emitted by maintenance.ts on every scheduler tick; a rejected
  // name used to make retention/digest sweeps fail at runtime.
  metric('maintenance.retention').inc({ table: 'playEvent' });
  metric('maintenance.search-digest').inc({ queries: '3' });
  assert.equal(snapshot().counters.find((c) => c.name === 'maintenance.retention')?.total, 1);
  assert.equal(snapshot().counters.find((c) => c.name === 'maintenance.search-digest')?.total, 1);
});

// ── hook integration (real Fastify, no DB) ────────────────────────────────

test('hooks propagate a valid incoming id, expose it, and log one safe line', async (t) => {
  const lines: string[] = [];
  const app: FastifyInstance = Fastify();
  registerObservability(app, { sink: (line) => lines.push(line) });
  app.get('/ping', async (req) => ({ id: requestId(req) }));
  t.after(() => app.close());

  const res = await app.inject({
    method: 'GET',
    url: '/ping',
    headers: {
      [REQUEST_ID_HEADER]: 'client-id-1',
      authorization: 'Bearer TOPSECRET',
      cookie: 'session=COOKIETOKEN',
    },
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers[REQUEST_ID_HEADER], 'client-id-1');
  assert.equal(res.json().id, 'client-id-1');
  assert.equal(lines.length, 1);

  const line = lines[0];
  for (const secret of ['TOPSECRET', 'COOKIETOKEN', 'authorization', 'cookie', 'Bearer']) {
    assert.ok(!line.includes(secret), `log line leaked ${secret}`);
  }
  const rec = JSON.parse(line) as Record<string, unknown>;
  assert.deepEqual(Object.keys(rec).sort(), ['duration', 'method', 'requestId', 'status', 'url']);
  assert.equal(rec.method, 'GET');
  assert.equal(rec.url, '/ping');
  assert.equal(rec.status, 200);
  assert.equal(rec.requestId, 'client-id-1');
  assert.equal(typeof rec.duration, 'number');
});

test('a missing or unsafe request id is generated as a UUID and echoed', async (t) => {
  const lines: string[] = [];
  const app: FastifyInstance = Fastify();
  registerObservability(app, { sink: (line) => lines.push(line) });
  app.post('/x', async () => 'ok');
  t.after(() => app.close());

  const res = await app.inject({
    method: 'POST',
    url: '/x?a=1',
    headers: { [REQUEST_ID_HEADER]: 'unsafe id with spaces' },
  });

  assert.equal(res.statusCode, 200);
  const id = res.headers[REQUEST_ID_HEADER] as string;
  assert.match(id, UUID_RE);
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]) as Record<string, unknown>;
  assert.equal(rec.requestId, id);
  assert.equal(rec.url, '/x?a=1');
  assert.equal(rec.method, 'POST');
  assert.equal(requestId({}), undefined); // no id stored on an unrelated object
});

test('a completely absent header is also generated, and a failing sink cannot break a request', async (t) => {
  const app: FastifyInstance = Fastify();
  // A sink that throws must be swallowed by onSend.
  registerObservability(app, { sink: () => { throw new Error('sink down'); } });
  app.get('/ok', async () => ({ ok: true }));
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/ok' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true });
  assert.match(res.headers[REQUEST_ID_HEADER] as string, UUID_RE);
});

// ── admin metrics route ───────────────────────────────────────────────────

test('GET /api/v1/admin/metrics returns the snapshot for an authorized caller', async (t) => {
  resetMetrics();
  inc('thing_total', { kind: 'a' });
  const app: FastifyInstance = Fastify();
  await registerMetricsRoutes(app, { authorize: async () => true });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/metrics' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    counters: [{ name: 'thing_total', total: 1, byLabel: { 'kind=a': 1 } }],
  });
});

test('GET /api/v1/admin/metrics is 403 for an unauthorized caller', async (t) => {
  const app: FastifyInstance = Fastify();
  await registerMetricsRoutes(app); // real requirePermission; no credentials -> null, no DB hit
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/metrics' });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: 'unauthorized' });
});

/**
 * Self-contained observability for the API: request correlation + structured
 * access logs, and a tiny in-memory counter registry with an admin endpoint.
 *
 * Nothing here talks to the database. The hooks and routes are exported so the
 * bootstrap file can opt in; until it does, importing this module has no effect
 * on the running app. The pure helpers (validation, log formatting, duration,
 * the counter registry) are independently unit-tested without a DB.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from './acl';

// ── request correlation ───────────────────────────────────────────────────

/** The header we read on the way in and echo back on the way out. */
export const REQUEST_ID_HEADER = 'x-request-id';
const MAX_REQUEST_ID_LENGTH = 128;
// A conservative token: printable, unambiguous, and impossible to smuggle a
// CRLF / header injection through. UUIDs and typical proxy ids all match.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:~-]+$/;

/** Pure: only a short, safe token is trusted from a client-supplied header. */
export function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_REQUEST_ID_LENGTH
    && REQUEST_ID_PATTERN.test(value);
}

function headerString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// WeakMaps keep correlation data off the request/reply objects themselves, so
// no Fastify module augmentation is needed and nothing leaks into handlers that
// do not ask for it.
const ids = new WeakMap<object, string>();
const startedAt = new WeakMap<object, bigint>();

/** The correlated id for a request or reply, if the onRequest hook ran. */
export function requestId(target: object): string | undefined {
  return ids.get(target);
}

/** Accept a valid incoming id, otherwise mint one; echo it on the response. */
export async function requestIdOnRequest(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const incoming = headerString(req.headers[REQUEST_ID_HEADER]);
  const id = isValidRequestId(incoming) ? incoming : randomUUID();
  ids.set(req, id);
  ids.set(reply, id);
  startedAt.set(req, process.hrtime.bigint());
  reply.header(REQUEST_ID_HEADER, id);
}

/** Pure conversion from hrtime nanoseconds to milliseconds, 3 decimal places. */
export function durationMs(startNs: bigint, endNs: bigint): number {
  return Math.round((Number(endNs - startNs) / 1e6) * 1000) / 1000;
}

/** Coarse latency bucket label for the histogram-style counter. */
export function latencyBucket(durationMs: number): string {
  for (const bound of [50, 100, 250, 500, 1000, 5000]) {
    if (durationMs <= bound) return `<=${bound}`;
  }
  return '>5000';
}

export interface AccessLogEntry {
  method: string;
  url: string;
  status: number;
  /** Duration in milliseconds. */
  duration: number;
  requestId: string;
}

/**
 * Pure and deliberately allow-listed: only these five fields ever reach the
 * log line. An `authorization` or `cookie` header, or anything else attached to
 * the entry, cannot be serialized into the output.
 */
export function formatAccessLog(entry: AccessLogEntry): string {
  const line = {
    method: entry.method,
    url: entry.url,
    status: entry.status,
    duration: entry.duration,
    requestId: entry.requestId,
  };
  return JSON.stringify(line);
}

export interface ObservabilityOptions {
  /** Receives exactly one JSON line per completed request. Defaults to stdout. */
  sink?: (line: string) => void;
}

const defaultSink: (line: string) => void = (line) => {
  process.stdout.write(`${line}\n`);
};

/** Build the onSend hook with an injected sink (stdout by default). */
const SENSITIVE_QUERY_KEY = /^(?:token|access_token|api_key|apikey|key|secret|password|code|authorization|session|challenge)$/i;

export function redactUrlSecrets(rawUrl: string): string {
  const queryAt = rawUrl.indexOf('?');
  if (queryAt < 0) return rawUrl;
  const path = rawUrl.slice(0, queryAt);
  const params = new URLSearchParams(rawUrl.slice(queryAt + 1));
  let changed = false;
  for (const key of [...params.keys()]) {
    if (!SENSITIVE_QUERY_KEY.test(key)) continue;
    params.set(key, '[redacted]');
    changed = true;
  }
  const query = params.toString();
  return changed ? `${path}?${query}` : rawUrl;
}

export function createAccessLogOnSend(options: ObservabilityOptions = {}) {
  const sink = options.sink ?? defaultSink;
  return async function accessLogOnSend(req: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<unknown> {
    const startNs = startedAt.get(req);
    const entry: AccessLogEntry = {
      method: req.method,
      url: redactUrlSecrets(req.url),
      status: reply.statusCode,
      duration: startNs === undefined ? 0 : durationMs(startNs, process.hrtime.bigint()),
      requestId: ids.get(req) ?? '',
    };
    try {
      // Status classes and coarse latency buckets give the metrics dashboard
      // something actionable; raw per-request timings never leave the log line.
      const statusClass = `${Math.floor(entry.status / 100)}xx`;
      inc('http_requests_total', { method: entry.method, status: statusClass });
      inc('http_request_duration_ms_bucket', { le: latencyBucket(entry.duration) });
      sink(formatAccessLog(entry));
    } catch {
      // A broken sink must never turn a successful request into a 500.
    }
    return payload;
  };
}

/** Register the correlation + structured-logging hook pair on an app. */
export function registerObservability(app: FastifyInstance, options: ObservabilityOptions = {}): void {
  app.addHook('onRequest', requestIdOnRequest);
  app.addHook('onSend', createAccessLogOnSend(options));
}

// ── in-memory counters ────────────────────────────────────────────────────

export type Labels = Record<string, string>;

export interface CounterSnapshotEntry {
  name: string;
  total: number;
  byLabel: Record<string, number>;
}

export interface MetricsSnapshot {
  counters: CounterSnapshotEntry[];
}

// Dots and hyphens are used by the maintenance counters (e.g.
// `maintenance.retention`) and by our own histogram buckets; spaces stay invalid.
const COUNTER_NAME_PATTERN = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;
const counters = new Map<string, { total: number; byLabel: Map<string, number> }>();

export function isValidCounterName(value: unknown): value is string {
  return typeof value === 'string' && COUNTER_NAME_PATTERN.test(value);
}

/** Stable, delimiter-safe label key; keys are sorted so order never matters. */
export function labelKey(labels: Labels = {}): string {
  return Object.keys(labels)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(labels[key]))}`)
    .join(',');
}

/** Increment a counter once, optionally into a label bucket. */
export function inc(name: string, labels?: Labels): void {
  if (!isValidCounterName(name)) throw new TypeError(`invalid counter name: ${String(name)}`);
  let counter = counters.get(name);
  if (!counter) {
    counter = { total: 0, byLabel: new Map<string, number>() };
    counters.set(name, counter);
  }
  const key = labelKey(labels);
  counter.total += 1;
  counter.byLabel.set(key, (counter.byLabel.get(key) ?? 0) + 1);
}

/** Sorted, defensive copy — callers cannot mutate the registry through it. */
export function snapshot(): MetricsSnapshot {
  return {
    counters: [...counters.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, counter]) => ({
        name,
        total: counter.total,
        byLabel: Object.fromEntries([...counter.byLabel.entries()].sort(([a], [b]) => a.localeCompare(b))),
      })),
  };
}

/** Clear the registry (primarily for isolated tests). */
export function resetMetrics(): void {
  counters.clear();
}

export type CounterFn = ((labels?: Labels) => void) & { inc: (labels?: Labels) => void };

/**
 * Named counter for other modules: `metric('plays_total')({ source: 'local' })`
 * or `metric('plays_total').inc()`. Every handle writes to the same registry.
 */
export function metric(name: string): CounterFn {
  if (!isValidCounterName(name)) throw new TypeError(`invalid counter name: ${String(name)}`);
  const fn = ((labels?: Labels) => inc(name, labels)) as CounterFn;
  fn.inc = (labels?: Labels) => inc(name, labels);
  return fn;
}

// ── admin route ───────────────────────────────────────────────────────────

export interface MetricsRouteOptions {
  /** Test seam only; production always goes through `requirePermission`. */
  authorize?: (req: FastifyRequest) => boolean | Promise<boolean>;
}

/** GET /api/v1/admin/metrics — same 403 shape as the rest of the admin surface. */
export async function registerMetricsRoutes(app: FastifyInstance, options: MetricsRouteOptions = {}): Promise<void> {
  app.get('/api/v1/admin/metrics', async (req, reply) => {
    const allowed = options.authorize
      ? await options.authorize(req)
      : !!(await requirePermission(req, 'analytics', 'read'));
    if (!allowed) return reply.code(403).send({ error: 'unauthorized' });
    return snapshot();
  });
}

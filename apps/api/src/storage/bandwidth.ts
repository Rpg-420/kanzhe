/**
 * Bandwidth meter (Phase 5): counts response bytes per day and route group so
 * the admin panel can prove that audio stopped crossing the Iran origin after
 * the Hot bridge (`docs/STORAGE-CDN-PLAN-FA.md` decision 1 / acceptance 6).
 *
 * Recording is cheap (an in-memory map) and gated by MEDIA_BANDWIDTH_METER
 * (off by default). A scheduled `bandwidth.flush` job or the admin endpoint
 * writes the totals into `BandwidthSample` with atomic increments, so multiple
 * API processes add up instead of overwriting each other.
 */
import { prisma } from '../db';

export type BandwidthRoute = 'stream' | 'media' | 'covers' | 'downloads';

type UpsertArgs = Parameters<typeof prisma.bandwidthSample.upsert>[0];
/** The one Prisma method the flush needs (injectable for tests). */
export interface BandwidthStore {
  bandwidthSample: { upsert(args: UpsertArgs): Promise<unknown> };
}

const MAX_BUFFER_KEYS = 500;

export function bandwidthMeterEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(env.MEDIA_BANDWIDTH_METER ?? '').trim().toLowerCase());
}

/** Which counter a URL belongs to; null for routes we do not meter. */
export function classifyBandwidthRoute(url: string): BandwidthRoute | null {
  const path = String(url ?? '').split('?')[0];
  if (path.startsWith('/api/v1/stream')) return 'stream';
  if (path.startsWith('/api/v1/media')) return 'media';
  if (path.startsWith('/api/v1/covers')) return 'covers';
  if (path.startsWith('/downloads')) return 'downloads';
  return null;
}

export function utcDay(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

interface BufferedSample { day: string; route: BandwidthRoute; bytes: number; requests: number }
let buffer = new Map<string, BufferedSample>();

export function resetBandwidthBuffer(): void {
  buffer = new Map();
}

/** Record one response. No-op unless the meter is enabled (or `force` for tests). */
export function recordBandwidth(input: { url: string; bytes: number; day?: string; force?: boolean; env?: NodeJS.ProcessEnv }): void {
  if (!input.force && !bandwidthMeterEnabled(input.env)) return;
  if (!Number.isFinite(input.bytes) || input.bytes <= 0) return;
  const route = classifyBandwidthRoute(input.url);
  if (!route) return;
  const day = input.day ?? utcDay();
  const key = `${day}|${route}`;
  const cur = buffer.get(key);
  if (cur) {
    cur.bytes += Math.round(input.bytes);
    cur.requests += 1;
    return;
  }
  if (buffer.size >= MAX_BUFFER_KEYS) {
    // Bound memory on a pathological day/route explosion: drop the oldest-day keys.
    const first = buffer.keys().next().value;
    if (first) buffer.delete(first);
  }
  buffer.set(key, { day, route, bytes: Math.round(input.bytes), requests: 1 });
}

/** Write buffered counters to the DB with atomic increments. */
export async function flushBandwidth(client: BandwidthStore = prisma): Promise<{ flushed: number; bytes: number; requests: number }> {
  const entries = [...buffer.values()];
  buffer = new Map();
  if (entries.length === 0) return { flushed: 0, bytes: 0, requests: 0 };
  let bytes = 0;
  let requests = 0;
  for (const e of entries) {
    bytes += e.bytes;
    requests += e.requests;
    await client.bandwidthSample.upsert({
      where: { day_route: { day: e.day, route: e.route } },
      update: { bytes: { increment: BigInt(e.bytes) }, requests: { increment: e.requests } },
      create: { day: e.day, route: e.route, bytes: BigInt(e.bytes), requests: e.requests },
    }).catch((err) => {
      // Put the sample back so a DB hiccup does not silently lose the count.
      const key = `${e.day}|${e.route}`;
      const cur = buffer.get(key);
      if (cur) { cur.bytes += e.bytes; cur.requests += e.requests; }
      else buffer.set(key, e);
      throw err;
    });
  }
  return { flushed: entries.length, bytes, requests };
}

export interface BandwidthReport {
  days: number;
  fromDay: string;
  rows: Array<{ day: string; route: string; bytes: number; requests: number }>;
  totals: { bytes: number; requests: number };
  byRoute: Array<{ route: string; bytes: number; requests: number }>;
}

/** Daily rollup for the admin panel; `bytes` is converted to a JS number (safe < 2^53). */
export async function bandwidthReport(opts: { days?: number; now?: Date; client?: typeof prisma } = {}): Promise<BandwidthReport> {
  const client = opts.client ?? prisma;
  const days = Math.max(1, Math.min(Math.round(opts.days ?? 30), 90));
  const now = opts.now ?? new Date();
  const from = new Date(now.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
  const fromDay = utcDay(from);
  const toDay = utcDay(now);
  const rows = await client.bandwidthSample.findMany({
    where: { day: { gte: fromDay, lte: toDay } },
    orderBy: [{ day: 'asc' }, { route: 'asc' }],
  });
  const mapped = rows.map((r) => ({ day: r.day, route: r.route, bytes: Number(r.bytes), requests: r.requests }));
  const totals = mapped.reduce((acc, r) => ({ bytes: acc.bytes + r.bytes, requests: acc.requests + r.requests }), { bytes: 0, requests: 0 });
  const routeMap = new Map<string, { bytes: number; requests: number }>();
  for (const r of mapped) {
    const cur = routeMap.get(r.route) ?? { bytes: 0, requests: 0 };
    cur.bytes += r.bytes;
    cur.requests += r.requests;
    routeMap.set(r.route, cur);
  }
  return {
    days,
    fromDay,
    rows: mapped,
    totals,
    byRoute: [...routeMap.entries()].map(([route, v]) => ({ route, ...v })).sort((a, b) => b.bytes - a.bytes),
  };
}

/**
 * Zero-hit search insights. The tracker in routes.ts records every failed
 * `/tracks?q=` lookup here; this admin view turns the raw log into a ranked
 * "what people wanted but we don't have" list for source prioritisation.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { auditFromReq } from './audit';
import { normalizeFa } from './lib/search-core';

/** Page size for the ranked list. Aggregation is oversampled before normalization. */
export const QUERY_LIMIT = 50;
export const DB_UNAVAILABLE_ERROR = 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.';

export interface AggregatedQueryRow {
  query: string;
  count: number;
  lastAt: Date;
}

export interface RankedQuery {
  query: string;
  count: number;
  lastAt: number;
}

/**
 * Count identical normalised queries, newest hit first on ties. `count` lets
 * callers feed pre-aggregated DB rows (a weight per folded variant) without
 * changing the pure, per-row API.
 */
export function rankQueries(
  queries: readonly { query: string; createdAt: Date | number; count?: number }[],
  limit = QUERY_LIMIT,
): RankedQuery[] {
  const counts = new Map<string, RankedQuery>();
  for (const row of queries) {
    // The search canonical form — the same folding the catalogue uses — not a
    // second `toLowerCase('fa')` copy that drifts on Arabic yeh / ZWNJ / digits.
    const key = normalizeFa(row.query);
    if (!key) continue;
    const entry = counts.get(key) ?? { query: key, count: 0, lastAt: 0 };
    const weight = row.count === undefined ? 1 : Math.max(0, Math.floor(row.count));
    const at = row.createdAt instanceof Date ? row.createdAt.getTime() : row.createdAt;
    entry.count += weight;
    entry.lastAt = Math.max(entry.lastAt, at);
    counts.set(key, entry);
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || a.query.localeCompare(b.query))
    .slice(0, Math.max(1, Math.min(100, limit)))
    .map(({ query, count, lastAt }) => ({ query, count, lastAt }));
}

/**
 * DB side of the insights view: grouping happens in Postgres, so the API reads
 * a bounded oversample of grouped rows instead of dragging raw hits into Node.
 */
export interface SearchInsightsDb {
  aggregateZeroHitQueries(limit: number): Promise<AggregatedQueryRow[]>;
  clearZeroHitQueries(): Promise<number>;
}

export const prismaSearchInsightsDb: SearchInsightsDb = {
  async aggregateZeroHitQueries(limit) {
    const rows = await prisma.$queryRaw<Array<{ query: string; count: number; last_at: Date }>>`
      SELECT MAX(btrim("query")) AS query,
             COUNT(*)::int AS count,
             MAX("createdAt") AS last_at
      FROM "SearchQuery"
      WHERE "resultCount" = 0
      GROUP BY lower(btrim("query"))
      ORDER BY count DESC, last_at DESC
      LIMIT ${limit}
    `;
    return rows.map((row) => ({
      query: row.query,
      count: Number(row.count),
      lastAt: row.last_at instanceof Date ? row.last_at : new Date(row.last_at),
    }));
  },
  async clearZeroHitQueries() {
    // Only the zero-hit log this view displays; never touch successful queries.
    return (await prisma.searchQuery.deleteMany({ where: { resultCount: 0 } })).count;
  },
};

export interface SearchInsightsRouteOptions {
  /** Test seam only; production always goes through `requirePermission`. */
  authorizeRead?: (req: FastifyRequest) => boolean | Promise<boolean>;
  /** Test seam only; production always goes through `requirePermission`. */
  authorizeWrite?: (req: FastifyRequest) => boolean | Promise<boolean>;
  /** Test seam only; defaults to the real Prisma-backed reads. */
  db?: SearchInsightsDb;
  /** Test seam only; defaults to `auditFromReq`. */
  audit?: (
    req: FastifyRequest,
    action: string,
    target?: { type?: string; id?: string },
    before?: unknown,
    after?: unknown,
    meta?: unknown,
  ) => Promise<void>;
}

export async function registerSearchInsightRoutes(
  app: FastifyInstance,
  options: SearchInsightsRouteOptions = {},
) {
  const db = options.db ?? prismaSearchInsightsDb;
  const audit = options.audit ?? auditFromReq;

  app.get('/api/v1/admin/search-queries', async (req, reply) => {
    const allowed = options.authorizeRead
      ? await options.authorizeRead(req)
      : !!(await requirePermission(req, 'analytics', 'read'));
    if (!allowed) return reply.code(403).send({ error: 'unauthorized' });
    try {
      const rows = await db.aggregateZeroHitQueries((QUERY_LIMIT + 1) * QUERY_LIMIT);
      const queries = rankQueries(
        rows.map((row) => ({ query: row.query, createdAt: row.lastAt, count: row.count })),
        QUERY_LIMIT,
      );
      return {
        queries,
        // Folding variants can reduce the final list, so raw oversampling — not
        // the normalized page length — is the evidence that more results exist.
        truncated: rows.length > QUERY_LIMIT,
      };
    } catch {
      return reply.code(503).send({ error: DB_UNAVAILABLE_ERROR });
    }
  });

  app.delete('/api/v1/admin/search-queries', async (req, reply) => {
    const allowed = options.authorizeWrite
      ? await options.authorizeWrite(req)
      : !!(await requirePermission(req, 'analytics', 'write'));
    if (!allowed) return reply.code(403).send({ error: 'unauthorized' });
    try {
      const removed = await db.clearZeroHitQueries();
      await audit(req, 'searchQuery.clear', { type: 'searchQuery', id: 'bulk' }, undefined, undefined, {
        removed,
        scope: 'resultCount=0',
      });
      return { ok: true, removed };
    } catch {
      return reply.code(503).send({ error: DB_UNAVAILABLE_ERROR });
    }
  });
}

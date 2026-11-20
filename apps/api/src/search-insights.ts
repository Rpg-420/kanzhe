/**
 * Zero-hit search insights. The tracker in routes.ts records every failed
 * `/tracks?q=` lookup here; this admin view turns the raw log into a ranked
 * "what people wanted but we don't have" list for source prioritisation.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';

/** Count identical normalised queries, newest hit first on ties. */
export function rankQueries(queries: readonly { query: string; createdAt: Date }[], limit = 50) {
  const counts = new Map<string, { query: string; count: number; lastAt: number }>();
  for (const row of queries) {
    const key = row.query.trim().toLocaleLowerCase('fa');
    if (!key) continue;
    const entry = counts.get(key) ?? { query: key, count: 0, lastAt: 0 };
    entry.count += 1;
    entry.lastAt = Math.max(entry.lastAt, row.createdAt.getTime());
    counts.set(key, entry);
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)
    .slice(0, Math.max(1, Math.min(100, limit)))
    .map(({ query, count, lastAt }) => ({ query, count, lastAt }));
}

export async function registerSearchInsightRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/search-queries', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const rows = await prisma.searchQuery.findMany({
      where: { resultCount: 0 },
      select: { query: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 5000,
    });
    return { queries: rankQueries(rows) };
  });

  app.delete('/api/v1/admin/search-queries', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { count } = await prisma.searchQuery.deleteMany({});
    return { ok: true, removed: count };
  });
}

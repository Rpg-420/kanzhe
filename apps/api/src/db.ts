import { PrismaClient } from '@prisma/client';

/**
 * One client for the whole process. Slow queries are logged as warnings so a
 * dashboard spike can be traced to a query without requiring a restart with a
 * debug flag; errors are still handled by Fastify's central error handler.
 */
const SLOW_QUERY_MS = Number(process.env.KANZHE_SLOW_QUERY_MS ?? 500);

export const prisma = new PrismaClient({
  log: [
    { level: 'warn', emit: 'stdout' },
    { level: 'error', emit: 'stdout' },
    ...(Number.isFinite(SLOW_QUERY_MS) && SLOW_QUERY_MS > 0
      ? ([{ level: 'query', emit: 'event' }] as const)
      : []),
  ],
});

// Prisma emits the `query` event only when it is enabled above. Keep the
// listener off in tests (NODE_TEST_CONTEXT) so query logs do not drown TAP.
if (!process.env.NODE_TEST_CONTEXT && Number.isFinite(SLOW_QUERY_MS) && SLOW_QUERY_MS > 0) {
  let lastWarnAt = 0;
  prisma.$on('query', (event) => {
    if (event.duration <= SLOW_QUERY_MS) return;
    // Throttle to one warning per second: a single request can issue many
    // slow queries and logging all of them would itself become the bottleneck.
    const now = Date.now();
    if (now - lastWarnAt < 1000) return;
    lastWarnAt = now;
    console.warn(`[db] slow query ${event.duration}ms: ${event.query.slice(0, 300)}`);
  });
}

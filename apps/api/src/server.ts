/**
 * Jamio Music API — bootstrap server (Phase 0).
 * Honest contract: /tracks returns what the DB holds; right now the DB layer
 * (Prisma/Postgres) lands in the next step, so this returns an explicitly
 * empty list — never fabricated data.
 */
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { registerRoutes } from './routes';
import { registerAdminRoutes } from './admin';
import { registerSocialRoutes } from './social';
import { registerRoomRoutes } from './rooms';
import { registerRoomWs } from './rooms-ws';

const VERSION = '0.4.0';
const PORT = Number(process.env.PORT ?? 4001);
const startedAt = Date.now();

const app = Fastify({ logger: { transport: undefined } });
await app.register(cors, { origin: true });

app.get('/api/v1/health', async () => ({
  ok: true,
  version: VERSION,
  uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
}));

await registerRoutes(app);
await registerAdminRoutes(app);
await registerSocialRoutes(app);
await registerRoomRoutes(app);
await registerRoomWs(app);

app.listen({ port: PORT, host: '0.0.0.0' }).then(() => {
  console.log(`[jamio-music api] listening on :${PORT} (v${VERSION})`);
});

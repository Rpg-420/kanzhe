/**
 * Jamio Music API — bootstrap server (Phase 0).
 * Honest contract: /tracks returns what the DB holds; right now the DB layer
 * (Prisma/Postgres) lands in the next step, so this returns an explicitly
 * empty list — never fabricated data.
 */
import Fastify from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { registerRoutes } from './routes';
import { registerAdminRoutes } from './admin';
import { registerSocialRoutes } from './social';
import { registerDiscoverRoutes } from './discover';
import { registerRoomRoutes } from './rooms';
import { registerRoomWs } from './rooms-ws';
import { registerWebhookRoutes } from './webhooks';
import { registerDownloadRoutes } from './downloads';
import { registerApiKeyRoutes } from './api-keys';
import { registerConfigRoutes } from './config';
import { registerAuditRoutes } from './audit';
import { registerAclRoutes } from './acl';
import { registerBackupRoutes } from './backup';
import { registerScheduleRoutes } from './jobs';
import { registerDuplicateRoutes } from './duplicates';
import { registerVariantRoutes } from './variants';
import { registerProfileRoutes } from './profiles';
import { startScheduler } from './scheduler';

const VERSION = '0.6.0';
const PORT = Number(process.env.PORT ?? 4001);
const startedAt = Date.now();

const app = Fastify({ logger: { transport: undefined } });
await app.register(cors, { origin: true });
await app.register(swagger, {
  openapi: {
    info: {
      title: 'Jamio Music API',
      description: 'Persian-first, self-hostable music API. Archive-first: tracks exist only after a live stream probe.',
      version: VERSION,
    },
    servers: [{ url: `http://localhost:${PORT}` }],
    tags: [{ name: 'auth' }, { name: 'tracks' }, { name: 'social' }, { name: 'profiles' }, { name: 'rooms' }, { name: 'sync' }, { name: 'admin' }, { name: 'config' }],
  },
});

app.get('/api/v1/health', async () => ({
  ok: true,
  version: VERSION,
  uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
}));

await registerRoutes(app);
await registerAdminRoutes(app);
await registerSocialRoutes(app);
await registerDiscoverRoutes(app);
await registerRoomRoutes(app);
await registerRoomWs(app);
await registerWebhookRoutes(app);
await registerDownloadRoutes(app);
await registerApiKeyRoutes(app);
await registerConfigRoutes(app);
await registerAuditRoutes(app);
await registerAclRoutes(app);
await registerBackupRoutes(app);
await registerScheduleRoutes(app);
await registerDuplicateRoutes(app);
await registerVariantRoutes(app);
await registerProfileRoutes(app);

// Served last so every route above is in the generated document.
await app.register(swaggerUi, { routePrefix: '/docs' });

app.listen({ port: PORT, host: '0.0.0.0' }).then(() => {
  console.log(`[jamio-music api] listening on :${PORT} (v${VERSION})`);
  startScheduler();
});

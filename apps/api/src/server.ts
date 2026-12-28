/**
 * Kanzhe Radio API — bootstrap and application factory.
 * Honest contract: /tracks returns what Postgres actually holds. Discovery
 * sources never fabricate playable rows; they only create DownloadTasks until
 * an operator attaches a real, probed stream.
 */
import 'dotenv/config'; // local dev: apps/api/.env (no-op in the container, where compose sets env)
import dns from 'node:dns';
import fs from 'node:fs';
dns.setDefaultResultOrder('ipv4first');
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { registerRoutes } from './routes';
import { why } from './lib';
import { registerStreamRoutes, streamStats } from './stream';
import { registerStorageAdminRoutes } from './storage/admin-routes';
import { bandwidthMeterEnabled, recordBandwidth } from './storage/bandwidth';
import { prisma } from './db';
import { registerAdminRoutes } from './admin';
import { registerCoverRoutes } from './covers';
import { registerSocialRoutes } from './social';
import { registerDiscoverRoutes } from './discover';
import { registerFingerprintRoutes } from './fingerprint';
import { registerAutoPlaylistRoutes } from './playlists-auto';
import { registerRoomRoutes } from './rooms';
import { registerRoomWs } from './rooms-ws';
import { registerWebhookRoutes } from './webhooks';
import { registerDownloadRoutes } from './downloads';
import { registerApiKeyRoutes } from './api-keys';
import { refreshPlaybackSnapshot, registerConfigRoutes } from './config';
import { registerAuditRoutes } from './audit';
import { registerAclRoutes } from './acl';
import { registerBackupRoutes } from './backup';
import { registerScheduleRoutes } from './jobs';
import { registerAppReleaseRoutes } from './app-release';
import { registerCatalogueRoutes } from './catalogue-health';
import { registerDuplicateRoutes } from './duplicates';
import { registerVariantRoutes } from './variants';
import { registerProfileRoutes } from './profiles';
import { registerRadioRoutes } from './radio';
import { registerExportRoutes } from './library-export';
import { registerLastfmRoutes } from './lastfm';
import { registerUserRoutes } from './users';
import { registerAnalyticsRoutes } from './analytics';
import { registerSourceHealthRoutes } from './source-health';
import { registerCommentRoutes } from './comments';
import { registerPlaylistRuleRoutes } from './playlist-rules';
import { registerTelegramRoutes } from './telegram';
import { registerBaleRoutes } from './bale';
import { registerHotArchiveRoutes } from './hot-archive';
import { registerPasswordResetRoutes } from './password-reset';
import { registerMailRoutes } from './mail';
import { registerMailAdminRoutes, startCampaignWorker } from './mail-admin';
import { registerBroadcastAdminRoutes, startBroadcastWorker } from './broadcast-admin';
import { registerPhoneOtpRoutes } from './phone-otp';
import { startScheduler } from './scheduler';
import { ensureAutoIngestJobs } from './auto-ingest';
import { registerCatalogLiveRoutes } from './catalog-live';
import { startRoomBus, closeRoomBus } from './room-bus';
import { registerRecommendationRoutes } from './recommendations';
import { registerSearchInsightRoutes } from './search-insights';
import { registerReactionRoutes } from './reactions';
import { registerObservability, registerMetricsRoutes } from './observability';
import { registerAccountRoutes } from './account';
import { registerApprovalRoutes } from './approvals';
import { registerRetentionRoutes } from './retention';
import { registerBulkRoutes } from './bulk';
import { currentMaintenanceState, maintenanceBlocksRequest } from './maintenance-mode';
import { registerRecapRoutes } from './recap-routes';
import { registerPodcastRoutes } from './podcasts';
import { registerAccountDeleteRoutes } from './account-delete';
import { registerOAuthRoutes } from './oauth';
import { registerEnrichmentRoutes } from './enrichment-routes';
import { registerPodcastPlaybackRoutes } from './podcast-playback';
import { registerLiveRadioRoutes } from './live-radio';
import { registerMetricsDetailRoutes } from './metrics-detail';
import { registerOpsMetricsRoutes } from './ops-metrics';
import { registerSourceBreakerRoutes } from './sourcer';
import { registerPodcastOfflineRoutes } from './podcast-offline';
import { registerKaraokeRoutes } from './karaoke';
import { registerSitemapDataRoutes } from './sitemap-data';
import { registerBlendRoutes } from './playlists-blend';
import { registerAiRoutes } from './ai-engine';
import { registerAdminOpsRoutes } from './admin-ops';
import { registerAdminToolkitRoutes } from './admin-toolkit';
import { registerAdminCommandRoutes } from './admin-command';
import { registerAdminAssistantRoutes } from './admin-assistant-routes';
import { registerAdminErrorRoutes } from './admin-errors';
import { registerAdminWorkRoutes } from './admin-work';
import { registerAdminNoticeRoutes } from './admin-notices';
import { registerAdminExportRoutes } from './admin-export';
import { registerAdminEditingRoutes } from './admin-editing';
import { registerArchiveRoutes } from './archive';
import { registerSubsonicRoutes } from './subsonic';
import { registerArchiveWorkerRoutes } from './archive-worker-routes';
import { registerInfraRoutes } from './infra-report';
import { registerArchiveCompletenessRoutes } from './archive-completeness';
import { registerPersianIdentityRoutes } from './persian-identity';
import { registerArchiveTransparencyRoutes } from './archive-transparency';
import { registerMetadataWorkerRoutes } from './metadata-worker-routes';
import { registerTrackCreditRoutes } from './track-credits';
import { registerP5ExtrasRoutes } from './p5-extras';
import { registerSocialRailsRoutes } from './social-rails';
import { registerGamesRoutes } from './games';
import { registerAudioFeatureRoutes } from './audio-features';

const VERSION = (() => {
  // One source of truth: the workspace manifest. `VERSION` had drifted to
  // '0.6.0' while every package.json said '0.1.0'.
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();
const PORT = Number(process.env.PORT ?? 4001);
const startedAt = Date.now();

/**
 * Cross-origin allowlist. In the single-origin Caddy recipe the browser only
 * calls its own host, so production sets CORS_ORIGINS to that origin (or leaves
 * it empty for same-origin-only); dev defaults to the two local web ports.
 * `localhost` and `127.0.0.1` are different origins to the browser, and opening
 * http://127.0.0.1:3100 used to fail every call with an opaque CORS error.
 */
function allowedOrigins(): string[] {
  return (process.env.CORS_ORIGINS
    ?? 'http://localhost:3000,http://localhost:3100,http://127.0.0.1:3000,http://127.0.0.1:3100')
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

// Behind Caddy every request appears to come from the proxy; trust the
// X-Forwarded-For header only when the operator says so (TRUST_PROXY=1), since
// untrusted proxies would let clients spoof their IP past the rate limiter.
// ── app factory ────────────────────────────────────────────────────────────
// Exported so tests can `buildApp()` + `app.inject()` without binding a port or
// starting the scheduler; `start()` below is the only thing that listens.
export async function buildApp(): Promise<FastifyInstance> {
  // The node test runner drives hundreds of injected requests; pino would drown the
  // assertions in JSON. Silence it there, keep it everywhere else.
  // Trust only the reverse proxy's own addresses, never "every proxy": with a
  // boolean, req.ip comes from the leftmost X-Forwarded-For entry -- a header
  // the client writes itself -- so a caller could rotate it and walk out of
  // every rate limit. proxy-addr then stops at the first untrusted hop, which
  // is the address our proxy appended.
  const app = Fastify({
    logger: process.env.NODE_TEST_CONTEXT ? false : { transport: undefined },
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    trustProxy: process.env.TRUST_PROXY === '1' ? 'loopback, linklocal, uniquelocal' : false,
  });
  // Hooks must exist before any route is registered; keep the test runner quiet.
  registerObservability(app, {
    sink: (line) => { if (!process.env.NODE_TEST_CONTEXT) process.stdout.write(`${line}\n`); },
  });

  /**
   * One error shape for the whole API. Fastify's default handler echoes
   * `err.message`, and a Prisma message embeds the failing call **and the absolute
   * source path** — a bad `trackId` at `POST /playlists/:id/items` answered
   * 500 "Invalid `prisma.playlistItem.upsert()` invocation in
   * D:\\...\\apps\\api\\src\\routes.ts:722". Client mistakes get their real
   * status; anything unexpected becomes a generic 500 with the detail logged
   * server-side only.
   */
  const PRISMA_ERROR_STATUS: Record<string, number> = {
    P2000: 400, // value too long for the column
    P2001: 404, // record searched for does not exist
    P2002: 409, // unique constraint
    P2003: 409, // foreign key constraint
    P2025: 404, // dependent record not found (update/delete on a missing row)
    P2028: 503, // interactive transaction timed out
    P2034: 503, // write conflict / deadlock, retry
    P1001: 503, // cannot reach the database
    P1002: 503, // database timed out
    P1008: 503, // operation timed out
    P1017: 503, // server closed the connection
  };

  const ERROR_TEXT: Record<number, string> = {
    400: 'درخواست نامعتبر است.',
    404: 'not found',
    409: 'این عملیات با وضعیت فعلی داده سازگار نیست.',
    503: 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.',
  };

  app.setErrorHandler((err, req, reply) => {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && PRISMA_ERROR_STATUS[code]) {
      const status = PRISMA_ERROR_STATUS[code];
      req.log.warn(`[kanzhe-music api] prisma ${code} → ${status}: ${why(err)}`);
      return reply.code(status).send({ error: ERROR_TEXT[status] ?? 'request failed' });
    }
    // A NUL byte in any text value is client input, not a server fault; Postgres
    // rejects it with 22021 and Prisma surfaces it as a connector error.
    if (/invalid byte sequence|22021/.test((err as Error)?.message ?? '')) {
      req.log.warn(`[kanzhe-music api] rejecting unencodable input: ${why(err)}`);
      return reply.code(400).send({ error: ERROR_TEXT[400] });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 400 && status < 500) {
      // Fastify's own 4xx (schema validation, unsupported media type) carry a
      // safe, actionable message — keep it, minus any stack.
      const detail = err as { name?: string; message?: string };
      return reply.code(status).send({ statusCode: status, error: detail.name ?? 'Bad Request', message: detail.message ?? '' });
    }
    req.log.error(`[kanzhe-music api] unhandled error: ${why(err)}`);
    return reply.code(500).send({ error: 'internal error' });
  });

  /**
   * Baseline hardening without pulling in @fastify/helmet: none of these depend on
   * the deployment (Caddy sets the CSP/HSTS pair for the browser-facing origin).
   */
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
  });

  /**
   * Query params are scalars here, whatever the client sends.
   *
   * Fastify's default parser turns `?search=a&search=b` into an array and
   * `?search[x]=a` into an object; every handler reads plain strings, so a
   * duplicated param crashed one (`q.search?.trim is not a function` → 500,
   * reachable from any URL, no auth needed). Keep the first string occurrence
   * and drop structured values instead of letting them reach a handler.
   */
  app.addHook('onRequest', async (req) => {
    const query = req.query as Record<string, unknown> | undefined;
    if (!query || typeof query !== 'object') return;
    for (const [key, value] of Object.entries(query)) {
      const first = typeof value === 'string'
        ? value
        : Array.isArray(value) ? value.find((v) => typeof v === 'string') : undefined;
      if (typeof first !== 'string') { delete query[key]; continue; }
      // Postgres text cannot hold a NUL byte (SQLSTATE 22021): `?search=%00`
      // used to reach Prisma and come back as a 500. Drop it here.
      query[key] = first.replaceAll('\u0000', '');
    }
  });

  // Scheduled maintenance window: rejects writes atomically at the request
  // boundary with Retry-After while keeping health, auth and admin reachable.
  app.addHook('onRequest', async (req, reply) => {
    const state = await currentMaintenanceState();
    const path = (req.url ?? '').split('?')[0] ?? '';
    if (!maintenanceBlocksRequest(req.method, path, state)) return;
    reply.header('retry-after', String(state.retryAfterSeconds));
    return reply.code(503).send({
      error: 'maintenance',
      code: 'MAINTENANCE',
      message: state.message,
      retryAfterSeconds: state.retryAfterSeconds,
      until: state.until,
    });
  });

  /**
   * An empty `application/json` body means "no fields", not a client error.
   * Fastify's default parser rejects it (FST_ERR_CTP_EMPTY_JSON_BODY), which broke
   * every `DELETE`/`POST` sent by a client that always sets the JSON content-type
   * — axios does, and so did our own probes. Malformed JSON still fails with 400.
   */
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : '';
    if (text.trim() === '') return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch {
      const err = Object.assign(new Error('Body is not valid JSON'), {
        statusCode: 400,
        code: 'FST_ERR_CTP_INVALID_JSON_BODY',
      });
      done(err, undefined);
    }
  });

  await app.register(cors, {
    origin(origin, cb) {
      // Same-origin requests, curl and server-to-server calls send no Origin.
      cb(null, !origin || allowedOrigins().includes(origin.replace(/\/$/, '')));
    },
  });
  // A baseline for every route; auth/plays/rooms add stricter per-route limits.
  // Without this, an unlisted endpoint had no ceiling at all.
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Radio Kanzhe API',
        description: 'Persian-first, self-hostable music API. Archive-first: tracks exist only after a live stream probe.',
        version: VERSION,
      },
      servers: [{ url: `http://localhost:${PORT}` }],
      tags: [{ name: 'auth' }, { name: 'tracks' }, { name: 'social' }, { name: 'profiles' }, { name: 'rooms' }, { name: 'sync' }, { name: 'admin' }, { name: 'config' }],
    },
  });

  /** Liveness: the process is up and looping. Cheap, never touches dependencies. */
  app.get('/api/v1/health', {
    // This is polled by every monitor and by the image's HEALTHCHECK; a declared
    // shape keeps it from drifting and lets Fastify serialise it directly.
    schema: {
      response: {
        200: {
          type: 'object',
          required: ['ok', 'version', 'uptimeSeconds', 'streams'],
          properties: {
            ok: { type: 'boolean' },
            version: { type: 'string' },
            uptimeSeconds: { type: 'integer' },
            streams: {
              type: 'object',
              required: ['active', 'max', 'ips'],
              properties: {
                active: { type: 'integer' },
                max: { type: 'integer' },
                ips: { type: 'integer' },
                totalRequests: { type: 'integer' },
                cacheHits: { type: 'integer' },
                relayFallbacks: { type: 'integer' },
                errors: { type: 'integer' },
                avgTtfbMs: { type: 'integer' },
              },
            },
          },
        },
      },
    },
  }, async () => ({
    ok: true,
    version: VERSION,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    streams: streamStats(),
  }));

  /** Readiness: can it actually serve traffic — a bounded DB round-trip, 503 when not. */
  app.get('/api/v1/readyz', async (_req, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { ok: true, db: true };
    } catch {
      return reply.code(503).send({ ok: false, db: false });
    }
  });

  /**
   * Mobile in-app update metadata.
   *
   * The phone already knew how to download and install an APK in place
   * (`useAppUpdate` + the KanzheMedia native module), but this endpoint answered
   * from a DB row and an app.json that stopped matching reality — so the updater
   * kept announcing a build that was not the one published. The published
   * `release.json` (written by `scripts/release-mobile.mjs`) is now the source of
   * truth, with the DB row and env kept as overrides for pinning a rollout.
   */
  app.get('/api/v1/app/version', async () => {
    const { getMobileAppConfig } = await import('./config');
    const { readPublishedRelease } = await import('./app-release');
    const { publicUpdatePolicy } = await import('./lib/mobile-update');
    const [dbCfg, published] = await Promise.all([
      getMobileAppConfig().catch(() => null),
      readPublishedRelease(),
    ]);
    const policy = publicUpdatePolicy(dbCfg);
    const downloadUrlFallback = 'https://kanzhe.ir/downloads/kanzhe-mobile.apk';
    return {
      ok: true,
      android: {
        versionCode: published?.versionCode || dbCfg?.versionCode || Number(process.env.MOBILE_ANDROID_VERSION_CODE || 0),
        versionName: published?.versionName || dbCfg?.versionName || process.env.MOBILE_ANDROID_VERSION_NAME || '',
        minSupportedVersionCode: dbCfg?.minSupportedVersionCode ?? Number(process.env.MOBILE_ANDROID_MIN_VERSION_CODE || 1),
        // Update policy comes from the admin row only: a build file has no say
        // over whether an update is optional or mandatory.
        channel: policy.channel,
        forceUpdate: policy.forceUpdate,
        updateMessage: policy.updateMessage,
        // The published file wins for every field: a DB row left over from an old
        // rollout was announcing a stale build while the version came from the
        // file — mixed sources are worse than one slightly stale source.
        downloadUrl: published?.apkUrl || dbCfg?.downloadUrl || process.env.MOBILE_ANDROID_DOWNLOAD_URL || downloadUrlFallback,
        releaseNotes: published?.notes || dbCfg?.releaseNotes || '',
        sizeBytes: published?.sizeBytes ?? null,
        sha256: published?.sha256 ?? null,
        publishedAt: published?.publishedAt ?? null,
      },
    };
  });

  await registerRoutes(app);
  await registerStreamRoutes(app);
  await registerCoverRoutes(app);
  await registerAdminRoutes(app);
  await registerSocialRoutes(app);
  await registerDiscoverRoutes(app);
  await registerFingerprintRoutes(app);
  await registerAutoPlaylistRoutes(app);
  await registerRoomRoutes(app);
  await registerRoomWs(app);
  await registerWebhookRoutes(app);
  await registerDownloadRoutes(app);
  await registerApiKeyRoutes(app);
  await registerConfigRoutes(app);
  await registerStorageAdminRoutes(app);
  // Mirror the storage-plan routing switches into the serializer snapshot.
  await refreshPlaybackSnapshot().catch(() => undefined);
  // Bandwidth meter (Phase 5): counts response bytes per route group when
  // MEDIA_BANDWIDTH_METER is on. Content-Length is what the client receives on
  // normal and 206 stream responses; a chunked/unknown-length reply is skipped
  // rather than guessed. Best-effort: never breaks a response.
  app.addHook('onResponse', (req, reply, done) => {
    try {
      if (bandwidthMeterEnabled()) {
        const len = Number(reply.getHeader('content-length') ?? 0) || 0;
        if (len > 0) recordBandwidth({ url: req.url, bytes: len });
      }
    } catch { /* meter is best-effort */ }
    done();
  });
  await registerAuditRoutes(app);
  await registerAclRoutes(app);
  await registerBackupRoutes(app);
  await registerScheduleRoutes(app);
  await registerAppReleaseRoutes(app);
  await registerCatalogueRoutes(app);
  await registerDuplicateRoutes(app);
  await registerVariantRoutes(app);
  await registerProfileRoutes(app);
  await registerRadioRoutes(app);
  await registerExportRoutes(app);
  await registerLastfmRoutes(app);
  await registerUserRoutes(app);
  await registerAnalyticsRoutes(app);
  await registerRecommendationRoutes(app);
  await registerSearchInsightRoutes(app);
  await registerReactionRoutes(app);
  await registerMetricsRoutes(app);
  await registerAccountRoutes(app);
  await registerApprovalRoutes(app);
  await registerRetentionRoutes(app);
  await registerBulkRoutes(app);
  await registerRecapRoutes(app);
  await registerPodcastRoutes(app);
  await registerAccountDeleteRoutes(app);
  await registerOAuthRoutes(app);
  await registerEnrichmentRoutes(app);
  await registerPodcastPlaybackRoutes(app);
await registerLiveRadioRoutes(app);
  await registerMetricsDetailRoutes(app);
  await registerOpsMetricsRoutes(app);
  await registerSourceBreakerRoutes(app);
  await registerPodcastOfflineRoutes(app);
  await registerKaraokeRoutes(app);
  await registerSitemapDataRoutes(app);
  await registerSourceHealthRoutes(app);
  await registerCommentRoutes(app);
  await registerPlaylistRuleRoutes(app);
  await registerTelegramRoutes(app);
  registerBaleRoutes(app);
  await registerHotArchiveRoutes(app);
  await registerPasswordResetRoutes(app);
  registerMailRoutes(app);
  registerMailAdminRoutes(app);
  registerBroadcastAdminRoutes(app);
  startCampaignWorker();
  startBroadcastWorker();
  await registerPhoneOtpRoutes(app);
  await registerBlendRoutes(app);
  await registerAiRoutes(app);
  await registerAdminOpsRoutes(app);
  await registerAdminToolkitRoutes(app);
  await registerAdminCommandRoutes(app);
  await registerAdminAssistantRoutes(app);
  await registerAdminErrorRoutes(app);
  await registerAdminWorkRoutes(app);
  await registerAdminNoticeRoutes(app);
  await registerAdminExportRoutes(app);
  await registerAdminEditingRoutes(app);
  await registerArchiveRoutes(app);
  await registerSubsonicRoutes(app);
  await registerArchiveWorkerRoutes(app);
  await registerInfraRoutes(app);
  await registerArchiveCompletenessRoutes(app);
  await registerPersianIdentityRoutes(app);
  await registerArchiveTransparencyRoutes(app);
  await registerMetadataWorkerRoutes(app);
  await registerTrackCreditRoutes(app);
  await registerP5ExtrasRoutes(app);
  await registerSocialRailsRoutes(app);
  await registerGamesRoutes(app);
  await registerAudioFeatureRoutes(app);
  await registerCatalogLiveRoutes(app);

  // Served last so every route above is in the generated document. The Swagger UI
  // publishes the whole admin surface, so it is off by default in production: keep
  // it for dev, and opt back in with KANZHE_ENABLE_DOCS=1 (Caddy never proxies /docs,
  // so an operator reaching :4001 directly is the only exposure).
  const docsEnabled = process.env.KANZHE_ENABLE_DOCS === '1' || process.env.NODE_ENV !== 'production';
  if (docsEnabled) {
    await app.register(swaggerUi, { routePrefix: '/docs' });
  }

  // Release the room-bus connections when the app closes. The publish client is
  // opened lazily by the first room mutation and nothing used to close it, so a
  // graceful shutdown — and any test that touched a room — never settled.
  app.addHook('onClose', async () => {
    await closeRoomBus();
  });

  return app;
}

/**
 * Graceful shutdown: a container stop used to kill the process mid-write with
 * sockets and Prisma still open. `app.close()` closes the server (including the
 * websocket plugin) and lets in-flight requests finish.
 */
async function shutdown(app: FastifyInstance, signal: string) {
  console.log(`[kanzhe-music api] ${signal} received — shutting down`);
  try {
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    console.error('[kanzhe-music api] shutdown failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

/**
 * Boot the HTTP server. Kept behind a function (and behind `KANZHE_NO_LISTEN=1`)
 * so a test can import the app factory without a port or a scheduler.
 */
export async function start(): Promise<FastifyInstance> {
  const app = await buildApp();
  process.once('SIGTERM', () => void shutdown(app, 'SIGTERM'));
  process.once('SIGINT', () => void shutdown(app, 'SIGINT'));
  app.listen({ port: PORT, host: '0.0.0.0' })
    .then(() => {
      console.log(`[kanzhe-music api] listening on :${PORT} (v${VERSION})`);
      void startRoomBus();
      startScheduler();
      // Seed one crawl job per enabled source. Idempotent, so every boot keeps a
      // fresh install live without an operator clicking "run" in the panel.
      void ensureAutoIngestJobs();
    })
    .catch((err: unknown) => {
      // A taken port used to surface as an unhandled rejection with no message.
      console.error('[kanzhe-music api] failed to listen:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
  return app;
}

// Importing this module from a test must not open a port: the node test runner
// sets NODE_TEST_CONTEXT in every child process, and KANZHE_NO_LISTEN covers any
// other embedding (scripts, future SSR use).
if (process.env.KANZHE_NO_LISTEN !== '1' && !process.env.NODE_TEST_CONTEXT) await start();

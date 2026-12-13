import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output is what apps/web/Dockerfile copies into the runtime image.
  output: 'standalone',
  // Without this, Next infers the tracing root by walking up until it finds a
  // lockfile — on a dev machine that can land above the repo and nest the
  // output under e.g. standalone/Desktop/mymusic, which the image cannot use.
  outputFileTracingRoot: path.join(here, '../..'),
  // Workspace packages ship TS source; let Next compile them.
  transpilePackages: ['@jamiomusic/core', '@jamiomusic/ui'],
  poweredByHeader: false,
  /**
   * Server-side covers and streams are stored as app-relative paths
   * (`/api/v1/covers/<hash>.jpg`, `/api/v1/media/<slug>`) so the database is
   * portable between hosts. Rendered as-is they resolve against the web origin and
   * 404 — an `<img>` cannot consult NEXT_PUBLIC_API_URL. Proxying `/api/*` here
   * makes those paths mean the API on whichever origin the page was served from,
   * which is also what the single-origin Caddy recipe does in production.
   */
  async rewrites() {
    const target = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:4001';
    return [{ source: '/api/:path*', destination: `${target.replace(/\/+$/, '')}/api/:path*` }];
  },
  webpack: (config, { dev }) => {
    if (dev) {
      // Prevent stale webpack chunk factory mismatches (`Cannot read properties of undefined (reading 'call')`).
      config.cache = false;
    }
    return config;
  },
  async headers() {
    // Next injects an inline bootstrap script, so `'unsafe-inline'` is still
    // required for script-src; everything else is locked down. The API origin is
    // same-origin in the Caddy recipe and https/http in dev.
    // Dev needs `'unsafe-eval'` for React Refresh; production does not, so the
    // stricter policy is what ships.
    const isDev = process.env.NODE_ENV !== 'production';
    const csp = [
      "default-src 'self'",
      isDev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "media-src 'self' data: blob: https: http:",
      "connect-src 'self' https: http: ws: wss:",
      "font-src 'self' data:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ');
    const baseHeaders = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'geolocation=(), camera=(), microphone=(self)' },
      { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
    ];
    const embedCsp = [
      "default-src 'self'",
      isDev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "media-src 'self' data: blob: https: http:",
      "connect-src 'self' https: http: ws: wss:",
      "font-src 'self' data:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      'frame-ancestors *',
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ');
    return [
      {
        source: '/((?!embed(?:/|$)).*)',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Frame-Options', value: 'DENY' },
          ...baseHeaders,
        ],
      },
      {
        source: '/embed/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: embedCsp },
          ...baseHeaders,
        ],
      },
    ];
  },
};

export default nextConfig;

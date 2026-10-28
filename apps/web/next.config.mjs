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
};

export default nextConfig;

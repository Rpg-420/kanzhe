/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output is what apps/web/Dockerfile copies into the runtime image.
  output: 'standalone',
  // Workspace packages ship TS source; let Next compile them.
  transpilePackages: ['@jamiomusic/core', '@jamiomusic/ui'],
};

export default nextConfig;

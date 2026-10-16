/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output is what apps/web/Dockerfile copies into the runtime image.
  output: 'standalone',
};

export default nextConfig;

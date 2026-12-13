# Jamio Music API — runs the TypeScript source through tsx (no build step).
FROM node:22-slim

# Playback needs two external binaries and neither lived in this image, so a
# docker-compose deployment could not resolve a single external stream (every
# import/proxy call answered 503) while the same checkout worked on a laptop
# that happened to have them on PATH.
#   yt-dlp  — resolves audio URLs (imports, live-radio previews, the yt proxy)
#   ffmpeg  — loudness, and remuxing HLS-only sources to progressive MP3
# The upstream zipapp needs python3; Debian's own yt-dlp package is far too old
# to survive YouTube's player changes.
# The default deb.debian.org resolves to Fastly (151.101.x.x) which the Iran
# VPS cannot reach at all, so `apt-get update` finds no package index and every
# install fails with "no installation candidate". Point sources at a mirror the
# server CAN reach (verified reachable: ftp.uni-stuttgart.de -> 200). Debian's
# bookworm image stores the list in /etc/apt/sources.list.d/debian.sources.
RUN sed -i 's#http://deb.debian.org#http://ftp.uni-stuttgart.de#g' /etc/apt/sources.list.d/debian.sources \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg libchromaprint-tools python3 \
 && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
 && chmod a+rx /usr/local/bin/yt-dlp \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Workspace manifests first, for better layer caching. npm ci validates the
# lockfile against *every* workspace, so each one must be present.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/desktop/package.json apps/desktop/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/api-types/package.json packages/api-types/
COPY packages/core/package.json packages/core/
COPY packages/sourcer/package.json packages/sourcer/
COPY packages/ui/package.json packages/ui/

# tsx, prisma and @prisma/client are production dependencies of the API
# workspace because this image runs the TS source directly and the migrate
# service shells out to the Prisma CLI.
ENV NODE_ENV=production
# Only the API's runtime deps (plus its workspace packages) — not the web build.
RUN npm ci --omit=dev --workspace @jamiomusic/api

COPY . .
RUN npx prisma generate --schema apps/api/prisma/schema.prisma \
 && mkdir -p apps/api/.quarantine apps/api/backups apps/api/.media/covers apps/api/.karaoke \
 && chown -R node:node /app
USER node

EXPOSE 4001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4001)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "run", "start", "--workspace", "apps/api"]

# Radio Kanzhe web — Next.js standalone image (monorepo layout).
FROM node:22-slim AS deps
WORKDIR /app
# npm ci validates the lockfile against every workspace manifest.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/desktop/package.json apps/desktop/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/api-types/package.json packages/api-types/
COPY packages/core/package.json packages/core/
COPY packages/sourcer/package.json packages/sourcer/
COPY packages/ui/package.json packages/ui/
RUN npm ci

FROM deps AS build
COPY . .
# Inlined into the client bundle at build time — the public API origin.
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build --workspace apps/web

FROM node:22-slim AS runner
WORKDIR /app
# Docker sets HOSTNAME to the container id; the standalone server must bind all interfaces.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /app/apps/web/public ./apps/web/public
RUN chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]

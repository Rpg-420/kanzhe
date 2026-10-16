# Jamio Music API — runs the TypeScript source through tsx (no build step).
FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production

# Workspace manifests first, for better layer caching.
COPY package.json package-lock.json* ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/core/package.json packages/core/
RUN npm install

COPY . .
RUN npx prisma generate --schema apps/api/prisma/schema.prisma

EXPOSE 4001
CMD ["npm", "run", "start", "--workspace", "apps/api"]

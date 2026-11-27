# Contexto de build: raiz do repositorio (docker compose build usa context: .)
FROM node:22-bookworm-slim

ENV NODE_ENV=production
RUN echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80retries \
    && apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# @appodcast/shared exporta TypeScript cru; a API roda com tsx (dependencia de runtime).
# O lockfile cobre todos os workspaces, entao os package.json de todos precisam estar presentes.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/admin/package.json apps/admin/
COPY apps/pwa/package.json apps/pwa/
COPY packages/shared/package.json packages/shared/
RUN npm ci --omit=dev -w @appodcast/api

COPY packages/shared packages/shared
COPY apps/api apps/api

# migracoes (apps/api/drizzle) sao resolvidas relativas a src/db: ../../drizzle
RUN mkdir -p /data/media && chown -R node:node /data/media
USER node
WORKDIR /app/apps/api
ENV MEDIA_DIR=/data/media PORT=3000
EXPOSE 3000
CMD ["node", "--import", "tsx", "src/server.ts"]

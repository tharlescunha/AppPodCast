# Contexto de build: raiz do repositorio
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/admin/package.json apps/admin/
COPY apps/pwa/package.json apps/pwa/
COPY packages/shared/package.json packages/shared/
RUN npm ci -w @appodcast/pwa
COPY packages/shared packages/shared
COPY apps/pwa apps/pwa
RUN npm run build -w @appodcast/pwa

FROM nginx:alpine
COPY apps/pwa/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/pwa/dist /usr/share/nginx/html

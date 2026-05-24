# syntax=docker/dockerfile:1.7
# Multi-stage build for the eSIM backend.
# Final image is ~120 MB (node:20-alpine + production deps + dist).

# ===== Stage 1: deps =====
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install

# ===== Stage 2: build =====
FROM node:20-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate \
 && npm run build \
 && npm prune --omit=dev

# ===== Stage 3: runtime =====
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
# OpenSSL needed by Prisma's Node engine; tini for proper signal handling.
RUN apk add --no-cache openssl tini

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/package.json ./package.json
COPY entrypoint.sh ./entrypoint.sh
RUN chmod +x ./entrypoint.sh

# Drop root.
RUN addgroup -S app && adduser -S app -G app \
 && chown -R app:app /app
USER app

EXPOSE 3000

ENTRYPOINT ["/sbin/tini", "--", "/app/entrypoint.sh"]

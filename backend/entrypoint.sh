#!/bin/sh
set -eu

if [ ! -d prisma/migrations ] || [ -z "$(ls -A prisma/migrations 2>/dev/null)" ]; then
  echo "[entrypoint] Refusing to start: versioned Prisma migrations are missing." >&2
  exit 1
fi

echo "[entrypoint] Applying versioned Prisma migrations..."
npx prisma migrate deploy

echo "[entrypoint] Starting NestJS..."
exec node dist/main.js

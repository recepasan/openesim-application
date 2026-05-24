#!/bin/sh
set -e

# If we have versioned migrations, apply them. Otherwise fall back to a
# schema push so the first deploy still bootstraps the tables. Production
# should always have migrations; the push branch is a safety net.
if [ -d prisma/migrations ] && [ "$(ls -A prisma/migrations 2>/dev/null)" ]; then
  echo "[entrypoint] Found migrations — running prisma migrate deploy..."
  npx prisma migrate deploy
else
  echo "[entrypoint] No migrations directory — running prisma db push instead."
  echo "[entrypoint] Generate proper migrations with 'prisma migrate dev' locally."
  npx prisma db push --skip-generate --accept-data-loss
fi

echo "[entrypoint] Starting NestJS..."
exec node dist/main.js

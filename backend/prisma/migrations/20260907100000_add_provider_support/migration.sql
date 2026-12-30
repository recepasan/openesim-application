-- Persist fulfillment ownership before enabling eSIMCard sales.
CREATE TYPE "Provider" AS ENUM ('ESIMACCESS', 'ESIMCARD');

ALTER TABLE "Order"
  ADD COLUMN "provider" "Provider" NOT NULL DEFAULT 'ESIMACCESS',
  ADD COLUMN "providerStatus" TEXT,
  ADD COLUMN "providerRequestStartedAt" TIMESTAMP(3),
  ADD COLUMN "providerPayload" JSONB;

ALTER TABLE "OrderItem"
  ADD COLUMN "provider" "Provider" NOT NULL DEFAULT 'ESIMACCESS';

ALTER TABLE "Esim"
  ADD COLUMN "provider" "Provider" NOT NULL DEFAULT 'ESIMACCESS',
  ADD COLUMN "providerEsimId" TEXT;

ALTER TABLE "TopUp"
  ADD COLUMN "provider" "Provider" NOT NULL DEFAULT 'ESIMACCESS';

DROP INDEX IF EXISTS "Order_providerOrderNo_idx";
CREATE INDEX "Order_provider_providerOrderNo_idx"
  ON "Order"("provider", "providerOrderNo");
CREATE INDEX "Order_provider_providerStatus_idx"
  ON "Order"("provider", "providerStatus");
CREATE UNIQUE INDEX "Esim_provider_providerEsimId_key"
  ON "Esim"("provider", "providerEsimId");

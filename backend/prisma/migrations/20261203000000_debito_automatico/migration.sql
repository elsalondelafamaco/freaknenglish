-- Débito automático con Wompi. Solo columnas nuevas, opcionales o con valor por
-- defecto: aditiva e idempotente.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "auto_debit" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "wompi_payment_source_id" INTEGER;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "card_brand" TEXT;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "card_last4" TEXT;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "auto_debit_failures" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "next_charge_attempt_at" TIMESTAMP(3);

ALTER TABLE "payment_intents" ADD COLUMN IF NOT EXISTS "wompi_payment_source_id" INTEGER;
ALTER TABLE "payment_intents" ADD COLUMN IF NOT EXISTS "card_brand" TEXT;
ALTER TABLE "payment_intents" ADD COLUMN IF NOT EXISTS "card_last4" TEXT;
ALTER TABLE "payment_intents" ADD COLUMN IF NOT EXISTS "es_cobro_automatico" BOOLEAN NOT NULL DEFAULT false;

-- Abono del 50 % por Wompi para separar un cupo. Aditiva e idempotente.
ALTER TABLE "payment_intents" ADD COLUMN IF NOT EXISTS "es_abono" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "payment_intents" ADD COLUMN IF NOT EXISTS "empieza_el" TIMESTAMP(3);
ALTER TABLE "reservas_cupo" ADD COLUMN IF NOT EXISTS "correo" TEXT;

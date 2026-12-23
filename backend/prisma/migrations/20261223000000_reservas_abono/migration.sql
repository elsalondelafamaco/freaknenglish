-- Abono a una reserva de cupo: lo que ya pagó la persona por otro medio. Aditiva e idempotente.
ALTER TABLE "reservas_cupo" ADD COLUMN IF NOT EXISTS "abono_cop" INTEGER NOT NULL DEFAULT 0;

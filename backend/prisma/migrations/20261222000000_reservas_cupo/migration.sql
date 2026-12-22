-- Reservas de cupo: franjas semanales retenidas por el admin para alguien que
-- todavía no paga. Aditiva e idempotente.
CREATE TABLE IF NOT EXISTS "reservas_cupo" (
  "id" TEXT NOT NULL,
  "codigo" TEXT NOT NULL,
  "nombre" TEXT NOT NULL,
  "telefono" TEXT,
  "user_id" TEXT,
  "plan_id" TEXT NOT NULL,
  "teacher_id" TEXT NOT NULL,
  "bloques" JSONB NOT NULL DEFAULT '[]',
  "starts_on" TIMESTAMP(3) NOT NULL,
  "hold_until" TIMESTAMP(3) NOT NULL,
  "promotion_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'activa',
  "nota" TEXT,
  "created_by_id" TEXT,
  "paid_intent_id" TEXT,
  "paid_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "reservas_cupo_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "reservas_cupo_codigo_key" ON "reservas_cupo"("codigo");
CREATE INDEX IF NOT EXISTS "reservas_cupo_status_hold_until_idx" ON "reservas_cupo"("status", "hold_until");
CREATE INDEX IF NOT EXISTS "reservas_cupo_user_id_idx" ON "reservas_cupo"("user_id");

ALTER TABLE "schedule_slots" ADD COLUMN IF NOT EXISTS "reserva_id" TEXT;
CREATE INDEX IF NOT EXISTS "schedule_slots_reserva_id_idx" ON "schedule_slots"("reserva_id");

ALTER TABLE "payment_intents" ADD COLUMN IF NOT EXISTS "reserva_id" TEXT;
CREATE INDEX IF NOT EXISTS "payment_intents_reserva_id_idx" ON "payment_intents"("reserva_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservas_cupo_user_id_fkey') THEN
    ALTER TABLE "reservas_cupo" ADD CONSTRAINT "reservas_cupo_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservas_cupo_teacher_id_fkey') THEN
    ALTER TABLE "reservas_cupo" ADD CONSTRAINT "reservas_cupo_teacher_id_fkey"
      FOREIGN KEY ("teacher_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservas_cupo_plan_id_fkey') THEN
    ALTER TABLE "reservas_cupo" ADD CONSTRAINT "reservas_cupo_plan_id_fkey"
      FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservas_cupo_promotion_id_fkey') THEN
    ALTER TABLE "reservas_cupo" ADD CONSTRAINT "reservas_cupo_promotion_id_fkey"
      FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'schedule_slots_reserva_id_fkey') THEN
    ALTER TABLE "schedule_slots" ADD CONSTRAINT "schedule_slots_reserva_id_fkey"
      FOREIGN KEY ("reserva_id") REFERENCES "reservas_cupo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_intents_reserva_id_fkey') THEN
    ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_reserva_id_fkey"
      FOREIGN KEY ("reserva_id") REFERENCES "reservas_cupo"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Plan extendido a mano sin haber pagado ("pendiente de pago"). Columna nueva
-- con valor por defecto: aditiva e idempotente.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "pendiente_de_pago" BOOLEAN NOT NULL DEFAULT false;

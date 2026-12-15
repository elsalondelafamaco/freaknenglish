-- Freakn' Wrap: una página HTML por alumno, con link público propio.
-- Tabla nueva, aditiva e idempotente.
CREATE TABLE IF NOT EXISTS "wraps" (
  "id" TEXT NOT NULL,
  "codigo" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "nombre" TEXT NOT NULL,
  "grupo" TEXT NOT NULL,
  "archivo" TEXT NOT NULL,
  "html" TEXT NOT NULL,
  "bytes" INTEGER NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "wraps_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "wraps_codigo_key" ON "wraps"("codigo");
CREATE UNIQUE INDEX IF NOT EXISTS "wraps_grupo_archivo_key" ON "wraps"("grupo", "archivo");

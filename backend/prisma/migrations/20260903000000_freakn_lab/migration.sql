-- Freakn Lab: juegos de vocabulario en HTML. Tabla nueva, aditiva e idempotente.
CREATE TABLE IF NOT EXISTS "lab_games" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "topic" TEXT,
  "level" "EnglishLevel" NOT NULL,
  "html" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "is_published" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "lab_games_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "lab_games_level_position_idx" ON "lab_games"("level", "position");

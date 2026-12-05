-- LabTrace · Abonos parciales (Supabase > SQL Editor). Para una base existente; se puede ejecutar más de una vez.
-- Ejecútalo ANTES de abrir la versión que incluye el botón «Abonar».
ALTER TABLE "Remision" ADD COLUMN IF NOT EXISTS "abonado" INTEGER NOT NULL DEFAULT 0;

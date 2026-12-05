-- =====================================================================
-- LabTrace · BASE DE DATOS COMPLETA (Supabase > SQL Editor)
-- Crea tablas, índices, llaves foráneas y el bucket de fotos. Para una base NUEVA / VACÍA.
-- La lista de precios se carga después desde la opción Productos (Importar Excel).
-- Si ya tienes las tablas, NO lo ejecutes: fallará sin cambiar nada.
-- Para actualizar una base existente usa migrar-tipo-producto.sql.
-- =====================================================================
BEGIN;

CREATE TABLE "Cliente" (
    "id" SERIAL NOT NULL,
    "nombre" TEXT NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Cliente_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Caso" (
    "id" SERIAL NOT NULL,
    "codigo" TEXT NOT NULL,
    "clienteId" INTEGER NOT NULL,
    "pacienteNombre" TEXT,
    "doctorNombre" TEXT,
    "estado" TEXT NOT NULL DEFAULT 'En laboratorio',
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fechaIngreso" DATE,
    "fechaEntregaEstimada" TIMESTAMP(3),
    "archivado" BOOLEAN NOT NULL DEFAULT false,
    "archivadoEn" TIMESTAMP(3),
    "codigoPublico" TEXT,
    CONSTRAINT "Caso_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Seguimiento" (
    "id" SERIAL NOT NULL,
    "casoId" INTEGER NOT NULL,
    "tipo" TEXT NOT NULL DEFAULT 'Ingreso Inicial',
    "descripcion" TEXT NOT NULL,
    "fechaEntregaEstimada" DATE,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Seguimiento_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CasoImagen" (
    "id" SERIAL NOT NULL,
    "seguimientoId" INTEGER NOT NULL,
    "urlImagen" TEXT NOT NULL,
    "subidoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CasoImagen_pkey" PRIMARY KEY ("id")
);

CREATE TYPE "TipoProducto" AS ENUM ('BASE', 'PROTESIS', 'ADICIONAL');

CREATE TABLE "Producto" (
    "id" SERIAL NOT NULL,
    "codigo" INTEGER NOT NULL,
    "categoria" TEXT NOT NULL,
    "descripcion" TEXT NOT NULL,
    "valor" INTEGER NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "tipo" "TipoProducto" NOT NULL DEFAULT 'ADICIONAL',
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Producto_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Remision" (
    "id" SERIAL NOT NULL,
    "numero" INTEGER NOT NULL,
    "tipo" TEXT NOT NULL DEFAULT 'NORMAL',
    "casoId" INTEGER NOT NULL,
    "fecha" DATE NOT NULL,
    "noOrden" TEXT,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "anulada" BOOLEAN NOT NULL DEFAULT false,
    "anuladaEn" TIMESTAMP(3),
    "pagada" BOOLEAN NOT NULL DEFAULT false,
    "pagadaEn" TIMESTAMP(3),
    "abonado" INTEGER NOT NULL DEFAULT 0,
    "doctorNombre" TEXT,
    "pacienteNombre" TEXT,
    "editadaEn" TIMESTAMP(3),
    CONSTRAINT "Remision_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RemisionItem" (
    "id" SERIAL NOT NULL,
    "remisionId" INTEGER NOT NULL,
    "productoId" INTEGER,
    "descripcion" TEXT NOT NULL,
    "cantidad" INTEGER NOT NULL,
    "cantidadSuperior" INTEGER NOT NULL DEFAULT 0,
    "cantidadInferior" INTEGER NOT NULL DEFAULT 0,
    "valorUnitario" INTEGER NOT NULL,
    CONSTRAINT "RemisionItem_pkey" PRIMARY KEY ("id")
);

-- Índices únicos
CREATE UNIQUE INDEX "Caso_codigo_key" ON "Caso"("codigo");
CREATE UNIQUE INDEX "Producto_codigo_descripcion_key" ON "Producto"("codigo", "descripcion");
CREATE UNIQUE INDEX "Remision_tipo_numero_key" ON "Remision"("tipo", "numero");
CREATE UNIQUE INDEX "Caso_codigoPublico_key" ON "Caso"("codigoPublico");

-- Índices de apoyo en las llaves foráneas
CREATE INDEX "Caso_clienteId_idx" ON "Caso"("clienteId");
CREATE INDEX "Seguimiento_casoId_idx" ON "Seguimiento"("casoId");
CREATE INDEX "CasoImagen_seguimientoId_idx" ON "CasoImagen"("seguimientoId");
CREATE INDEX "Remision_casoId_idx" ON "Remision"("casoId");
CREATE INDEX "Remision_fecha_idx" ON "Remision"("fecha");
CREATE INDEX "RemisionItem_remisionId_idx" ON "RemisionItem"("remisionId");

-- Índices de apoyo a los listados y filtros (ver también optimizar-consultas.sql)
CREATE INDEX "Caso_archivado_creadoEn_idx" ON "Caso"("archivado", "creadoEn");
CREATE INDEX "Caso_archivado_estado_idx" ON "Caso"("archivado", "estado");
CREATE INDEX "Caso_fechaEntregaEstimada_idx" ON "Caso"("fechaEntregaEstimada");
CREATE INDEX "Seguimiento_casoId_creadoEn_idx" ON "Seguimiento"("casoId", "creadoEn");
CREATE INDEX "Remision_anulada_fecha_idx" ON "Remision"("anulada", "fecha");

-- Conexiones (llaves foráneas)
ALTER TABLE "Caso" ADD CONSTRAINT "Caso_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "Cliente"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Seguimiento" ADD CONSTRAINT "Seguimiento_casoId_fkey" FOREIGN KEY ("casoId") REFERENCES "Caso"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CasoImagen" ADD CONSTRAINT "CasoImagen_seguimientoId_fkey" FOREIGN KEY ("seguimientoId") REFERENCES "Seguimiento"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Remision" ADD CONSTRAINT "Remision_casoId_fkey" FOREIGN KEY ("casoId") REFERENCES "Caso"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RemisionItem" ADD CONSTRAINT "RemisionItem_remisionId_fkey" FOREIGN KEY ("remisionId") REFERENCES "Remision"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RemisionItem" ADD CONSTRAINT "RemisionItem_productoId_fkey" FOREIGN KEY ("productoId") REFERENCES "Producto"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Bucket público de fotos de los casos (lo usa el backend: 'casos-fotos')
INSERT INTO storage.buckets (id, name, public)
VALUES ('casos-fotos', 'casos-fotos', true)
ON CONFLICT (id) DO NOTHING;

-- Permiso para subir, ver y borrar fotos con la clave anon que usa el backend
DROP POLICY IF EXISTS "casos-fotos lectura" ON storage.objects;
DROP POLICY IF EXISTS "casos-fotos subida" ON storage.objects;
DROP POLICY IF EXISTS "casos-fotos borrar" ON storage.objects;
CREATE POLICY "casos-fotos lectura" ON storage.objects FOR SELECT USING (bucket_id = 'casos-fotos');
CREATE POLICY "casos-fotos subida" ON storage.objects FOR INSERT WITH CHECK (bucket_id = 'casos-fotos');
CREATE POLICY "casos-fotos borrar" ON storage.objects FOR DELETE USING (bucket_id = 'casos-fotos');

-- Seguridad: con RLS activo y sin políticas, nadie entra a las tablas por la Data API de Supabase
-- (URL + anon key). La aplicación no se ve afectada: se conecta directo a la base con Prisma.
ALTER TABLE "Cliente" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Caso" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Seguimiento" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CasoImagen" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Producto" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Remision" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "RemisionItem" ENABLE ROW LEVEL SECURITY;

COMMIT;
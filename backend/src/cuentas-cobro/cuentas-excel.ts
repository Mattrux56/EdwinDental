import ExcelJS from 'exceljs';

/** Una remisión vigente de un cliente, como la devuelve CuentasCobroService.listar() */
export interface LineaCuenta {
  numero: number;
  tipo: string;
  fecha: Date;
  noOrden: string | null;
  paciente: string | null;
  ordenTrabajo: string | null;
  total: number;
  pagada: boolean;
  pagadaEn: Date | null;
  /** Abono parcial de una remisión pendiente */
  abonado: number;
}

export interface ClienteCuenta {
  cliente: string;
  remisiones: LineaCuenta[];
}

// ------------------------------------------------------------------ Diseño
const FUENTE = 'Calibri';
const MONEDA = '"$ "#,##0';
const FECHA = 'dd/mm/yyyy';
const FILAS_LIBRES = 300;
const NOMBRE_RESUMEN = 'RESUMEN';

/** Fila del encabezado de la tabla y primera fila de datos en cada hoja de cliente (arriba va el bloque de resumen) */
const FILA_ENCABEZADO = 6;
const PRIMERA = FILA_ENCABEZADO + 1;
/** Las sumas del resumen usan un rango amplio (no filas fijas) para que no se rompan al agregar filas */
const LIMITE = 5000;

/** Verde (pagada), azul (parcial y abonos) y naranja (pendiente), más grises y el verde oscuro de la marca */
const C = {
  encabezado: 'FF0B5E54',
  borde: 'FFE1E5E9',
  tarjeta: 'FFF5F8F8',
  tarjetaBorde: 'FFC9D4D3',
  gris: 'FF404040',
  grisSuave: 'FF6B7780',
  verdeFondo: 'FFD8F0DF',
  verdeTexto: 'FF1B5E20',
  pendienteFondo: 'FFE8590C',
  filaPendiente: 'FFFFF0E3',
  parcialFondo: 'FF2563EB',
  filaParcial: 'FFEAF2FF',
  azulTexto: 'FF1E3A8A',
  azulBorde: 'FFBFD3F5',
  rojo: 'FFB3261E',
  verde: 'FF17713A',
  enlace: 'FF0B5E54',
} as const;

/** Letras de las columnas de cada hoja de cliente: una fila por remisión */
const COL = { fecha: 'A', paciente: 'B', orden: 'C', cc: 'D', valor: 'E', abonado: 'F', saldo: 'G', estado: 'H', pago: 'I' } as const;
type Clave = keyof typeof COL;
const CLAVES = ['fecha', 'paciente', 'orden', 'cc', 'valor', 'abonado', 'saldo', 'estado', 'pago'] as const;
const ULTIMA_COL = COL.pago;

// ------------------------------------------------------------------ Utilidades
/** Nombre de hoja válido para Excel: sin \ / ? * [ ] : ni apóstrofes rectos, hasta 31 caracteres y sin repetirse (ni con RESUMEN) */
export function nombreDeHoja(nombre: string, usados: Set<string>): string {
  // El apóstrofe recto se cambia por ’: ExcelJS no lo escapa en los nombres definidos (área de impresión) y Excel no abre el libro
  const base = nombre.replace(/[\\/?*[\]:]/g, ' ').replace(/'/g, '’').replace(/\s+/g, ' ').trim() || 'Cliente';
  let candidato = base.slice(0, 31).trim();
  for (let n = 2; usados.has(candidato.toLowerCase()); n += 1) {
    const sufijo = ` (${n})`;
    candidato = `${base.slice(0, 31 - sufijo.length).trim()}${sufijo}`;
  }
  usados.add(candidato.toLowerCase());
  return candidato;
}

const referencia = (hoja: string) => `'${hoja.replace(/'/g, "''")}'`;

/** Fecha de calendario (sin hora) como medianoche UTC, que es como Excel guarda un día */
const soloDia = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const diaLocal = (d: Date) => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));

const fechaTexto = (d: Date) =>
  `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

/** Ancho de columna (en caracteres) para que quepan el título y el dato más largo, dentro de un mínimo y un máximo */
function ancho(titulo: string, datos: string[], min: number, max: number, holgura = 3) {
  const masLargo = datos.reduce((m, t) => Math.max(m, t.length), 0);
  return Math.min(max, Math.max(min, titulo.length + 4, masLargo + holgura));
}

const textoMoneda = (n: number) => `$ ${Math.round(n).toLocaleString('es-CO')}`;

type Estilo = { fondo?: string; texto?: string; negrita?: boolean };

let prioridad = 0; // ExcelJS pide una prioridad distinta por regla; la que se crea antes gana en un conflicto
const regla = (formula: string, estilo: Estilo): ExcelJS.ConditionalFormattingRule => ({
  type: 'expression',
  formulae: [formula],
  priority: ++prioridad,
  style: {
    ...(estilo.fondo ? { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: estilo.fondo } } } : {}),
    ...(estilo.texto || estilo.negrita
      ? { font: { ...(estilo.negrita ? { bold: true } : {}), ...(estilo.texto ? { color: { argb: estilo.texto } } : {}) } }
      : {}),
  },
});

/** Rojo y negrita si lo que falta por cobrar es mayor que 0 y verde si es 0 */
const reglasPorCobrar = (celda: string): ExcelJS.ConditionalFormattingRule[] => [
  regla(`AND(ISNUMBER(${celda}),${celda}>0)`, { texto: C.rojo, negrita: true }),
  regla(`AND(ISNUMBER(${celda}),${celda}<=0)`, { texto: C.verde, negrita: true }),
];

/** Dibuja el borde exterior de un rango (celdas combinadas incluidas) y le da fondo */
function caja(ws: ExcelJS.Worksheet, desde: [number, number], hasta: [number, number], fondo: string, borde: string = C.tarjetaBorde) {
  const lado = { style: 'thin' as const, color: { argb: borde } };
  for (let r = desde[0]; r <= hasta[0]; r += 1) {
    for (let c = desde[1]; c <= hasta[1]; c += 1) {
      const celda = ws.getCell(r, c);
      celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fondo } };
      celda.border = {
        top: r === desde[0] ? lado : undefined,
        bottom: r === hasta[0] ? lado : undefined,
        left: c === desde[1] ? lado : undefined,
        right: c === hasta[1] ? lado : undefined,
      };
    }
  }
}

/** Configuración de página común: carta, una página de ancho, repetir el encabezado y número de página */
function paginaImpresion(ws: ExcelJS.Worksheet, filaEncabezado: number, ultimaFila: number, columnas: string, orientation: 'portrait' | 'landscape' = 'portrait') {
  ws.pageSetup = {
    paperSize: 1 as ExcelJS.PaperSize, // 1 = carta (Letter): ExcelJS no la incluye en su lista de tamaños
    orientation,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.7, header: 0.3, footer: 0.3 },
    printTitlesRow: `${filaEncabezado}:${filaEncabezado}`,
    printArea: `A1:${columnas}${ultimaFila}`,
  };
  ws.headerFooter.oddFooter = '&L&8&A&C&8Página &P de &N&R&8&D';
}

// ------------------------------------------------------------------ Filas
const etiquetaRemision = (l: LineaCuenta) => (l.tipo === 'ELECTRONICA' ? `FE-${l.numero}` : String(l.numero));

/**
 * Fecha de pago de una remisión: el día en que se marcó pagada. Si está pagada y por alguna razón no tiene fecha,
 * la de la propia remisión. Sin pagar por completo: sin fecha.
 */
const fechaDePago = (l: LineaCuenta): Date | null => {
  if (!l.pagada) return null;
  return l.pagadaEn ? diaLocal(l.pagadaEn) : soloDia(l.fecha);
};

const ordenadas = (remisiones: LineaCuenta[]) =>
  [...remisiones].sort((a, b) => a.fecha.getTime() - b.fecha.getTime() || a.numero - b.numero);

interface ResumenHoja {
  hoja: string;
  cliente: string;
  remitido: number;
  /** Valor de las remisiones completamente pagadas */
  pagado: number;
  /** Dinero recibido de las remisiones con pago parcial */
  abonado: number;
  /** Remisiones con saldo: pendientes y parciales */
  pendientes: number;
}

const porCobrarDe = (h: ResumenHoja) => h.remitido - h.pagado - h.abonado;

// ------------------------------------------------------------------ Fórmulas
type Rango = (col: string) => string;
const formulaRemitido = (rango: Rango) => `SUM(${rango(COL.valor)})`;
const formulaPagado = (rango: Rango) => `SUMIF(${rango(COL.estado)},"PAGADA",${rango(COL.valor)})`;
const formulaAbonado = (rango: Rango) => `SUMIF(${rango(COL.estado)},"PARCIAL",${rango(COL.abonado)})`;
const formulaPorCobrar = (rango: Rango) => `${formulaRemitido(rango)}-${formulaPagado(rango)}-${formulaAbonado(rango)}`;
const formulaPendientes = (rango: Rango) => `COUNTIF(${rango(COL.estado)},"PENDIENTE")+COUNTIF(${rango(COL.estado)},"PARCIAL")`;

/** PAGADA con fecha de pago o con abonos que cubren el valor; PARCIAL con un abono menor; si no, PENDIENTE */
const formulaEstado = (n: number) => {
  const [valor, abonado, pago] = [COL.valor, COL.abonado, COL.pago].map((c) => `${c}${n}`);
  return `IF(AND(${valor}="",${abonado}="",${pago}=""),"",IF(OR(${pago}<>"",AND(N(${valor})>0,N(${abonado})>=N(${valor}))),"PAGADA",IF(N(${abonado})>0,"PARCIAL","PENDIENTE")))`;
};
const formulaSaldo = (n: number) => `IF(${COL.valor}${n}="","",IF(${COL.estado}${n}="PAGADA",0,${COL.valor}${n}-N(${COL.abonado}${n})))`;

// ------------------------------------------------------------------ Hoja de cliente
function hojaCliente(wb: ExcelJS.Workbook, nombreHoja: string, cuenta: ClienteCuenta, generadoEn: Date): ResumenHoja {
  const filas = ordenadas(cuenta.remisiones);
  const ultimaDato = FILA_ENCABEZADO + filas.length;
  const ultima = ultimaDato + FILAS_LIBRES;

  const ws = wb.addWorksheet(nombreHoja, {
    views: [{ state: 'frozen', ySplit: FILA_ENCABEZADO, showGridLines: false }],
    properties: { defaultRowHeight: 18 },
  });

  // Anchos según los datos reales de este cliente
  const anchos: Record<Clave, number> = {
    fecha: 15, // deja sitio a la flecha del filtro
    paciente: ancho('PACIENTE', filas.map((l) => l.paciente ?? ''), 24, 42),
    orden: ancho('ORDEN', filas.map((l) => l.ordenTrabajo ?? l.noOrden ?? ''), 14, 24),
    cc: ancho('C. DE C.', filas.map(etiquetaRemision), 12, 16),
    valor: ancho('VALOR', [textoMoneda(filas.reduce((a, l) => Math.max(a, l.total), 0))], 16, 22),
    abonado: 16,
    saldo: 16,
    estado: 14,
    pago: 18,
  };
  ws.columns = CLAVES.map((key) => ({ key, width: anchos[key], style: { font: { name: FUENTE, size: 10 } } }));

  // --- Título y enlace
  ws.mergeCells('A1:G1');
  const titulo = ws.getCell('A1');
  titulo.value = cuenta.cliente;
  titulo.font = { name: FUENTE, size: 16, bold: true, color: { argb: C.encabezado } };
  titulo.alignment = { vertical: 'middle', horizontal: 'left', shrinkToFit: cuenta.cliente.length > 60 };
  ws.getRow(1).height = 28;

  ws.mergeCells('A2:F2');
  const generado = ws.getCell('A2');
  generado.value = `Estado de cuenta · generado el ${fechaTexto(generadoEn)}`;
  generado.font = { name: FUENTE, size: 10, color: { argb: C.grisSuave } };
  generado.alignment = { vertical: 'middle' };
  ws.mergeCells('H2:I2');
  const volver = ws.getCell('H2');
  volver.value = { text: '← Volver al resumen', hyperlink: `#${referencia(NOMBRE_RESUMEN)}!A1` };
  volver.font = { name: FUENTE, size: 10, underline: true, color: { argb: C.enlace } };
  volver.alignment = { vertical: 'middle', horizontal: 'right' };

  // --- Tarjetas de resumen: fórmulas sobre un rango amplio de la tabla (no filas fijas)
  const rango = (col: string) => `${col}${PRIMERA}:${col}${LIMITE}`;
  const remitido = filas.reduce((a, l) => a + l.total, 0);
  const pagado = filas.filter((l) => l.pagada).reduce((a, l) => a + l.total, 0);
  const abonado = filas.filter((l) => !l.pagada).reduce((a, l) => a + l.abonado, 0);
  const pendientes = filas.filter((l) => !l.pagada).length;
  const tarjetas = [
    { desde: 'A', hasta: 'B', etiqueta: 'TOTAL REMITIDO', formula: formulaRemitido(rango), result: remitido, moneda: true },
    { desde: 'C', hasta: 'D', etiqueta: 'TOTAL PAGADO', formula: formulaPagado(rango), result: pagado, moneda: true },
    { desde: 'E', hasta: 'F', etiqueta: 'TOTAL ABONADO', formula: formulaAbonado(rango), result: abonado, moneda: true, azul: true },
    { desde: 'G', hasta: 'H', etiqueta: 'POR COBRAR', formula: formulaPorCobrar(rango), result: remitido - pagado - abonado, moneda: true },
    { desde: 'I', hasta: 'I', etiqueta: 'REMISIONES PENDIENTES', formula: formulaPendientes(rango), result: pendientes, moneda: false },
  ];
  for (const t of tarjetas) {
    if (t.desde !== t.hasta) {
      ws.mergeCells(`${t.desde}3:${t.hasta}3`);
      ws.mergeCells(`${t.desde}4:${t.hasta}4`);
    }
    const etiqueta = ws.getCell(`${t.desde}3`);
    etiqueta.value = t.etiqueta;
    etiqueta.font = { name: FUENTE, size: t.desde === t.hasta ? 8 : 9, bold: true, color: { argb: t.azul ? C.azulTexto : C.grisSuave } };
    etiqueta.alignment = { vertical: 'bottom', horizontal: 'center', wrapText: true };
    const valor = ws.getCell(`${t.desde}4`);
    valor.value = { formula: t.formula, result: t.result };
    valor.font = { name: FUENTE, size: 15, bold: true, color: { argb: t.azul ? C.azulTexto : C.gris } };
    valor.alignment = { vertical: 'middle', horizontal: 'center' };
    valor.numFmt = t.moneda ? MONEDA : '0';
    caja(ws, [3, ws.getColumn(t.desde).number], [4, ws.getColumn(t.hasta).number], t.azul ? C.filaParcial : C.tarjeta, t.azul ? C.azulBorde : C.tarjetaBorde);
  }
  ws.getRow(3).height = 26;
  ws.getRow(4).height = 32;
  ws.getRow(5).height = 10;
  ws.addConditionalFormatting({ ref: 'G4', rules: reglasPorCobrar('$G$4') });

  // --- Encabezado de la tabla
  const encabezados = ['FECHA', 'PACIENTE', 'ORDEN', 'C. DE C.', 'VALOR', 'ABONADO', 'SALDO', 'ESTADO', 'FECHA DE PAGO'];
  const alineacion: ExcelJS.Alignment['horizontal'][] = ['center', 'left', 'center', 'center', 'right', 'right', 'right', 'center', 'center'];
  const filaEnc = ws.getRow(FILA_ENCABEZADO);
  filaEnc.height = 24;
  encabezados.forEach((texto, i) => {
    const celda = filaEnc.getCell(i + 1);
    celda.value = texto;
    celda.font = { name: FUENTE, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.encabezado } };
    celda.alignment = { vertical: 'middle', horizontal: alineacion[i], indent: i === 1 ? 1 : 0 };
  });

  // --- Una fila por remisión, más las filas libres (mismas fórmulas, formato y validación)
  const borde = { bottom: { style: 'thin' as const, color: { argb: C.borde } } };
  for (let i = 0; i < filas.length + FILAS_LIBRES; i += 1) {
    const n = PRIMERA + i;
    const l = filas[i];
    const fila = ws.getRow(n);
    fila.height = 18;

    const pago = l ? fechaDePago(l) : null;
    if (l) {
      fila.getCell(COL.fecha).value = soloDia(l.fecha);
      fila.getCell(COL.paciente).value = l.paciente ?? '';
      fila.getCell(COL.orden).value = l.ordenTrabajo ?? l.noOrden ?? '';
      // El número de remisión va como número (no como texto): así Excel no marca la celda con el triángulo verde
      fila.getCell(COL.cc).value = l.tipo === 'ELECTRONICA' ? etiquetaRemision(l) : l.numero;
      fila.getCell(COL.valor).value = l.total;
      if (pago) fila.getCell(COL.pago).value = pago;
      if (!l.pagada && l.abonado > 0) fila.getCell(COL.abonado).value = l.abonado;
    }

    // Estado y saldo salen de VALOR, ABONADO y FECHA DE PAGO (vacíos si no hay nada en la fila)
    const saldo = !l ? '' : l.pagada ? 0 : l.total - l.abonado;
    fila.getCell(COL.estado).value = {
      formula: formulaEstado(n),
      result: !l ? '' : l.pagada ? 'PAGADA' : l.abonado > 0 ? 'PARCIAL' : 'PENDIENTE',
    };
    fila.getCell(COL.saldo).value = { formula: formulaSaldo(n), result: saldo };
    fila.getCell(COL.abonado).dataValidation = {
      type: 'decimal',
      operator: 'between',
      allowBlank: true,
      formulae: [0, `N(${COL.valor}${n})`],
      showErrorMessage: true,
      errorStyle: 'stop',
      errorTitle: 'Abono no válido',
      error: 'El abono debe estar entre 0 y el VALOR de la remisión.',
    };
    fila.getCell(COL.pago).dataValidation = {
      type: 'date',
      operator: 'between',
      allowBlank: true,
      formulae: [new Date(Date.UTC(2000, 0, 1)), new Date(Date.UTC(2100, 11, 31))],
      showInputMessage: true,
      promptTitle: 'Fecha de pago',
      prompt: 'Fecha (dd/mm/aaaa) en que quedó pagada por completo. Para un pago parcial usa ABONADO.',
      showErrorMessage: true,
      errorStyle: 'stop',
      errorTitle: 'Fecha no válida',
      error: 'Escribe una fecha (por ejemplo 25/11/2026) o deja la celda vacía.',
    };

    CLAVES.forEach((key, k) => {
      const celda = fila.getCell(COL[key]);
      celda.font = { name: FUENTE, size: 10, ...(key === 'estado' ? { bold: true } : {}) };
      celda.alignment = {
        vertical: 'middle',
        horizontal: alineacion[k],
        indent: key === 'paciente' || key === 'saldo' ? 1 : 0,
        // Un nombre más largo que la columna se reduce en vez de cortarse
        shrinkToFit: key === 'paciente' && String(celda.value ?? '').length > anchos.paciente - 2,
      };
      celda.border = borde;
      if (key === 'fecha' || key === 'pago') celda.numFmt = FECHA;
      if (key === 'cc') celda.numFmt = '0';
      if (key === 'valor' || key === 'abonado' || key === 'saldo') celda.numFmt = MONEDA;
    });
  }

  // Solo la columna FECHA tiene filtro (para ver un rango de fechas, un mes o un año)
  ws.autoFilter = { from: { row: FILA_ENCABEZADO, column: 1 }, to: { row: ultima, column: 1 } };

  // --- Colores con formato condicional (se recalculan al editar). La regla creada antes tiene prioridad.
  const es = (estado: string) => `$${COL.estado}${PRIMERA}="${estado}"`;
  ws.addConditionalFormatting({
    ref: `${COL.estado}${PRIMERA}:${COL.estado}${ultima}`,
    rules: [
      regla(es('PENDIENTE'), { fondo: C.pendienteFondo, texto: 'FFFFFFFF', negrita: true }),
      regla(es('PARCIAL'), { fondo: C.parcialFondo, texto: 'FFFFFFFF', negrita: true }),
      regla(es('PAGADA'), { fondo: C.verdeFondo, texto: C.verdeTexto, negrita: true }),
    ],
  });
  ws.addConditionalFormatting({
    ref: `${COL.abonado}${PRIMERA}:${COL.abonado}${ultima}`,
    rules: [regla(es('PARCIAL'), { fondo: C.filaParcial, texto: C.azulTexto, negrita: true })],
  });
  ws.addConditionalFormatting({
    ref: `A${PRIMERA}:${ULTIMA_COL}${ultima}`,
    rules: [regla(es('PENDIENTE'), { fondo: C.filaPendiente }), regla(es('PARCIAL'), { fondo: C.filaParcial })],
  });

  paginaImpresion(ws, FILA_ENCABEZADO, ultimaDato + 5, ULTIMA_COL, 'landscape');
  return { hoja: nombreHoja, cliente: cuenta.cliente, remitido, pagado, abonado, pendientes };
}

// ------------------------------------------------------------------ Libro
/**
 * Excel de las cuentas de estado: hoja RESUMEN al inicio y una hoja por cliente, con una fila por remisión.
 * ESTADO y SALDO salen de VALOR, ABONADO y FECHA DE PAGO; los totales son fórmulas, así que todo se actualiza al editar el archivo.
 */
export async function generarCuentasExcel(clientes: ClienteCuenta[], generadoEn: Date = new Date()): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.calcProperties = { fullCalcOnLoad: true }; // Excel recalcula todo al abrir (los valores guardados son solo de respaldo)
  wb.creator = 'LabTrace';
  wb.created = generadoEn;
  const resumen = wb.addWorksheet(NOMBRE_RESUMEN, {
    views: [{ state: 'frozen', ySplit: 4, showGridLines: false }],
    properties: { defaultRowHeight: 18 },
  });
  const usados = new Set<string>([NOMBRE_RESUMEN.toLowerCase(), 'history']);

  const conRemisiones = clientes.filter((c) => c.remisiones.length > 0);
  const hojas = conRemisiones.map((cuenta) => hojaCliente(wb, nombreDeHoja(cuenta.cliente, usados), cuenta, generadoEn));
  // Clientes con más por cobrar primero
  hojas.sort((a, b) => porCobrarDe(b) - porCobrarDe(a) || a.cliente.localeCompare(b.cliente, 'es'));

  const fuente = { font: { name: FUENTE, size: 10 } };
  const anchoCliente = ancho('CLIENTE', [...hojas.map((h) => h.cliente), 'TOTAL GENERAL'], 34, 60);
  resumen.columns = [
    { key: 'cliente', width: anchoCliente, style: fuente },
    { key: 'remitido', width: 20, style: fuente },
    { key: 'pagado', width: 20, style: fuente },
    { key: 'abonado', width: 20, style: fuente },
    { key: 'porCobrar', width: 20, style: fuente },
    { key: 'pendientes', width: 18, style: fuente },
  ];

  resumen.mergeCells('A1:F1');
  const titulo = resumen.getCell('A1');
  titulo.value = 'Resumen de cuentas de estado';
  titulo.font = { name: FUENTE, size: 16, bold: true, color: { argb: C.encabezado } };
  titulo.alignment = { vertical: 'middle' };
  resumen.getRow(1).height = 28;
  resumen.mergeCells('A2:F2');
  const generado = resumen.getCell('A2');
  generado.value = `Generado el ${fechaTexto(generadoEn)}`;
  generado.font = { name: FUENTE, size: 10, color: { argb: C.grisSuave } };
  resumen.getRow(3).height = 8;

  const encabezados = ['CLIENTE', 'TOTAL REMITIDO', 'TOTAL PAGADO', 'TOTAL ABONADO', 'POR COBRAR', 'REM. PENDIENTES'];
  const filaEnc = resumen.getRow(4);
  filaEnc.height = 24;
  encabezados.forEach((texto, i) => {
    const celda = filaEnc.getCell(i + 1);
    celda.value = texto;
    celda.font = { name: FUENTE, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.encabezado } };
    celda.alignment = { vertical: 'middle', horizontal: i === 0 ? 'left' : 'right', indent: i === 0 ? 1 : 0 };
  });

  const borde = { bottom: { style: 'thin' as const, color: { argb: C.borde } } };
  const primera = 5;
  hojas.forEach((h, i) => {
    const n = primera + i;
    const ref = referencia(h.hoja);
    const rango = (col: string) => `${ref}!$${col}$${PRIMERA}:$${col}$${LIMITE}`;
    const fila = resumen.getRow(n);
    fila.height = 18;
    fila.getCell(1).value = { text: h.cliente, hyperlink: `#${ref}!A1` };
    fila.getCell(1).font = { name: FUENTE, size: 10, underline: true, color: { argb: C.enlace } };
    fila.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, shrinkToFit: h.cliente.length > anchoCliente - 3 };
    fila.getCell(2).value = { formula: formulaRemitido(rango), result: h.remitido };
    fila.getCell(3).value = { formula: formulaPagado(rango), result: h.pagado };
    fila.getCell(4).value = { formula: formulaAbonado(rango), result: h.abonado };
    fila.getCell(5).value = { formula: formulaPorCobrar(rango), result: porCobrarDe(h) };
    fila.getCell(6).value = { formula: formulaPendientes(rango), result: h.pendientes };
    for (let c = 1; c <= 6; c += 1) {
      const celda = fila.getCell(c);
      celda.border = borde;
      if (c >= 2) {
        celda.alignment = { vertical: 'middle', horizontal: 'right' };
        celda.font = { name: FUENTE, size: 10, ...(c === 5 ? { bold: true } : {}), ...(c === 4 ? { color: { argb: C.azulTexto } } : {}) };
      }
      if (c >= 2 && c <= 5) celda.numFmt = MONEDA;
    }
  });

  let ultima = primera + hojas.length - 1;
  if (hojas.length === 0) {
    resumen.getRow(primera).getCell(1).value = 'No hay remisiones vigentes para mostrar.';
    resumen.getRow(primera).getCell(1).font = { name: FUENTE, size: 10, italic: true, color: { argb: C.grisSuave } };
  } else {
    const t = ultima + 1;
    const total = resumen.getRow(t);
    total.height = 22;
    total.getCell(1).value = 'TOTAL GENERAL';
    const suma = (col: string, valor: number) => ({ formula: `SUM(${col}${primera}:${col}${t - 1})`, result: valor });
    total.getCell(2).value = suma('B', hojas.reduce((a, h) => a + h.remitido, 0));
    total.getCell(3).value = suma('C', hojas.reduce((a, h) => a + h.pagado, 0));
    total.getCell(4).value = suma('D', hojas.reduce((a, h) => a + h.abonado, 0));
    total.getCell(5).value = suma('E', hojas.reduce((a, h) => a + porCobrarDe(h), 0));
    total.getCell(6).value = suma('F', hojas.reduce((a, h) => a + h.pendientes, 0));
    for (let c = 1; c <= 6; c += 1) {
      const celda = total.getCell(c);
      celda.font = { name: FUENTE, size: 11, bold: true, ...(c === 4 ? { color: { argb: C.azulTexto } } : {}) };
      celda.border = { top: { style: 'medium', color: { argb: C.gris } } };
      celda.alignment = { vertical: 'middle', horizontal: c === 1 ? 'left' : 'right', indent: c === 1 ? 1 : 0 };
      if (c >= 2 && c <= 5) celda.numFmt = MONEDA;
    }
    ultima = t;
  }
  // Lo que falta por cobrar se pinta según su valor: rojo si es mayor que 0, verde si es 0
  resumen.addConditionalFormatting({ ref: `E${primera}:E${Math.max(ultima, primera)}`, rules: reglasPorCobrar(`$E${primera}`) });

  paginaImpresion(resumen, 4, Math.max(ultima, primera) + 1, 'F');
  return Buffer.from(await wb.xlsx.writeBuffer());
}

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { todayLocal } from '../common/date-only';
import { PrismaService } from '../prisma/prisma.service';
import { generarCuentasExcel } from './cuentas-excel';

export function validarPeriodo(anio: number, mes: number) {
  if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) throw new BadRequestException('El año no es válido');
  if (!Number.isInteger(mes) || mes < 1 || mes > 12) throw new BadRequestException('El mes no es válido');
}

/** Filtro de fecha del mes; sin periodo (todas las cuentas) no se filtra */
const filtroFecha = (anio?: number, mes?: number) =>
  anio === undefined || mes === undefined
    ? {}
    : { fecha: { gte: new Date(Date.UTC(anio, mes - 1, 1)), lt: new Date(Date.UTC(anio, mes, 1)) } };

const validarSiHay = (anio?: number, mes?: number) => {
  if (anio !== undefined && mes !== undefined) validarPeriodo(anio, mes);
};

/**
 * Cuenta de cobro = remisiones (no anuladas) de un cliente en un mes.
 * Los totales se calculan con las remisiones y el pago se marca en cada remisión:
 * la cuenta está «pagada» cuando todas sus remisiones lo están.
 */
@Injectable()
export class CuentasCobroService {
  constructor(private readonly prisma: PrismaService) {}

  async listar(anio?: number, mes?: number) {
    validarSiHay(anio, mes);
    const remisiones = await this.prisma.remision.findMany({
      where: { anulada: false, ...filtroFecha(anio, mes) },
      include: {
        items: true,
        caso: {
          select: {
            codigo: true,
            pacienteNombre: true,
            doctorNombre: true,
            cliente: { select: { id: true, nombre: true } },
          },
        },
      },
      orderBy: [{ numero: 'asc' }, { tipo: 'asc' }],
    });

    const grupos = new Map<number, { clienteId: number; cliente: string; remisiones: ReturnType<CuentasCobroService['linea']>[] }>();
    for (const r of remisiones) {
      const c = r.caso.cliente;
      if (!grupos.has(c.id)) grupos.set(c.id, { clienteId: c.id, cliente: c.nombre, remisiones: [] });
      grupos.get(c.id)!.remisiones.push(this.linea(r));
    }
    return [...grupos.values()]
      .map((g) => {
        const total = g.remisiones.reduce((a, l) => a + l.total, 0);
        const pagado = g.remisiones.reduce((a, l) => a + (l.pagada ? l.total : l.abonado), 0);
        const pagadas = g.remisiones.filter((l) => l.pagada).length;
        return {
          ...g,
          total,
          totalPagado: pagado,
          pagadas,
          pagada: pagadas === g.remisiones.length,
        };
      })
      .sort((a, b) => a.cliente.localeCompare(b.cliente, 'es'));
  }

  /** Excel con todas las remisiones vigentes (todos los meses): una hoja por cliente y un RESUMEN */
  async excel() {
    const cuentas = await this.listar();
    return { buffer: await generarCuentasExcel(cuentas), filename: `CUENTAS_${todayLocal()}.xlsx` };
  }

  /**
   * Guarda el estado de pago de las remisiones vigentes de un cliente en el mes:
   * las que vienen en `pagadas` quedan pagadas y todas las demás pendientes.
   */
  async guardarPagos(clienteId: number, anio: number | undefined, mes: number | undefined, pagadas: number[]) {
    validarSiHay(anio, mes);
    const cliente = await this.prisma.cliente.findUnique({ where: { id: clienteId }, select: { id: true } });
    if (!cliente) throw new NotFoundException(`El cliente #${clienteId} no existe`);
    const vigentes = await this.prisma.remision.findMany({
      where: { anulada: false, ...filtroFecha(anio, mes), caso: { clienteId } },
      select: { id: true, pagada: true },
    });
    if (vigentes.length === 0) throw new BadRequestException('Ese cliente no tiene remisiones vigentes en el periodo');
    const validas = new Set(vigentes.map((r) => r.id));
    if (pagadas.some((id) => !validas.has(id))) {
      throw new BadRequestException('Hay remisiones que no pertenecen a esta cuenta de estado');
    }
    const marcar = new Set(pagadas);
    const aPagar = vigentes.filter((r) => marcar.has(r.id) && !r.pagada).map((r) => r.id);
    const aPendiente = vigentes.filter((r) => !marcar.has(r.id) && r.pagada).map((r) => r.id);
    await this.prisma.$transaction([
      this.prisma.remision.updateMany({ where: { id: { in: aPagar } }, data: { pagada: true, pagadaEn: new Date(), abonado: 0 } }),
      this.prisma.remision.updateMany({ where: { id: { in: aPendiente } }, data: { pagada: false, pagadaEn: null, abonado: 0 } }),
    ]);
    return { pagadas: marcar.size, pendientes: vigentes.length - marcar.size };
  }

  /**
   * Reparte un abono entre las remisiones elegidas, en el orden en que llegan en `ids` (el que se vio en pantalla).
   * Las que se cubren quedan pagadas; si el dinero no alcanza para una, queda con un abono parcial.
   */
  async abonar(clienteId: number, monto: number, ids: number[]) {
    return this.prisma.$transaction(async (tx) => {
      const encontradas = await tx.remision.findMany({
        where: { id: { in: ids }, anulada: false, pagada: false, caso: { clienteId } },
        include: { items: true },
      });
      if (encontradas.length !== ids.length) {
        throw new BadRequestException('Hay remisiones que ya están pagadas o no pertenecen a este cliente. Actualiza la cuenta');
      }
      const porId = new Map(encontradas.map((r) => [r.id, r]));
      const elegidas = ids.map((id) => porId.get(id)!);
      let resto = monto;
      let pagadas = 0;
      let parciales = 0;
      for (const r of elegidas) {
        const total = r.items.reduce((a, i) => a + i.cantidad * i.valorUnitario, 0);
        const aplicado = Math.min(resto, total - r.abonado);
        if (aplicado <= 0) throw new BadRequestException('El abono no alcanza para todas las remisiones elegidas');
        resto -= aplicado;
        const completa = r.abonado + aplicado >= total;
        // La condición sobre pagada/abonado evita sumar dos veces si otro equipo guardó entretanto
        const { count } = await tx.remision.updateMany({
          where: { id: r.id, anulada: false, pagada: false, abonado: r.abonado },
          data: completa ? { pagada: true, pagadaEn: new Date(), abonado: 0 } : { abonado: r.abonado + aplicado },
        });
        if (count !== 1) throw new BadRequestException('La cuenta cambió mientras se guardaba el abono. Inténtalo de nuevo');
        if (completa) pagadas += 1;
        else parciales += 1;
      }
      if (resto > 0) throw new BadRequestException('El abono supera el saldo de las remisiones elegidas');
      return { pagadas, parciales };
    }, { timeout: 30000 });
  }

  /** Deshace los abonos parciales de una remisión: vuelve a deber su total */
  async quitarAbono(clienteId: number, remisionId: number) {
    const { count } = await this.prisma.remision.updateMany({
      where: { id: remisionId, anulada: false, pagada: false, abonado: { gt: 0 }, caso: { clienteId } },
      data: { abonado: 0 },
    });
    if (count !== 1) throw new BadRequestException('Esa remisión no tiene un abono que quitar');
    return { id: remisionId };
  }

  private linea(r: {
    id: number;
    numero: number;
    tipo: string;
    fecha: Date;
    noOrden: string | null;
    pacienteNombre: string | null;
    doctorNombre: string | null;
    pagada: boolean;
    pagadaEn: Date | null;
    abonado: number;
    items: { cantidad: number; valorUnitario: number }[];
    caso: {
      pacienteNombre: string | null;
      doctorNombre: string | null;
      codigo: string;
    };
  }) {
    return {
      id: r.id,
      numero: r.numero,
      tipo: r.tipo,
      fecha: r.fecha,
      noOrden: r.noOrden,
      doctor: r.doctorNombre ?? r.caso.doctorNombre,
      ordenTrabajo: r.caso.codigo,
      paciente: r.pacienteNombre ?? r.caso.pacienteNombre,
      total: r.items.reduce((acc, i) => acc + i.cantidad * i.valorUnitario, 0),
      pagada: r.pagada,
      pagadaEn: r.pagadaEn,
      abonado: r.pagada ? 0 : r.abonado,
    };
  }
}

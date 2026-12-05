import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { dateOnlyToUtc, todayLocal } from '../common/date-only';
import { PrismaService } from '../prisma/prisma.service';
import { esProtesis } from '../productos/es-protesis';
import { ordenarPorTipo, tipoDeProducto } from '../productos/tipo-producto';
import { CreateRemisionDto, TipoRemision } from './dto/create-remision.dto';
import { UpdateRemisionDto } from './dto/update-remision.dto';
import { totalEnLetras } from './numero-letras';
import { generarRemisionExcel } from './remision-excel';

const REMISION_INCLUDE = {
  caso: {
    select: {
      id: true,
      codigo: true,
      doctorNombre: true,
      pacienteNombre: true,
      estado: true,
      archivado: true,
      fechaIngreso: true,
      fechaEntregaEstimada: true,
      creadoEn: true,
      cliente: { select: { id: true, nombre: true } },
    },
  },
  items: { orderBy: { id: 'asc' }, include: { producto: { select: { tipo: true, categoria: true } } } },
} satisfies Prisma.RemisionInclude;

type RemisionConItems = Prisma.RemisionGetPayload<{ include: typeof REMISION_INCLUDE }>;
const MAX_NUMERO_REMISION = 2147483647;

export interface FiltrosRemisiones {
  casoId?: number;
  clienteId?: number;
  desde?: string;
  hasta?: string;
  limit?: number;
  offset?: number;
}

@Injectable()
export class RemisionesService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(filtros: FiltrosRemisiones = {}) {
    const where: Prisma.RemisionWhereInput = {};
    if (filtros.casoId) where.casoId = filtros.casoId;
    if (filtros.clienteId) where.caso = { clienteId: filtros.clienteId };
    if (filtros.desde || filtros.hasta) {
      where.fecha = {
        ...(filtros.desde ? { gte: dateOnlyToUtc(filtros.desde) } : {}),
        ...(filtros.hasta ? { lte: dateOnlyToUtc(filtros.hasta) } : {}),
      };
    }
    const remisiones = await this.prisma.remision.findMany({
      where,
      include: REMISION_INCLUDE,
      orderBy: [{ numero: 'desc' }, { tipo: 'asc' }],
      ...(filtros.limit ? { take: Math.min(filtros.limit, 500) } : {}),
      ...(filtros.offset ? { skip: filtros.offset } : {}),
    });
    return remisiones.map((r) => this.withTotal(r));
  }

  async findOne(id: number) {
    return this.withTotal(await this.getOrFail(id));
  }

  async siguienteNumero(tipo: TipoRemision = TipoRemision.NORMAL) {
    return { siguiente: await this.nextNumero(tipo) };
  }

  async create(dto: CreateRemisionDto) {
    const caso = await this.prisma.caso.findUnique({
      where: { id: dto.casoId },
      select: {
        id: true,
        codigo: true,
        estado: true,
        fechaEntregaEstimada: true,
        pacienteNombre: true,
        doctorNombre: true,
        cliente: { select: { nombre: true } },
      },
    });
    if (!caso) throw new NotFoundException(`El caso #${dto.casoId} no existe`);
    await this.verificarCasoSinRemision(caso.id);

    const ids = dto.items.map((i) => i.productoId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Hay productos repetidos en la remisión');
    }
    const productos = await this.prisma.producto.findMany({
      where: { id: { in: ids }, activo: true },
    });
    if (productos.length !== ids.length) {
      throw new BadRequestException('Uno o más productos no existen o están inactivos');
    }
    const sinPrecio = productos.find((p) => p.valor <= 0);
    if (sinPrecio) {
      throw new BadRequestException(`El producto "${sinPrecio.descripcion}" no tiene precio en la lista`);
    }
    const porId = new Map(productos.map((p) => [p.id, p]));

    const tipo = dto.tipo ?? TipoRemision.NORMAL;
    const numero = dto.numero ?? await this.nextNumero(tipo);
    if (numero === null) {
      throw new BadRequestException(
        await this.prisma.remision.count({ where: { tipo } }) === 0
          ? `Indica el número de la primera remisión ${tipo === TipoRemision.ELECTRONICA ? 'electrónica' : 'de cuenta de cobro'}`
          : 'No hay números de remisión disponibles',
      );
    }
    const existing = await this.prisma.remision.findUnique({
      where: { tipo_numero: { tipo, numero } },
      select: { id: true },
    });
    if (existing) throw this.numeroDuplicado(numero, tipo);

    try {
      const yaFinalizado = caso.estado.toLocaleLowerCase('es') === 'finalizado';
      const [creada] = await this.prisma.$transaction([
        this.prisma.remision.create({
        data: {
          numero,
          tipo,
          casoId: caso.id,
          fecha: dateOnlyToUtc(dto.fecha ?? todayLocal()),
          noOrden: dto.noOrden?.trim() || caso.codigo,
          // Copia de los nombres: si luego se edita el caso, esta remisión no cambia (la clínica sale del cliente del caso)
          doctorNombre: caso.doctorNombre,
          pacienteNombre: caso.pacienteNombre,
          items: {
            create: ordenarPorTipo(dto.items, (i) => porId.get(i.productoId)!.tipo).map((item) => {
              const p = porId.get(item.productoId)!;
              return {
                productoId: p.id,
                descripcion: p.descripcion,
                cantidad: item.cantidad,
                ...this.reparto(item, p.categoria, p.descripcion),
                valorUnitario: p.valor,
              };
            }),
          },
        },
        include: REMISION_INCLUDE,
        }),
        // Facturar es entregar: si el caso aún no está finalizado se registra el movimiento de entrega, para que no dependa de que alguien lo recuerde
        ...(yaFinalizado
          ? []
          : [
              this.prisma.seguimiento.create({
                data: {
                  casoId: caso.id,
                  tipo: 'entrega',
                  descripcion: `Finalizado automáticamente al emitir la remisión N° ${tipo === TipoRemision.ELECTRONICA ? 'FE-' : ''}${numero}.`,
                  ...(caso.fechaEntregaEstimada ? { fechaEntregaEstimada: caso.fechaEntregaEstimada } : {}),
                },
              }),
              this.prisma.caso.update({ where: { id: caso.id }, data: { estado: 'Finalizado' } }),
            ]),
      ]);
      return this.withTotal(creada);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        String(error.meta?.target).includes('tipo') &&
        String(error.meta?.target).includes('numero')
      ) {
        throw this.numeroDuplicado(numero, tipo);
      }
      throw error;
    }
  }

  /**
   * Corrige una remisión: tipo, número, fecha, orden, nombres impresos y productos/cantidades.
   * Los productos que ya estaban conservan su precio original; los nuevos toman el precio vigente de la lista.
   * Una remisión anulada no se edita.
   */
  async update(id: number, dto: UpdateRemisionDto) {
    const actual = await this.getOrFail(id);
    if (actual.anulada) throw new BadRequestException('Una remisión anulada no se puede editar');

    const tipo = dto.tipo ?? actual.tipo as TipoRemision;
    const numero = dto.numero ?? actual.numero;
    const existente = await this.prisma.remision.findUnique({
      where: { tipo_numero: { tipo, numero } },
      select: { id: true },
    });
    if (existente && existente.id !== id) throw this.numeroDuplicado(numero, tipo);

    const data: Prisma.RemisionUpdateInput = { editadaEn: new Date() };
    let codigoCaso = actual.caso.codigo;
    if (dto.casoId !== undefined && dto.casoId !== actual.casoId) {
      const casoNuevo = await this.prisma.caso.findUnique({ where: { id: dto.casoId }, select: { id: true, codigo: true } });
      if (!casoNuevo) throw new NotFoundException(`El caso #${dto.casoId} no existe`);
      await this.verificarCasoSinRemision(casoNuevo.id);
      data.caso = { connect: { id: casoNuevo.id } };
      codigoCaso = casoNuevo.codigo;
    }
    if (dto.tipo !== undefined) data.tipo = tipo;
    if (dto.numero !== undefined) data.numero = numero;
    if (dto.fecha !== undefined) data.fecha = dateOnlyToUtc(dto.fecha);
    if (dto.noOrden !== undefined) data.noOrden = dto.noOrden.trim() || codigoCaso;
    if (dto.doctorNombre !== undefined) data.doctorNombre = dto.doctorNombre.trim() || null;
    if (dto.pacienteNombre !== undefined) data.pacienteNombre = dto.pacienteNombre.trim() || null;

    let nuevasLineas: Prisma.RemisionItemCreateManyInput[] | null = null;
    if (dto.items) {
      const ids = dto.items.map((i) => i.productoId);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Hay productos repetidos en la remisión');
      const previos = new Map(actual.items.filter((i) => i.productoId !== null).map((i) => [i.productoId as number, i]));
      const nuevosIds = ids.filter((pid) => !previos.has(pid));
      const productos = nuevosIds.length
        ? await this.prisma.producto.findMany({ where: { id: { in: nuevosIds }, activo: true } })
        : [];
      if (productos.length !== nuevosIds.length) {
        throw new BadRequestException('Uno o más productos no existen o están inactivos');
      }
      const sinPrecio = productos.find((p) => p.valor <= 0);
      if (sinPrecio) throw new BadRequestException(`El producto "${sinPrecio.descripcion}" no tiene precio en la lista`);
      const porId = new Map(productos.map((p) => [p.id, p]));
      // La categoría de todas las líneas (también las ya existentes, aunque estén inactivas) decide si es prótesis
      const categorias = new Map(
        (await this.prisma.producto.findMany({ where: { id: { in: ids } }, select: { id: true, categoria: true, tipo: true } }))
          .map((p) => [p.id, p]),
      );
      nuevasLineas = ordenarPorTipo(dto.items, (i) => categorias.get(i.productoId)?.tipo ?? 'ADICIONAL').map((item) => {
        const previo = previos.get(item.productoId);
        const p = porId.get(item.productoId);
        const descripcion = previo?.descripcion ?? p!.descripcion;
        return {
          remisionId: id,
          productoId: item.productoId,
          descripcion,
          cantidad: item.cantidad,
          ...this.reparto(item, categorias.get(item.productoId)?.categoria ?? '', descripcion),
          valorUnitario: previo?.valorUnitario ?? p!.valor,
        };
      });
    }

    // El dinero ya recibido no se pierde al cambiar el total de una remisión
    if (nuevasLineas && (actual.pagada || actual.abonado > 0)) {
      const totalNuevo = nuevasLineas.reduce((a, l) => a + l.cantidad * l.valorUnitario, 0);
      if (actual.pagada) {
        // Si sube, lo que estaba pagado queda como abono y solo se debe la diferencia; si baja, sigue pagada
        const totalActual = actual.items.reduce((a, l) => a + l.cantidad * l.valorUnitario, 0);
        if (totalNuevo > totalActual) {
          data.pagada = false;
          data.pagadaEn = null;
          data.abonado = totalActual;
        }
      } else if (totalNuevo < actual.abonado) {
        throw new BadRequestException(
          'El nuevo total es menor que lo ya abonado a esta remisión. Quita primero el abono desde la cuenta de estado',
        );
      } else if (totalNuevo === actual.abonado) {
        data.pagada = true;
        data.pagadaEn = new Date();
        data.abonado = 0;
      }
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        if (nuevasLineas) {
          await tx.remisionItem.deleteMany({ where: { remisionId: id } });
          await tx.remisionItem.createMany({ data: nuevasLineas });
        }
        await tx.remision.update({ where: { id }, data });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        String(error.meta?.target).includes('numero')
      ) {
        throw this.numeroDuplicado(numero, tipo);
      }
      throw error;
    }
    return this.withTotal(await this.getOrFail(id));
  }

  async anular(id: number) {
    const resultado = await this.prisma.remision.updateMany({
      where: { id, anulada: false, abonado: 0 },
      data: { anulada: true, anuladaEn: new Date() },
    });
    if (resultado.count === 0) {
      const remision = await this.getOrFail(id);
      if (remision.anulada) throw new BadRequestException('La remisión ya está anulada');
      throw new BadRequestException('La remisión tiene un abono. Quítalo primero desde la cuenta de estado del cliente');
    }
    return this.withTotal(await this.getOrFail(id));
  }

  /** Deshace una anulación hecha por error: la remisión vuelve a estar vigente con su mismo número */
  async reactivar(id: number) {
    const remision = await this.getOrFail(id);
    if (remision.anulada) await this.verificarCasoSinRemision(remision.casoId);
    const resultado = await this.prisma.remision.updateMany({
      where: { id, anulada: true },
      data: { anulada: false, anuladaEn: null, editadaEn: new Date() },
    });
    if (resultado.count === 0) {
      await this.getOrFail(id);
      throw new BadRequestException('La remisión no está anulada');
    }
    return this.withTotal(await this.getOrFail(id));
  }

  /** Borra definitivamente una remisión ya anulada (con sus líneas); su número queda libre */
  async remove(id: number) {
    const remision = await this.getOrFail(id);
    if (!remision.anulada) throw new BadRequestException('Solo se puede eliminar una remisión anulada');
    await this.prisma.remision.delete({ where: { id } });
    return { id, eliminada: true };
  }

  /** Excel con el formato del laboratorio */
  async excel(id: number) {
    const r = await this.getOrFail(id);
    const buffer = await generarRemisionExcel({
      numero: r.tipo === TipoRemision.ELECTRONICA ? `FE-${r.numero}` : r.numero,
      fecha: r.fecha,
      clinica: r.caso.cliente.nombre,
      doctor: r.doctorNombre ?? r.caso.doctorNombre ?? '',
      paciente: r.pacienteNombre ?? r.caso.pacienteNombre ?? '',
      noOrden: r.noOrden ?? r.caso.codigo,
      anulada: r.anulada,
      items: this.ordenados(r).map((i) => ({
        tipo: i.producto?.tipo ?? tipoDeProducto(i.producto?.categoria ?? '', i.descripcion),
        cantidad: i.cantidad,
        descripcion: i.descripcion,
        cantidadSuperior: i.cantidadSuperior,
        cantidadInferior: i.cantidadInferior,
        valorUnitario: i.valorUnitario,
      })),
    });
    const etiqueta = r.tipo === TipoRemision.ELECTRONICA ? `FE-${r.numero}` : `No_${r.numero}`;
    return { buffer, filename: `REMISION_${etiqueta}.xlsx` };
  }

  // ---------------------------------------------------------------- HELPERS

  private async getOrFail(id: number) {
    const r = await this.prisma.remision.findUnique({ where: { id }, include: REMISION_INCLUDE });
    if (!r) throw new NotFoundException(`La remisión #${id} no existe`);
    return r;
  }

  /** Un caso solo puede tener una remisión vigente (las anuladas no cuentan) */
  private async verificarCasoSinRemision(casoId: number) {
    const vigente = await this.prisma.remision.findFirst({
      where: { casoId, anulada: false },
      select: { numero: true, tipo: true },
    });
    if (!vigente) return;
    const etiqueta = vigente.tipo === TipoRemision.ELECTRONICA ? `FE-${vigente.numero}` : String(vigente.numero);
    throw new BadRequestException(`El caso ya tiene la remisión N° ${etiqueta}. Anúlala antes de crear o asignarle otra`);
  }

  /** Prótesis: el reparto es opcional, pero si se indica las superiores más las inferiores deben sumar la cantidad. Los demás productos no llevan reparto. */
  private reparto(
    item: { cantidad: number; cantidadSuperior?: number; cantidadInferior?: number },
    categoria: string,
    descripcion: string,
  ) {
    if (!esProtesis(categoria)) return { cantidadSuperior: 0, cantidadInferior: 0 };
    const cantidadSuperior = item.cantidadSuperior ?? 0;
    const cantidadInferior = item.cantidadInferior ?? 0;
    const indicado = cantidadSuperior + cantidadInferior;
    if (indicado !== 0 && indicado !== item.cantidad) {
      throw new BadRequestException(
        `En "${descripcion}" las superiores (${cantidadSuperior}) más las inferiores (${cantidadInferior}) deben sumar ${item.cantidad}`,
      );
    }
    return { cantidadSuperior, cantidadInferior };
  }

  /** Bases, prótesis y adicionales, también en remisiones guardadas antes de existir esta regla */
  private ordenados(r: RemisionConItems) {
    return ordenarPorTipo(r.items, (i) => i.producto?.tipo ?? tipoDeProducto(i.producto?.categoria ?? '', i.descripcion));
  }

  private withTotal(r: RemisionConItems) {
    const items = this.ordenados(r);
    const total = items.reduce((acc, i) => acc + i.cantidad * i.valorUnitario, 0);
    return { ...r, items, total, totalEnLetras: totalEnLetras(total) };
  }

  private async nextNumero(tipo: TipoRemision): Promise<number | null> {
    const ultima = await this.prisma.remision.aggregate({ where: { tipo }, _max: { numero: true } });
    if (ultima._max.numero === null) return null;
    return ultima._max.numero < MAX_NUMERO_REMISION ? ultima._max.numero + 1 : null;
  }

  private numeroDuplicado(numero: number, tipo: TipoRemision) {
    const etiqueta = tipo === TipoRemision.ELECTRONICA ? `FE-${numero}` : String(numero);
    return new BadRequestException(`El número de remisión ${etiqueta} ya existe`);
  }
}

import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, StreamableFile } from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsInt, Max, Min } from 'class-validator';
import { CuentasCobroService } from './cuentas-cobro.service';

class PagosDto {
  /** Ids de las remisiones que quedan pagadas; el resto de la cuenta queda pendiente */
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  pagadas!: number[];
}

class AbonoDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  monto!: number;

  /** Ids de las remisiones entre las que se reparte el abono, en el orden en que deben pagarse */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsInt({ each: true })
  remisiones!: number[];
}

@Controller('cuentas-cobro')
export class CuentasCobroController {
  constructor(private readonly cuentas: CuentasCobroService) {}

  /** GET /cuentas-cobro?anio=2026&mes=10 · GET /cuentas-cobro?todas=1 (todos los meses) */
  @Get()
  listar(@Query('anio') anio: string, @Query('mes') mes: string, @Query('todas') todas?: string) {
    if (todas === '1') return this.cuentas.listar();
    const hoy = new Date();
    return this.cuentas.listar(
      anio ? Number(anio) : hoy.getFullYear(),
      mes ? Number(mes) : hoy.getMonth() + 1,
    );
  }

  /** GET /cuentas-cobro/excel: todas las remisiones vigentes y su estado de pago en un .xlsx (una hoja por cliente) */
  @Get('excel')
  async excel() {
    const { buffer, filename } = await this.cuentas.excel();
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: `attachment; filename="${filename}"`,
    });
  }

  /** POST /cuentas-cobro/:clienteId/abonos  { monto, remisiones } */
  @Post(':clienteId/abonos')
  abonar(@Param('clienteId', ParseIntPipe) clienteId: number, @Body() dto: AbonoDto) {
    return this.cuentas.abonar(clienteId, dto.monto, dto.remisiones);
  }

  /** DELETE /cuentas-cobro/:clienteId/abonos/:remisionId — quita el abono parcial de una remisión */
  @Delete(':clienteId/abonos/:remisionId')
  quitarAbono(@Param('clienteId', ParseIntPipe) clienteId: number, @Param('remisionId', ParseIntPipe) remisionId: number) {
    return this.cuentas.quitarAbono(clienteId, remisionId);
  }

  /** PATCH /cuentas-cobro/:clienteId/pagos — igual, pero con las remisiones de todos los meses */
  @Patch(':clienteId/pagos')
  pagosTodas(@Param('clienteId', ParseIntPipe) clienteId: number, @Body() dto: PagosDto) {
    return this.cuentas.guardarPagos(clienteId, undefined, undefined, dto.pagadas);
  }

  /** PATCH /cuentas-cobro/:clienteId/:anio/:mes/pagos — guarda cuáles remisiones del mes están pagadas */
  @Patch(':clienteId/:anio/:mes/pagos')
  pagos(
    @Param('clienteId', ParseIntPipe) clienteId: number,
    @Param('anio', ParseIntPipe) anio: number,
    @Param('mes', ParseIntPipe) mes: number,
    @Body() dto: PagosDto,
  ) {
    return this.cuentas.guardarPagos(clienteId, anio, mes, dto.pagadas);
  }
}

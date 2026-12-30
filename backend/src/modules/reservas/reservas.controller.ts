import { Body, Controller, Get, Header, Param, Patch, Post, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { RolesGuard } from '../../common/guards/roles.guard'
import { Roles } from '../../common/decorators/roles.decorator'
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator'
import { ReservasService } from './reservas.service'

const FECHA = /^\d{4}-\d{2}-\d{2}$/

class BloqueDto {
  @IsInt() @Min(0) @Max(6) weekday!: number
  @IsInt() @Min(0) @Max(23) hour!: number
}

class CrearReservaDto {
  @IsString() @MinLength(2) @MaxLength(120) nombre!: string
  @IsOptional() @IsString() @MaxLength(30) telefono?: string
  @IsOptional() @IsString() @MaxLength(60) userId?: string
  @IsString() planId!: string
  @IsString() teacherId!: string
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(7) @ValidateNested({ each: true }) @Type(() => BloqueDto) blocks!: BloqueDto[]
  @Matches(FECHA) startsOn!: string
  @IsOptional() @Matches(FECHA) holdUntil?: string
  @IsOptional() @IsString() @MaxLength(60) promotionId?: string
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) abonoCop?: number
  @IsOptional() @IsString() @MaxLength(500) nota?: string
}

class ExtenderDto {
  @Matches(FECHA) holdUntil!: string
}

class AbonoDto {
  @IsInt() @Min(0) @Max(100_000_000) abonoCop!: number
}

class NuevaCuentaDto {
  @IsString() @MinLength(3) @MaxLength(200) email!: string
  @IsString() @MinLength(2) @MaxLength(120) fullName!: string
  @IsString() @MinLength(3) @MaxLength(40) documento!: string
  @IsOptional() @IsString() @MaxLength(30) telefono?: string
}

class PagadaDto {
  @IsOptional() @IsString() @MinLength(1) studentId?: string
  @IsOptional() @ValidateNested() @Type(() => NuevaCuentaDto) nuevaCuenta?: NuevaCuentaDto
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/reservas')
export class AdminReservasController {
  constructor(private svc: ReservasService) {}

  /** @endpoint GET /api/v1/admin/reservas?estado=vigentes|todas|activa|pagada|vencida|cancelada */
  @Get()
  list(@Query('estado') estado?: string) { return this.svc.listar(estado) }

  /** @endpoint POST /api/v1/admin/reservas — devuelve { reserva, avisos } */
  @Post()
  create(@Body() dto: CrearReservaDto, @CurrentUser() u: AuthUser) {
    return this.svc.crear(dto, u.id)
  }

  /** @endpoint PATCH /api/v1/admin/reservas/:id/extender  { holdUntil } */
  @Patch(':id/extender')
  extend(@Param('id') id: string, @Body() dto: ExtenderDto) { return this.svc.extender(id, dto.holdUntil) }

  /** @endpoint POST /api/v1/admin/reservas/:id/cancelar */
  @Post(':id/cancelar')
  cancel(@Param('id') id: string) { return this.svc.cancelar(id) }

  /** @endpoint PATCH /api/v1/admin/reservas/:id/abono  { abonoCop } — 0 lo quita */
  @Patch(':id/abono')
  abono(@Param('id') id: string, @Body() dto: AbonoDto) { return this.svc.registrarAbono(id, dto.abonoCop) }

  /**
   * @endpoint POST /api/v1/admin/reservas/:id/pagada  { studentId } | { nuevaCuenta: { email, fullName, documento, telefono? } }
   * "Ya pagó por otro lado": traspasa el horario y activa el plan. Devuelve { planConservado, cuentaCreada, clasesCreadas, reserva }.
   */
  @Post(':id/pagada')
  paid(@Param('id') id: string, @Body() dto: PagadaDto) {
    return this.svc.marcarPagada(id, { studentId: dto.studentId, nuevaCuenta: dto.nuevaCuenta })
  }
}

/**
 * Lectura pública del link de pago. Con el límite por IP por defecto: el código
 * no se adivina, pero esto sigue siendo un endpoint sin sesión.
 */
@ApiTags('reservas')
@Controller('public/reservas')
export class PublicReservasController {
  constructor(private svc: ReservasService) {}

  /** @endpoint GET /api/v1/public/reservas/abono/:planId — cuánto cuesta separar el cupo hoy. */
  @Get('abono/:planId')
  @Header('Cache-Control', 'no-store')
  abono(@Param('planId') planId: string) { return this.svc.cotizarAbono(planId) }

  /** @endpoint GET /api/v1/public/reservas/:codigo */
  @Get(':codigo')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Header('Cache-Control', 'no-store')
  get(@Param('codigo') codigo: string) { return this.svc.resumenPublico(codigo) }
}

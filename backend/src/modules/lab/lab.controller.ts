import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { EnglishLevel } from '@prisma/client'
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { RolesGuard } from '../../common/guards/roles.guard'
import { ActiveSubscriptionGuard } from '../../common/guards/active-subscription.guard'
import { Roles } from '../../common/decorators/roles.decorator'
import { LabService } from './lab.service'

/** Solo se ofrecen Básico e Intermedio (avanzado queda fuera por ahora). */
const NIVELES = ['beginner', 'intermediate']
const MAX_HTML = 2 * 1024 * 1024

class CrearJuegoDto {
  @IsString() @MinLength(2) @MaxLength(120) title!: string
  @IsOptional() @IsString() @MaxLength(80) topic?: string | null
  @IsIn(NIVELES) level!: EnglishLevel
  @IsString() @MinLength(1) @MaxLength(MAX_HTML) html!: string
  @IsOptional() @IsBoolean() isPublished?: boolean
}

/** Todos opcionales: sirve para editar parcialmente (incluido solo publicar/ocultar). */
class EditarJuegoDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) title?: string
  @IsOptional() @IsString() @MaxLength(80) topic?: string | null
  @IsOptional() @IsIn(NIVELES) level?: EnglishLevel
  @IsOptional() @IsString() @MinLength(1) @MaxLength(MAX_HTML) html?: string
  @IsOptional() @IsBoolean() isPublished?: boolean
}

class ReordenarDto {
  @IsIn(NIVELES) level!: EnglishLevel
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) ids!: string[]
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/lab/games')
export class AdminLabController {
  constructor(private svc: LabService) {}

  /** @endpoint GET /api/v1/admin/lab/games — todos (también ocultos), sin el HTML. */
  @Get()
  list() { return this.svc.listarTodos() }

  /** @endpoint POST /api/v1/admin/lab/games/reorder  { level, ids } */
  @Post('reorder')
  reorder(@Body() dto: ReordenarDto) { return this.svc.reordenar(dto.level, dto.ids) }

  /** @endpoint GET /api/v1/admin/lab/games/:id — con el HTML. */
  @Get(':id')
  get(@Param('id') id: string) { return this.svc.uno(id) }

  /** @endpoint POST /api/v1/admin/lab/games */
  @Post()
  create(@Body() dto: CrearJuegoDto) { return this.svc.crear(dto) }

  /** @endpoint PATCH /api/v1/admin/lab/games/:id */
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: EditarJuegoDto) { return this.svc.actualizar(id, dto) }

  /** @endpoint DELETE /api/v1/admin/lab/games/:id */
  @Delete(':id')
  remove(@Param('id') id: string) { return this.svc.borrar(id) }
}

/**
 * Lectura para el portal. ActiveSubscriptionGuard exige plan activo a los
 * estudiantes (403 `subscription_required`); profesores y admins pasan para
 * poder previsualizar.
 */
@ApiTags('lab')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ActiveSubscriptionGuard)
@Controller('lab/games')
export class LabController {
  constructor(private svc: LabService) {}

  /** @endpoint GET /api/v1/lab/games — publicados, sin el HTML. */
  @Get()
  list() { return this.svc.listarPublicados() }

  /** @endpoint GET /api/v1/lab/games/:id — un juego publicado, con su HTML. */
  @Get(':id')
  get(@Param('id') id: string) { return this.svc.publicado(id) }
}

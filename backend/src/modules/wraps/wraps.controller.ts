import { Body, Controller, Delete, Get, Header, Param, Patch, Post, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { SkipThrottle } from '@nestjs/throttler'
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { RolesGuard } from '../../common/guards/roles.guard'
import { Roles } from '../../common/decorators/roles.decorator'
import { GrupoWrap, MAX_WRAP_BYTES, WrapsService } from './wraps.service'

const GRUPOS = ['activo', 'exalumno']

class SubirWrapDto {
  @IsString() @MinLength(1) @MaxLength(255) archivo!: string
  @IsIn(GRUPOS) grupo!: GrupoWrap
  /** Solo hace falta la primera vez: al reemplazar se conserva el que ya tenía. */
  @IsOptional() @IsString() @MaxLength(120) nombre?: string
  @IsString() @MinLength(1) @MaxLength(MAX_WRAP_BYTES) html!: string
}

class EditarWrapDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) nombre?: string
  @IsOptional() @IsIn(GRUPOS) grupo?: GrupoWrap
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin/wraps')
export class AdminWrapsController {
  constructor(private svc: WrapsService) {}

  /** @endpoint GET /api/v1/admin/wraps — todos, sin el HTML. */
  @Get()
  list() { return this.svc.listar() }

  /** @endpoint POST /api/v1/admin/wraps  { archivo, grupo, nombre?, html } */
  @Post()
  upload(@Body() dto: SubirWrapDto) { return this.svc.subir(dto) }

  /** @endpoint PATCH /api/v1/admin/wraps/:id  { nombre?, grupo? } */
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: EditarWrapDto) { return this.svc.actualizar(id, dto) }

  /** @endpoint DELETE /api/v1/admin/wraps/:id */
  @Delete(':id')
  remove(@Param('id') id: string) { return this.svc.borrar(id) }
}

/**
 * Lectura pública. La llama el servidor del sitio (`/wrap/<codigo>-<nombre>`),
 * no el navegador: todas las visitas llegan con la MISMA IP, así que el límite
 * por IP cortaría a los alumnos entre sí. Lo que protege es el código.
 */
@ApiTags('wraps')
// Hay que nombrarlos: `@SkipThrottle()` a secas solo apaga `default`, no `burst`.
@SkipThrottle({ default: true, burst: true })
@Controller('public/wraps')
export class PublicWrapsController {
  constructor(private svc: WrapsService) {}

  /** @endpoint GET /api/v1/public/wraps/:codigo */
  @Get(':codigo')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Header('Cache-Control', 'no-store')
  get(@Param('codigo') codigo: string) { return this.svc.porCodigo(codigo) }
}

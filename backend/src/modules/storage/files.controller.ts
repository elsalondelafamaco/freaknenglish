import { Controller, Get, NotFoundException, Req, Res } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import type { Request, Response } from 'express'
import { StorageService } from './storage.service'

/**
 * URL pública y PERMANENTE de los archivos del storage cuando el bucket es
 * privado (Railway Storage Buckets): `GET /api/v1/files/<key>` responde 302 a
 * una URL firmada del bucket. El archivo viaja directo del bucket al
 * navegador, sin pasar por el backend (el egress del bucket es gratis), y la
 * URL que se guarda en la base nunca caduca.
 */
@ApiTags('public')
@Controller('files')
export class FilesController {
  constructor(private storage: StorageService) {}

  /** @endpoint GET /api/v1/files/* */
  @Get('*')
  async file(@Req() req: Request, @Res() res: Response) {
    const marca = '/files/'
    const i = req.path.indexOf(marca)
    const key = i >= 0 ? decodeURIComponent(req.path.slice(i + marca.length)) : ''
    if (!key || key.includes('..')) throw new NotFoundException()
    const url = await this.storage.presignGet(key)
    // La redirección cambia una vez al día (ver presignGet): una hora de caché
    // ahorra peticiones al backend sin servir nunca una firma vencida.
    res.setHeader('Cache-Control', 'public, max-age=3600')
    // El <video> y los <img> del sitio viven en otro subdominio.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.redirect(302, url)
  }
}

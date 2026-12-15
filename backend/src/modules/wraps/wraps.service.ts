import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { randomInt } from 'node:crypto'
import { PrismaService } from '../../prisma/prisma.service'

export type GrupoWrap = 'activo' | 'exalumno'
export const MAX_WRAP_BYTES = 5 * 1024 * 1024

/** Sin 0/o ni 1/l/i: si alguien lo dicta o lo copia a mano no se confunde. */
const ALFABETO = '23456789abcdefghjkmnpqrstuvwxyz'
const LARGO_CODIGO = 8

const SIN_HTML = {
  id: true,
  codigo: true,
  slug: true,
  nombre: true,
  grupo: true,
  archivo: true,
  bytes: true,
  createdAt: true,
  updatedAt: true,
} as const

/** ~850 mil millones de combinaciones, con azar criptográfico: no se adivina probando. */
function nuevoCodigo() {
  return Array.from({ length: LARGO_CODIGO }, () => ALFABETO[randomInt(ALFABETO.length)]).join('')
}

/** Solo el nombre de pila: el link se reenvía y no tiene por qué llevar el apellido. */
export function slugDe(nombre: string) {
  const limpio = nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
  return (limpio.split(/\s+/)[0] ?? '').replace(/[^a-z0-9]/g, '').slice(0, 30) || 'wrap'
}

function choca(e: unknown, campo: string) {
  return (
    e instanceof Prisma.PrismaClientKnownRequestError &&
    e.code === 'P2002' &&
    String(e.meta?.target ?? '').includes(campo)
  )
}

@Injectable()
export class WrapsService {
  constructor(private prisma: PrismaService) {}

  /** Lo que abre el alumno. Solo cuenta el código; cualquier otra cosa es 404. */
  async porCodigo(codigo: string) {
    const c = codigo.toLowerCase()
    const w = /^[a-z0-9]{8}$/.test(c)
      ? await this.prisma.wrap.findUnique({ where: { codigo: c }, select: { codigo: true, slug: true, html: true } })
      : null
    if (!w) throw new NotFoundException('Wrap no encontrado')
    return w
  }

  listar() {
    return this.prisma.wrap.findMany({ orderBy: [{ nombre: 'asc' }, { createdAt: 'asc' }], select: SIN_HTML })
  }

  /**
   * Sube un Wrap. Si ya hay uno con ese nombre de archivo en el mismo grupo, se
   * reemplaza la página y el código se queda: el link que ya se envió sigue vivo.
   */
  async subir(d: { archivo: string; grupo: GrupoWrap; nombre?: string; html: string }) {
    const bytes = Buffer.byteLength(d.html, 'utf8')
    if (bytes > MAX_WRAP_BYTES) throw new BadRequestException('El archivo pesa más de 5 MB')
    if (!/<[a-z!][^>]*>/i.test(d.html)) throw new BadRequestException('El archivo no es una página web')
    const archivo = d.archivo.normalize('NFC').trim().toLowerCase()
    const donde = { grupo_archivo: { grupo: d.grupo, archivo } }

    if (await this.prisma.wrap.findUnique({ where: donde, select: { id: true } })) {
      const wrap = await this.prisma.wrap.update({ where: donde, data: { html: d.html, bytes }, select: SIN_HTML })
      return { wrap, reemplazado: true }
    }

    const nombre = d.nombre?.trim()
    if (!nombre) throw new BadRequestException('Falta el nombre del alumno')
    for (let intento = 0; ; intento++) {
      try {
        const wrap = await this.prisma.wrap.create({
          data: { codigo: nuevoCodigo(), slug: slugDe(nombre), nombre, grupo: d.grupo, archivo, html: d.html, bytes },
          select: SIN_HTML,
        })
        return { wrap, reemplazado: false }
      } catch (e) {
        if (!choca(e, 'codigo') || intento >= 4) {
          if (choca(e, 'archivo')) throw new ConflictException('Ese archivo se está subiendo en otra pestaña')
          throw e
        }
      }
    }
  }

  async actualizar(id: string, d: { nombre?: string; grupo?: GrupoWrap }) {
    const nombre = d.nombre?.trim()
    if (d.nombre !== undefined && !nombre) throw new BadRequestException('Falta el nombre del alumno')
    try {
      return await this.prisma.wrap.update({
        where: { id },
        data: { ...(nombre ? { nombre, slug: slugDe(nombre) } : {}), ...(d.grupo ? { grupo: d.grupo } : {}) },
        select: SIN_HTML,
      })
    } catch (e) {
      if (choca(e, 'archivo')) throw new ConflictException('En ese grupo ya hay un Wrap con el mismo nombre de archivo')
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
        throw new NotFoundException('Wrap no encontrado')
      }
      throw e
    }
  }

  async borrar(id: string) {
    const r = await this.prisma.wrap.deleteMany({ where: { id } })
    if (r.count === 0) throw new NotFoundException('Wrap no encontrado')
    return { ok: true }
  }
}

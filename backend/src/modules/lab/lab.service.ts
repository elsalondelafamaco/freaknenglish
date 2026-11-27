import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { EnglishLevel } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'

/** Campos del listado: nunca incluye el HTML (puede pesar hasta 2 MB). */
const SIN_HTML = {
  id: true,
  title: true,
  topic: true,
  level: true,
  position: true,
  isPublished: true,
  createdAt: true,
  updatedAt: true,
} as const

export interface DatosJuego {
  title?: string
  topic?: string | null
  level?: EnglishLevel
  html?: string
  isPublished?: boolean
}

/**
 * Freakn Lab. Es práctica libre: aquí NO se guarda ningún puntaje ni progreso.
 * El servicio solo administra el catálogo de juegos y se los sirve al alumno.
 */
@Injectable()
export class LabService {
  constructor(private prisma: PrismaService) {}

  // ── Alumno / lectura ────────────────────────────────────────────────

  /** Juegos publicados, por nivel y posición, sin el HTML. */
  listarPublicados() {
    return this.prisma.labGame.findMany({
      where: { isPublished: true },
      orderBy: [{ level: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, title: true, topic: true, level: true, position: true },
    })
  }

  /** Un juego publicado, con su HTML. */
  async publicado(id: string) {
    const g = await this.prisma.labGame.findFirst({
      where: { id, isPublished: true },
      select: { id: true, title: true, topic: true, level: true, position: true, html: true },
    })
    if (!g) throw new NotFoundException('Juego no encontrado')
    return g
  }

  // ── Admin ───────────────────────────────────────────────────────────

  listarTodos() {
    return this.prisma.labGame.findMany({
      orderBy: [{ level: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }],
      select: SIN_HTML,
    })
  }

  async uno(id: string) {
    const g = await this.prisma.labGame.findUnique({ where: { id } })
    if (!g) throw new NotFoundException('Juego no encontrado')
    return g
  }

  /** Posición al final de un nivel. */
  private async alFinal(level: EnglishLevel) {
    const ultimo = await this.prisma.labGame.aggregate({ where: { level }, _max: { position: true } })
    return (ultimo._max.position ?? -1) + 1
  }

  async crear(d: DatosJuego) {
    if (!d.title || !d.level || !d.html) throw new BadRequestException('Faltan título, nivel o HTML')
    return this.prisma.labGame.create({
      data: {
        title: d.title.trim(),
        topic: d.topic?.trim() || null,
        level: d.level,
        html: d.html,
        isPublished: d.isPublished ?? false,
        position: await this.alFinal(d.level),
      },
      select: SIN_HTML,
    })
  }

  async actualizar(id: string, d: DatosJuego) {
    const actual = await this.prisma.labGame.findUnique({ where: { id }, select: { level: true } })
    if (!actual) throw new NotFoundException('Juego no encontrado')
    // Si cambia de nivel pasa al final del nuevo, para no chocar posiciones.
    const position = d.level && d.level !== actual.level ? await this.alFinal(d.level) : undefined
    return this.prisma.labGame.update({
      where: { id },
      data: {
        ...(d.title !== undefined ? { title: d.title.trim() } : {}),
        ...(d.topic !== undefined ? { topic: d.topic?.trim() || null } : {}),
        ...(d.level !== undefined ? { level: d.level } : {}),
        ...(d.html !== undefined ? { html: d.html } : {}),
        ...(d.isPublished !== undefined ? { isPublished: d.isPublished } : {}),
        ...(position !== undefined ? { position } : {}),
      },
      select: SIN_HTML,
    })
  }

  async borrar(id: string) {
    const r = await this.prisma.labGame.deleteMany({ where: { id } })
    if (r.count === 0) throw new NotFoundException('Juego no encontrado')
    return { ok: true }
  }

  /**
   * Reescribe las posiciones de un nivel en una sola transacción. `ids` es el
   * orden completo y exacto de los juegos de ese nivel: si falta alguno o sobra
   * otro (otra pestaña cambió algo) se rechaza en vez de dejar un orden a medias.
   */
  async reordenar(level: EnglishLevel, ids: string[]) {
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Hay ids repetidos')
    const existentes = await this.prisma.labGame.findMany({ where: { level }, select: { id: true } })
    const enNivel = new Set(existentes.map((g) => g.id))
    if (enNivel.size !== ids.length || ids.some((id) => !enNivel.has(id))) {
      throw new BadRequestException('La lista no coincide con los juegos de ese nivel. Recarga e inténtalo de nuevo.')
    }
    await this.prisma.$transaction(
      ids.map((id, i) => this.prisma.labGame.update({ where: { id }, data: { position: i }, select: { id: true } })),
    )
    return { ok: true }
  }
}

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { randomInt } from 'node:crypto'
import { PrismaService } from '../../prisma/prisma.service'
import { hasRole } from '../../common/roles'
import { normalizarEmail } from '../../common/email'
import { ExchangeService } from '../exchange/exchange.service'
import { AdminService } from '../admin/admin.service'
import { PromotionsService } from '../promotions/promotions.service'
import { aplicaAPlan, PlanPrecio, precioConPromo, precioListaCop } from '../promotions/promo-precio'
import { SchedulingService } from '../scheduling/scheduling.service'
import { SlotRef, SlotsService } from '../scheduling/slots.service'

export type EstadoReserva = 'activa' | 'pagada' | 'vencida' | 'cancelada'
const ESTADOS: EstadoReserva[] = ['activa', 'pagada', 'vencida', 'cancelada']

/** Sin 0/o ni 1/l/i: si alguien lo dicta o lo copia a mano no se confunde. */
const ALFABETO = '23456789abcdefghjkmnpqrstuvwxyz'
const LARGO_CODIGO = 10
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/
const BOGOTA_OFFSET_MS = 5 * 60 * 60 * 1000
/** Cuánto tiempo siguen apareciendo en la lista las reservas que ya no están vigentes. */
const DIAS_HISTORIAL = 90

/** ~8×10^14 combinaciones con azar criptográfico: el link no se adivina probando. */
function nuevoCodigo() {
  return Array.from({ length: LARGO_CODIGO }, () => ALFABETO[randomInt(ALFABETO.length)]).join('')
}

/** Hoy en Colombia como AAAA-MM-DD. */
export function hoyBogota(): string {
  return new Date(Date.now() - BOGOTA_OFFSET_MS).toISOString().slice(0, 10)
}

/** Un instante → su día en Colombia, AAAA-MM-DD. */
function diaBogota(d: Date): string {
  return new Date(d.getTime() - BOGOTA_OFFSET_MS).toISOString().slice(0, 10)
}

/** "2027-01-05" → medianoche de ese día en Bogotá. */
const inicioDelDia = (f: string) => new Date(`${f}T00:00:00-05:00`)
/** "2027-01-05" → el FINAL de ese día en Bogotá: la reserva vale todo el día. */
const finDelDia = (f: string) => new Date(`${f}T23:59:59.999-05:00`)

function fechaValida(f: unknown, campo: string): string {
  if (typeof f !== 'string' || !FECHA_RE.test(f) || Number.isNaN(inicioDelDia(f).getTime())) {
    throw new BadRequestException(`${campo} debe venir como AAAA-MM-DD`)
  }
  return f
}

const primerNombre = (n: string) => n.trim().split(/\s+/)[0] ?? n

function choca(e: unknown, campo: string) {
  return (
    e instanceof Prisma.PrismaClientKnownRequestError &&
    e.code === 'P2002' &&
    String(e.meta?.target ?? '').includes(campo)
  )
}

export interface PrecioReserva {
  listaCop: number
  finalCop: number
  descuentoCop: number
  /** Etiqueta de la promoción aplicada (para mostrarla junto al descuento). */
  etiqueta: string | null
  promotionId: string | null
  /** Lo que ya abonó por otro medio (COP). */
  abonoCop: number
  /** Lo que falta por pagar: `finalCop - abonoCop`. Es lo que se cobra. */
  restanteCop: number
}

export interface NuevaCuentaInput {
  email: string
  fullName: string
  documento: string
  telefono?: string | null
}

export interface CrearReservaInput {
  nombre: string
  telefono?: string | null
  userId?: string | null
  planId: string
  teacherId: string
  blocks: SlotRef[]
  /** AAAA-MM-DD (día Colombia). */
  startsOn: string
  /** AAAA-MM-DD; por defecto, el mismo día de inicio. */
  holdUntil?: string | null
  promotionId?: string | null
  /** Lo que ya abonó (COP); 0 o vacío = nada. */
  abonoCop?: number | null
  nota?: string | null
}

@Injectable()
export class ReservasService {
  constructor(
    private prisma: PrismaService,
    private slots: SlotsService,
    private scheduling: SchedulingService,
    private promos: PromotionsService,
    private exchange: ExchangeService,
    private admin: AdminService,
  ) {}

  // ── Admin ───────────────────────────────────────────────────────────

  /**
   * Aparta el cupo: crea la reserva y retiene sus franjas (status `reserved`).
   * Valida IGUAL que la asignación del admin (ventana, cantidad del plan,
   * máximo por día y choques con otros alumnos / reservas / pagos en curso); lo
   * único que no frena —solo avisa— es que el profe no tenga pintada esa hora.
   */
  async crear(input: CrearReservaInput, adminId?: string) {
    const nombre = input.nombre?.trim()
    if (!nombre) throw new BadRequestException('Escribe el nombre de la persona')
    const telefono = input.telefono?.trim() || null
    const startsOnStr = fechaValida(input.startsOn, 'La fecha de inicio')
    if (startsOnStr < hoyBogota()) throw new BadRequestException('La fecha de inicio no puede ser una fecha pasada')
    const holdStr = input.holdUntil ? fechaValida(input.holdUntil, 'La fecha de "guardar hasta"') : startsOnStr
    if (holdStr < hoyBogota()) throw new BadRequestException('"Guardar hasta" no puede ser una fecha pasada')

    const blocks: SlotRef[] = (Array.isArray(input.blocks) ? input.blocks : []).map((b) => ({
      weekday: Number(b?.weekday),
      hour: Number(b?.hour),
    }))
    if (blocks.some((b) => !Number.isInteger(b.weekday) || !Number.isInteger(b.hour))) {
      throw new BadRequestException('Horario inválido')
    }

    const [plan, teacher] = await Promise.all([
      this.prisma.plan.findUnique({ where: { id: input.planId } }),
      this.prisma.user.findUnique({ where: { id: input.teacherId } }),
    ])
    if (!plan || !plan.isActive) throw new BadRequestException('Elige un plan activo')
    if (!teacher || !hasRole(teacher, 'teacher') || teacher.deletedAt || teacher.disabledAt) {
      throw new BadRequestException('Profesor inválido')
    }

    if (input.userId) {
      const u = await this.prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, role: true } })
      if (!u || u.role !== 'student') throw new BadRequestException('La cuenta vinculada debe ser de un estudiante')
    }
    if (input.promotionId) {
      const promo = await this.prisma.promotion.findUnique({ where: { id: input.promotionId } })
      if (!promo) throw new BadRequestException('La promoción no existe')
      if (!aplicaAPlan(promo, plan.id, false)) {
        throw new BadRequestException('Esa promoción no aplica a este plan')
      }
    }

    const abonoCop = this.abonoValido(input.abonoCop)
    if (abonoCop > 0) {
      await this.validarAbono({ planId: plan.id, promotionId: input.promotionId || null }, plan, abonoCop)
    }

    // Reglas del admin: lanza si alguna hora ya está ocupada; el resto, avisos.
    const avisos = await this.scheduling.validarHorarioParaReserva(teacher.id, blocks, plan.daysPerWeek)

    const holdUntil = finDelDia(holdStr)
    for (let intento = 0; intento < 5; intento++) {
      try {
        const reserva = await this.prisma.reservaCupo.create({
          data: {
            codigo: nuevoCodigo(),
            nombre,
            telefono,
            userId: input.userId || null,
            planId: plan.id,
            teacherId: teacher.id,
            bloques: blocks as unknown as Prisma.InputJsonValue,
            startsOn: inicioDelDia(startsOnStr),
            holdUntil,
            promotionId: input.promotionId || null,
            abonoCop,
            nota: input.nota?.trim() || null,
            createdById: adminId ?? null,
            slots: {
              create: blocks.map((b) => ({
                teacherId: teacher.id,
                weekday: b.weekday,
                hour: b.hour,
                status: 'reserved',
                holdExpiresAt: holdUntil,
              })),
            },
          },
        })
        return { reserva: await this.fila(reserva.id), avisos }
      } catch (e) {
        if (choca(e, 'codigo')) continue
        // El único de la base es la última barrera: alguien tomó la hora entre
        // la validación y el guardado.
        if (choca(e, 'teacher_id') || choca(e, 'teacherId')) {
          throw new BadRequestException('Alguna de esas horas acaba de ocuparse. Revisa el horario e intenta de nuevo.')
        }
        throw e
      }
    }
    throw new BadRequestException('No se pudo generar el link. Intenta de nuevo.')
  }

  private readonly INCLUDE_FILA = {
    plan: { select: { id: true, name: true, daysPerWeek: true } },
    teacher: { select: { id: true, fullName: true } },
    user: { select: { id: true, fullName: true, email: true } },
    promotion: { select: { id: true, name: true, discountType: true, discountValue: true } },
  } satisfies Prisma.ReservaCupoInclude

  private async fila(id: string) {
    const r = await this.prisma.reservaCupo.findUnique({ where: { id }, include: this.INCLUDE_FILA })
    if (!r) throw new NotFoundException('Reserva no encontrada')
    return this.aFila(r)
  }

  private aFila(r: Prisma.ReservaCupoGetPayload<{ include: ReservasService['INCLUDE_FILA'] }>) {
    const bloques = (Array.isArray(r.bloques) ? (r.bloques as unknown as SlotRef[]) : [])
      .map((b) => ({ weekday: b.weekday, hour: b.hour }))
      .sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.hour - b.hour)
    return {
      id: r.id,
      codigo: r.codigo,
      nombre: r.nombre,
      telefono: r.telefono,
      status: r.status as EstadoReserva,
      plan: r.plan,
      teacher: r.teacher,
      user: r.user,
      promotion: r.promotion,
      abonoCop: r.abonoCop,
      bloques,
      startsOn: diaBogota(r.startsOn),
      holdUntil: diaBogota(r.holdUntil),
      nota: r.nota,
      paidAt: r.paidAt,
      createdAt: r.createdAt,
    }
  }

  /**
   * Vigentes primero (las que vencen antes arriba) y, detrás, lo reciente de las
   * que ya no lo están. `estado` filtra: `vigentes`, `todas` o un estado exacto.
   */
  async listar(estado?: string) {
    // Lo vencido hasta este minuto se marca antes de listar.
    await this.slots.expirarReservasVencidas()
    const hace = new Date(Date.now() - DIAS_HISTORIAL * 24 * 60 * 60 * 1000)
    const where: Prisma.ReservaCupoWhereInput =
      estado && (ESTADOS as string[]).includes(estado)
        ? { status: estado, ...(estado === 'activa' ? {} : { updatedAt: { gte: hace } }) }
        : estado === 'vigentes'
          ? { status: 'activa' }
          : { OR: [{ status: 'activa' }, { updatedAt: { gte: hace } }] }
    const filas = await this.prisma.reservaCupo.findMany({
      where,
      include: this.INCLUDE_FILA,
      take: 500,
    })
    return filas
      .map((r) => this.aFila(r))
      .sort((a, b) => {
        const va = a.status === 'activa' ? 0 : 1
        const vb = b.status === 'activa' ? 0 : 1
        if (va !== vb) return va - vb
        return va === 0
          ? a.holdUntil.localeCompare(b.holdUntil)
          : b.createdAt.getTime() - a.createdAt.getTime()
      })
  }

  /** Cambia "guardar hasta". Solo una reserva vigente: las franjas de una vencida ya se soltaron. */
  async extender(id: string, holdUntilStr: string) {
    const f = fechaValida(holdUntilStr, 'La fecha de "guardar hasta"')
    if (f < hoyBogota()) throw new BadRequestException('"Guardar hasta" no puede ser una fecha pasada')
    const r = await this.prisma.reservaCupo.findUnique({ where: { id } })
    if (!r) throw new NotFoundException('Reserva no encontrada')
    if (r.status !== 'activa') {
      throw new BadRequestException('Solo se puede extender una reserva vigente. Crea una nueva si ya venció.')
    }
    const holdUntil = finDelDia(f)
    await this.prisma.$transaction([
      this.prisma.reservaCupo.update({ where: { id }, data: { holdUntil } }),
      this.prisma.scheduleSlot.updateMany({ where: { reservaId: id, status: 'reserved' }, data: { holdExpiresAt: holdUntil } }),
    ])
    return this.fila(id)
  }

  /** Libera las franjas en el acto. */
  async cancelar(id: string) {
    const r = await this.prisma.reservaCupo.findUnique({ where: { id } })
    if (!r) throw new NotFoundException('Reserva no encontrada')
    if (r.status !== 'activa') throw new BadRequestException('Solo se puede cancelar una reserva vigente')
    await this.prisma.$transaction([
      this.prisma.scheduleSlot.deleteMany({ where: { reservaId: id, status: 'reserved' } }),
      this.prisma.reservaCupo.update({ where: { id }, data: { status: 'cancelada' } }),
    ])
    return this.fila(id)
  }

  /** Entero de pesos ≥ 0 (vacío = 0). */
  private abonoValido(v: unknown): number {
    if (v === undefined || v === null || v === '') return 0
    const n = Number(v)
    if (!Number.isInteger(n) || n < 0) throw new BadRequestException('El abono debe ser un monto en pesos, sin decimales')
    return n
  }

  /**
   * El abono tiene que dejar algo por pagar: si cubre todo el precio (con la
   * promoción de la reserva) no hay nada que cobrar por el link.
   */
  private async validarAbono(
    reserva: { planId: string; promotionId: string | null },
    plan: PlanPrecio & { id: string },
    abonoCop: number,
  ) {
    const p = await this.precioDe({ ...reserva, abonoCop: 0 }, plan)
    if (abonoCop >= p.finalCop) {
      throw new BadRequestException(
        `El abono no puede cubrir todo el precio ($${p.finalCop.toLocaleString('es-CO')}). Si ya pagó completo, usa «Ya pagó por otro lado».`,
      )
    }
  }

  /** Fija (o cambia, o con 0 quita) lo abonado. Solo una reserva vigente. */
  async registrarAbono(id: string, abonoCop: number) {
    const abono = this.abonoValido(abonoCop)
    const r = await this.prisma.reservaCupo.findUnique({ where: { id }, include: { plan: true } })
    if (!r) throw new NotFoundException('Reserva no encontrada')
    if (r.status !== 'activa') throw new BadRequestException('Solo se puede registrar un abono en una reserva vigente')
    if (abono > 0) await this.validarAbono(r, r.plan, abono)
    await this.prisma.reservaCupo.update({ where: { id }, data: { abonoCop: abono } })
    return this.fila(id)
  }

  /**
   * "Ya pagó por otro lado": las franjas pasan a una cuenta de estudiante —una
   * existente (`studentId`) o una nueva que se crea aquí (`nuevaCuenta`)— y queda
   * activo su plan desde el inicio acordado (ver `asignarReservaAEstudiante`).
   * A la cuenta nueva se le manda la invitación para poner su contraseña.
   */
  async marcarPagada(id: string, destino: { studentId?: string; nuevaCuenta?: NuevaCuentaInput }) {
    const { studentId, nuevaCuenta } = destino
    if (!studentId && !nuevaCuenta) throw new BadRequestException('Elige la cuenta del estudiante o crea una nueva')
    if (studentId && nuevaCuenta) throw new BadRequestException('Elige una cuenta existente o crea una nueva, no las dos')
    if (studentId) {
      const r = await this.scheduling.asignarReservaAEstudiante(id, studentId)
      return { ...r, cuentaCreada: false, reserva: await this.fila(id) }
    }

    // Cuenta nueva: se valida todo antes de crear nada.
    const email = normalizarEmail(nuevaCuenta!.email)
    const fullName = nuevaCuenta!.fullName?.trim()
    const documento = nuevaCuenta!.documento?.trim()
    const telefono = nuevaCuenta!.telefono?.trim() || null
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Escribe un correo válido')
    if (!fullName || fullName.length < 2) throw new BadRequestException('Escribe el nombre de la persona')
    if (!documento) throw new BadRequestException('Escribe el documento de la persona')
    const reserva = await this.prisma.reservaCupo.findUnique({
      where: { id },
      include: { slots: { where: { status: 'reserved' } } },
    })
    if (!reserva) throw new NotFoundException('Reserva no encontrada')
    if (reserva.status !== 'activa' || reserva.slots.length === 0) {
      throw new BadRequestException('Solo se puede marcar como pagada una reserva vigente')
    }
    const existente = await this.prisma.user.findUnique({ where: { email }, select: { id: true, deletedAt: true } })
    if (existente) {
      throw new BadRequestException(
        existente.deletedAt
          ? 'Ese correo pertenece a una cuenta eliminada. Usa otro correo o recupérala desde Usuarios.'
          : 'Ese correo ya tiene cuenta. Búscala en «Ya tiene cuenta».',
      )
    }

    let user: { id: string; email: string; fullName: string }
    try {
      user = await this.prisma.user.create({
        data: { email, fullName, role: 'student', passwordHash: null, documentNumber: documento, phone: telefono },
        select: { id: true, email: true, fullName: true },
      })
    } catch (e) {
      if (choca(e, 'email')) throw new BadRequestException('Ese correo ya tiene cuenta. Búscala en «Ya tiene cuenta».')
      throw e
    }
    let r: Awaited<ReturnType<SchedulingService['asignarReservaAEstudiante']>>
    try {
      r = await this.scheduling.asignarReservaAEstudiante(id, user.id)
    } catch (e) {
      // La cuenta es nueva y no tiene nada colgado: no queda huérfana.
      await this.prisma.user.delete({ where: { id: user.id } }).catch(() => null)
      throw e
    }
    // La invitación no puede deshacer el traspaso: si el correo falla, el admin
    // la reenvía desde Usuarios.
    await this.admin.enviarInvitacion(user, 'student').catch(() => null)
    return { ...r, cuentaCreada: true, reserva: await this.fila(id) }
  }

  // ── Precio (el mismo para la página pública y para el cobro) ───────

  /**
   * Lo que cuesta esta reserva. UNA sola función para lo que se muestra y lo que
   * se cobra: con la promoción fijada por el admin si la tiene y, si no, con las
   * promociones generales (sin atribución) como en cualquier compra nueva.
   */
  async precioDe(
    reserva: { planId: string; promotionId: string | null; abonoCop?: number },
    plan: PlanPrecio & { id: string },
  ): Promise<PrecioReserva> {
    const trmCop = plan.priceUsd && plan.priceUsd > 0 ? (await this.exchange.getCurrentTrm()).valueCop : 0
    const fijada = reserva.promotionId ? await this.promos.deReserva(reserva.promotionId, plan, trmCop) : null
    const elegida = fijada ?? (await this.promos.elegirParaCobro(plan, trmCop, false, null))
    // Lo que falta: el precio final de HOY (con la TRM de hoy) menos el abono en COP.
    const abonoCop = reserva.abonoCop ?? 0
    if (!elegida) {
      const listaCop = precioListaCop(plan, trmCop)
      return { listaCop, finalCop: listaCop, descuentoCop: 0, etiqueta: null, promotionId: null, abonoCop, restanteCop: listaCop - abonoCop }
    }
    const precio = elegida.precio ?? precioConPromo(plan, trmCop, elegida.promo)
    return {
      listaCop: precio.listaCop,
      finalCop: precio.finalCop,
      descuentoCop: precio.descuentoCop,
      etiqueta: elegida.promo.checkoutLabel?.trim() || 'Descuento',
      promotionId: elegida.promo.id,
      abonoCop,
      restanteCop: precio.finalCop - abonoCop,
    }
  }

  // ── Público ─────────────────────────────────────────────────────────

  private async porCodigo(codigo: string) {
    const c = String(codigo ?? '').toLowerCase()
    if (!/^[a-z0-9]{6,20}$/.test(c)) throw new NotFoundException('Reserva no encontrada')
    await this.slots.expirarReservasVencidas()
    const r = await this.prisma.reservaCupo.findUnique({
      where: { codigo: c },
      include: { plan: true, teacher: { select: { fullName: true } } },
    })
    if (!r) throw new NotFoundException('Reserva no encontrada')
    return r
  }

  /**
   * Lo que ve quien abre el link: solo lo necesario para mostrar el cupo y
   * pagarlo. Jamás el teléfono, la cuenta vinculada ni nada interno.
   */
  async resumenPublico(codigo: string) {
    const r = await this.porCodigo(codigo)
    const base = {
      estado: r.status as EstadoReserva,
      nombre: primerNombre(r.nombre),
    }
    if (r.status !== 'activa') return base
    return {
      ...base,
      plan: { id: r.plan.id, name: r.plan.name, daysPerWeek: r.plan.daysPerWeek },
      profesor: primerNombre(r.teacher.fullName),
      bloques: (r.bloques as unknown as SlotRef[]).map((b) => ({ weekday: b.weekday, hour: b.hour })),
      startsOn: diaBogota(r.startsOn),
      holdUntil: diaBogota(r.holdUntil),
      precio: await this.precioDe(r, r.plan),
    }
  }

  /**
   * Para crear el pago: la reserva vigente con sus franjas todavía retenidas, o
   * un error que le dice a quien paga qué pasó. El horario y el plan los dicta
   * la reserva, nunca el navegador.
   */
  async paraPagar(codigo: string) {
    const r = await this.porCodigo(codigo)
    if (r.status !== 'activa') {
      throw new BadRequestException(
        r.status === 'pagada'
          ? 'Este cupo ya fue pagado.'
          : r.status === 'cancelada'
            ? 'Este cupo fue cancelado.'
            : 'Este cupo ya venció.',
      )
    }
    const bloques = (r.bloques as unknown as SlotRef[]).map((b) => ({ weekday: b.weekday, hour: b.hour }))
    const retenidas = await this.prisma.scheduleSlot.count({ where: { reservaId: r.id, status: 'reserved' } })
    if (bloques.length === 0 || retenidas !== bloques.length) {
      throw new BadRequestException('Este cupo ya no está disponible.')
    }
    return { id: r.id, planId: r.planId, promotionId: r.promotionId, abonoCop: r.abonoCop, bloques, plan: r.plan }
  }
}

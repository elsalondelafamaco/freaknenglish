import { Injectable, Logger } from '@nestjs/common'
import { Prisma, type PaymentIntent } from '@prisma/client'
import { env } from '../../config/env'
import { PrismaService } from '../../prisma/prisma.service'
import { NotificationsService } from '../notifications/notifications.service'
import { guardarHasta, nuevoCodigo } from '../reservas/reserva-reglas'
import { SlotsService, type SlotRef } from '../scheduling/slots.service'

/** Con cuántos días de anticipación se recuerda pagar lo que falta. */
const DIAS_RECORDATORIO = 3
const DIA_MS = 24 * 60 * 60 * 1000
const enPalabras = (d: Date) =>
  new Intl.DateTimeFormat('es-CO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Bogota' }).format(d)

/**
 * El abono que alguien paga en la página para separar su cupo. Al aprobarse, las
 * franjas que tenía apartadas mientras pagaba pasan a una reserva como las que
 * crea el admin: mismo enlace, mismo cobro de lo que falta y mismo vencimiento.
 */
@Injectable()
export class AbonoCupoService {
  private readonly log = new Logger(AbonoCupoService.name)
  constructor(
    private prisma: PrismaService,
    private slots: SlotsService,
    private notifications: NotificationsService,
  ) {}

  /** Separa el cupo. Devuelve null si quedó, o el motivo para que lo revise una persona. */
  async confirmar(intent: PaymentIntent): Promise<string | null> {
    const bloques = ((intent.scheduleJson as unknown as SlotRef[] | null) ?? []).map((b) => ({ weekday: b.weekday, hour: b.hour }))
    if (!intent.empiezaEl || bloques.length === 0) return 'Se pagó un abono sin horario o sin fecha de inicio.'

    // Primero, el profesor que se le apartó; si el pago tardó y se soltó, otro que cubra todo.
    const apartadas = await this.prisma.scheduleSlot.findMany({ where: { intentId: intent.id, status: 'pending' } })
    const profes = apartadas.length === bloques.length ? [apartadas[0].teacherId] : []
    let libres: string[] | null = null
    for (let i = 0; i < 6; i++) {
      const teacherId = profes.shift()
      if (!teacherId) {
        if (libres) break
        libres = await this.slots.candidateTeachers(bloques)
        profes.push(...libres.slice(0, 4))
        continue
      }
      try {
        const reserva = await this.separar(intent, bloques, teacherId)
        if (reserva) await this.avisarCupo(reserva.id).catch((e) => this.log.error(`Correo del cupo ${reserva.id}: ${(e as Error).message}`))
        return null
      } catch (e) {
        // P2002: alguien tomó una de esas horas. Se prueba con el siguiente.
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) {
          this.log.error(`Abono ${intent.reference}: ${(e as Error).message}`)
          return 'Se pagó un abono y no se pudo separar el cupo por un error. Sepáralo a mano.'
        }
      }
    }
    // Otro aviso del mismo pago pudo separarlo mientras se buscaba profesor.
    const actual = await this.prisma.paymentIntent.findUnique({ where: { id: intent.id }, select: { reservaId: true } })
    if (actual?.reservaId) return null
    return 'Se pagó un abono pero el horario ya no tiene profesor. Coordina otro horario o devuelve el dinero.'
  }

  /** Todo o nada. `null` si otro proceso ya separó el cupo de este mismo pago. */
  private separar(intent: PaymentIntent, bloques: SlotRef[], teacherId: string) {
    const holdUntil = guardarHasta(intent.empiezaEl!)
    return this.prisma.$transaction(async (tx) => {
      const reserva = await tx.reservaCupo.create({
        data: {
          codigo: nuevoCodigo(),
          nombre: intent.customerName,
          telefono: intent.customerPhone,
          correo: intent.customerEmail.trim().toLowerCase(),
          userId: intent.userId,
          planId: intent.planId,
          teacherId,
          bloques: bloques as unknown as Prisma.InputJsonValue,
          startsOn: intent.empiezaEl!,
          holdUntil,
          // La promoción de hoy queda fijada: paga el resto con el precio que vio.
          promotionId: intent.promotionId,
          abonoCop: Math.round(intent.amountInCents / 100),
          nota: `Abono pagado por Wompi. Referencia ${intent.reference}.`,
        },
      })
      // El turno: solo uno enlaza la reserva con el pago. El otro se devuelve entero.
      const mio = await tx.paymentIntent.updateMany({ where: { id: intent.id, reservaId: null }, data: { reservaId: reserva.id } })
      if (mio.count === 0) throw new YaSeparado()
      await tx.scheduleSlot.deleteMany({ where: { intentId: intent.id, status: 'pending' } })
      await tx.scheduleSlot.createMany({
        data: bloques.map((b) => ({ ...b, teacherId, reservaId: reserva.id, status: 'reserved', holdExpiresAt: holdUntil })),
      })
      return reserva
    }).catch((e) => {
      if (e instanceof YaSeparado) return null
      throw e
    })
  }

  private async avisarCupo(id: string, recordatorio = false) {
    const r = await this.prisma.reservaCupo.findUnique({ where: { id }, include: { plan: true } })
    if (!r?.correo) return
    await this.notifications.enqueue({
      userId: r.userId ?? undefined,
      toEmail: r.correo,
      template: 'cupo_separado',
      subject: recordatorio ? 'Paga lo que falta para conservar tu cupo' : 'Tu cupo está separado',
      // La fecha va en la clave: si Juan la extiende, se vuelve a recordar.
      dedupeKey: recordatorio ? `cupo-recordatorio:${r.id}:${r.holdUntil.toISOString()}` : `cupo-separado:${r.id}`,
      vars: {
        // Lo escribió la persona en un formulario público y va dentro del HTML del correo.
        fullName: r.nombre.replace(/[<>&"]/g, '').trim().split(/\s+/)[0],
        planName: r.plan.name,
        abonoCop: r.abonoCop,
        empieza: enPalabras(r.startsOn),
        hasta: enPalabras(r.holdUntil),
        link: `${env.PUBLIC_SITE_URL}/reserva/${r.codigo}`,
        recordatorio,
      },
      type: 'payment',
      title: recordatorio ? 'Falta pagar el resto de tu cupo' : 'Tu cupo está separado',
      linkUrl: `/reserva/${r.codigo}`,
    })
  }

  /** Corre cada 5 minutos: cada aviso lleva su clave y sale una sola vez. */
  async avisar(ahora = new Date()) {
    const porVencer = await this.prisma.reservaCupo.findMany({
      where: {
        status: 'activa',
        correo: { not: null },
        holdUntil: { gt: ahora, lt: new Date(ahora.getTime() + DIAS_RECORDATORIO * DIA_MS) },
        // Quien lo separó hace poco acaba de recibir el correo con el mismo enlace.
        createdAt: { lt: new Date(ahora.getTime() - DIA_MS) },
      },
      select: { id: true },
      take: 200,
    })
    for (const { id } of porVencer) await this.avisarCupo(id, true)

    const vencidas = await this.prisma.reservaCupo.findMany({
      where: { status: 'vencida', correo: { not: null }, holdUntil: { gt: new Date(ahora.getTime() - 2 * DIA_MS) } },
      select: { id: true, nombre: true, abonoCop: true },
      take: 200,
    })
    if (vencidas.length === 0) return
    const admins = await this.prisma.user.findMany({ where: { role: 'admin', deletedAt: null }, select: { id: true, email: true } })
    for (const r of vencidas) {
      for (const a of admins) {
        await this.notifications.enqueue({
          userId: a.id,
          toEmail: a.email,
          template: 'welcome',
          subject: 'Venció un cupo con abono',
          dedupeKey: `cupo-vencido:${r.id}:${a.id}`,
          inAppOnly: true,
          type: 'payment',
          title: 'Venció un cupo con abono',
          body: `${r.nombre} abonó $${r.abonoCop.toLocaleString('es-CO')} y no pagó el resto. Su horario se liberó.`,
          linkUrl: '/admin/reservas',
        })
      }
    }
  }
}

class YaSeparado extends Error {}

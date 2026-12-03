import { Injectable, Logger, NotFoundException } from '@nestjs/common'
import type { PaymentIntent } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { NotificationsService } from '../notifications/notifications.service'
import { WompiApi } from './wompi-api'

/** Rechazos seguidos tras los que el sistema deja de intentar y lo toma una persona. */
export const MAX_FALLOS_DEBITO = 3

/**
 * Inicio (00:00 UTC) del día que queda `dias` días después de `desde`. Los
 * reintentos se programan al INICIO del día y no a "ahora + N días": el tick
 * diario corre a las 12:00 UTC, y un `ahora + 1 día` caído a las 12:00:05
 * quedaría unos segundos adelante del tick de mañana y se perdería un día.
 */
export function inicioDeDiaUtc(desde: Date, dias: number): Date {
  return new Date(Date.UTC(desde.getUTCFullYear(), desde.getUTCMonth(), desde.getUTCDate() + dias))
}

/**
 * Cuándo se reintenta el cobro tras el N-ésimo rechazo seguido: a +1 día del
 * primero y a +3 días del primero (o sea, 2 días después del segundo). Tras el
 * tercero, nunca: lo toma una persona.
 */
export function proximoIntentoTrasFallo(fallos: number, ahora: Date): Date | null {
  if (fallos <= 1) return inicioDeDiaUtc(ahora, 1)
  if (fallos === 2) return inicioDeDiaUtc(ahora, 2)
  return null
}

/**
 * Todo lo que cambia en la suscripción por el débito automático, salvo el cobro
 * mensual (eso es `CobroAutomaticoService`). Lo llaman `finalizeTransaction`
 * (aprobado / rechazado) y el endpoint de desactivar.
 *
 * Sin dependencia de `WompiService` a propósito: `finalizeTransaction` lo usa a
 * él, y el cobro automático usa a `WompiService`.
 */
@Injectable()
export class DebitoAutomaticoService {
  private readonly log = new Logger(DebitoAutomaticoService.name)

  constructor(
    private prisma: PrismaService,
    private api: WompiApi,
    private notifications: NotificationsService,
  ) {}

  /**
   * Intenta anular la fuente en Wompi sin que un fallo ahí rompa lo que se está
   * haciendo. Probado en sandbox: Wompi solo deja anular fuentes de
   * preautorización, así que con tarjeta normal responde que no. No pasa nada:
   * lo que garantiza que no se vuelva a cobrar es borrar el id de nuestro lado
   * (el cobro mensual solo usa el que está guardado en la suscripción).
   */
  async anularFuenteSegura(id: number | null | undefined): Promise<void> {
    if (!id) return
    try {
      await this.api.anularFuente(id)
    } catch (e) {
      this.log.log(`[debito] Wompi no anuló la fuente ${id} (se deja de usar igual): ${(e as Error).message}`)
    }
  }

  /**
   * Un pago APROBADO (a mano o automático). Si traía una fuente nueva, esa pasa
   * a ser la de la suscripción y se anula la anterior; en cualquier caso se
   * borra la cuenta de rechazos: pagó, el ciclo está al día.
   * Se llama DESPUÉS de activar el plan, así que la suscripción existe.
   */
  async alAprobar(userId: string, intent: PaymentIntent): Promise<void> {
    const sub = await this.prisma.subscription.findUnique({ where: { userId } })
    if (!sub) return
    const fuente = intent.wompiPaymentSourceId
    // El cobro automático lleva la fuente de la propia suscripción: no hay nada
    // que reemplazar ni que anular.
    if (fuente && !intent.esCobroAutomatico) {
      if (sub.wompiPaymentSourceId && sub.wompiPaymentSourceId !== fuente) {
        await this.anularFuenteSegura(sub.wompiPaymentSourceId)
      }
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: {
          autoDebit: true,
          wompiPaymentSourceId: fuente,
          cardBrand: intent.cardBrand,
          cardLast4: intent.cardLast4,
          autoDebitFailures: 0,
          nextChargeAttemptAt: null,
        },
      })
      this.log.log(`[debito] activado user=${userId} fuente=${fuente}`)
      return
    }
    if (sub.autoDebitFailures > 0 || sub.nextChargeAttemptAt) {
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { autoDebitFailures: 0, nextChargeAttemptAt: null },
      })
    }
  }

  /**
   * Un pago de una persona que NO se aprobó. Si creó una fuente para el débito
   * automático, se anula y se quita del intento: sin pago aprobado no hay
   * débito, y una fuente suelta no debe quedar disponible en Wompi.
   */
  async alRechazarPagoManual(intent: PaymentIntent): Promise<void> {
    if (!intent.wompiPaymentSourceId || intent.esCobroAutomatico) return
    await this.anularFuenteSegura(intent.wompiPaymentSourceId)
    // Solo si sigue siendo ESA fuente: si en el medio otro intento de pago puso
    // una nueva, no se la lleva por delante.
    await this.prisma.paymentIntent.updateMany({
      where: { id: intent.id, wompiPaymentSourceId: intent.wompiPaymentSourceId },
      data: { wompiPaymentSourceId: null, cardBrand: null, cardLast4: null },
    })
  }

  /**
   * El cobro automático no pasó (rechazo, error o anulación). Cuenta el fallo,
   * programa el reintento (+1 y +3 días del primero), avisa al estudiante y, al
   * tercero, a los admins. Idempotente por quien lo llama: `finalizeTransaction`
   * solo lo ejecuta una vez por evento, y el cobro automático una vez por intento.
   */
  async alFallarCobroAutomatico(intent: PaymentIntent): Promise<void> {
    if (!intent.userId) return
    const sub = await this.prisma.subscription.findUnique({
      where: { userId: intent.userId },
      include: { plan: true, user: { select: { id: true, email: true, fullName: true } } },
    })
    if (!sub) return
    const ahora = new Date()
    const { autoDebitFailures: fallos } = await this.prisma.subscription.update({
      where: { id: sub.id },
      data: { autoDebitFailures: { increment: 1 } },
      select: { autoDebitFailures: true },
    })
    const proximo = proximoIntentoTrasFallo(fallos, ahora)
    await this.prisma.subscription.update({ where: { id: sub.id }, data: { nextChargeAttemptAt: proximo } })
    this.log.warn(`[debito] cobro automático rechazado user=${sub.userId} fallos=${fallos} proximo=${proximo?.toISOString() ?? '-'}`)

    const ultimo = fallos >= MAX_FALLOS_DEBITO
    const fecha = proximo?.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', timeZone: 'UTC' })
    await this.notifications
      .enqueue({
        userId: sub.userId,
        toEmail: sub.user.email,
        template: 'payment_failed',
        subject: ultimo ? 'No pudimos cobrar tu plan' : 'Tu tarjeta no aprobó el cobro de tu plan',
        dedupeKey: `debito-fallo:${intent.id}`,
        vars: { fullName: sub.user.fullName?.split(' ')[0], planName: sub.plan?.name, reintento: fecha, ultimo },
        type: 'payment',
        title: ultimo ? 'No pudimos cobrar tu plan' : 'Tu tarjeta no aprobó el cobro',
        body: ultimo
          ? 'Paga tu renovación para conservar a tu profe y tu horario.'
          : `Volveremos a intentarlo el ${fecha}. Si prefieres, puedes pagar ahora.`,
        linkUrl: '/checkout',
      })
      .catch(() => null)

    if (ultimo) await this.avisarAdmins(sub.userId, sub.user.fullName, intent.id)
  }

  /** Agotados los reintentos: alguien tiene que llamar al estudiante. */
  private async avisarAdmins(userId: string, nombre: string | null | undefined, intentId: string) {
    const admins = await this.prisma.user.findMany({
      where: { role: 'admin', deletedAt: null },
      select: { id: true, email: true },
    })
    for (const a of admins) {
      await this.notifications
        .enqueue({
          userId: a.id,
          toEmail: a.email,
          template: 'welcome',
          subject: 'Débito automático sin éxito',
          dedupeKey: `debito-agotado:${intentId}:${a.id}`,
          inAppOnly: true,
          type: 'payment',
          title: 'Débito automático sin éxito',
          body: `${nombre ?? 'Un estudiante'} tuvo 3 rechazos seguidos del cobro automático. Ya no se reintenta: hay que contactarlo para que pague.`,
          linkUrl: `/admin/users/${userId}`,
        })
        .catch(() => null)
    }
  }

  /**
   * Desactiva el débito automático: anula la fuente en Wompi (si falla, se
   * desactiva igual y queda en el log) y limpia todo lo del débito, también la
   * marca y los últimos 4, para que la pantalla no muestre una tarjeta que ya
   * no se cobra.
   */
  async desactivar(userId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { userId } })
    if (!sub) throw new NotFoundException('No tienes una suscripción.')
    await this.anularFuenteSegura(sub.wompiPaymentSourceId)
    return this.prisma.subscription.update({
      where: { userId },
      data: {
        autoDebit: false,
        wompiPaymentSourceId: null,
        cardBrand: null,
        cardLast4: null,
        autoDebitFailures: 0,
        nextChargeAttemptAt: null,
      },
      include: { plan: true },
    })
  }
}

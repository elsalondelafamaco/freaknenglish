import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { SubscriptionStatus } from '@prisma/client'

@Injectable()
export class SubscriptionsService {
  constructor(private prisma: PrismaService) {}

  /**
   * Activate / extend a subscription after Wompi APPROVED.
   *
   * El mes NO empieza a correr mientras el estudiante no tenga profesor
   * asignado: sería cobrarle días en los que no puede tomar clases. En ese
   * caso la suscripción queda `active` (ya tiene acceso a la plataforma) pero
   * con `startedAt`/`currentPeriodEnd` en null; el reloj arranca en
   * `startPeriodOnTeacherAssigned`, al asignarle profe.
   */
  async activateForUser(userId: string, planId: string, opts?: { inicio?: Date | null }) {
    const now = new Date()
    const [existing, user] = await Promise.all([
      this.prisma.subscription.findUnique({ where: { userId } }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { assignedTeacherId: true } }),
    ])
    const tieneProfe = !!user?.assignedTeacherId

    // Reserva de cupo pagada ANTES de la fecha de inicio acordada: el plan
    // arranca ese día y el mes se cuenta desde ahí, igual que en "Reactivar
    // alumno" (la fecha de inicio futura se conserva). Solo si no tiene ya un mes
    // corriendo: quien renueva por adelantado sigue concatenando abajo.
    const yaCorriendo = existing?.status === 'active' && !!existing.currentPeriodEnd && existing.currentPeriodEnd > now
    const inicioFuturo = opts?.inicio && opts.inicio > now ? opts.inicio : null
    if (inicioFuturo && !yaCorriendo && !(existing?.startedAt && existing.startedAt > now)) {
      const MES = 30 * 24 * 60 * 60 * 1000
      const data = {
        status: SubscriptionStatus.active,
        planId,
        startedAt: inicioFuturo,
        currentPeriodEnd: new Date(inicioFuturo.getTime() + MES),
        canceledAt: null,
        cancelAt: null,
        pendienteDePago: false,
      }
      return this.prisma.subscription.upsert({ where: { userId }, update: data, create: { userId, ...data } })
    }

    if (!tieneProfe) {
      const data = {
        status: SubscriptionStatus.active,
        planId,
        startedAt: null,
        currentPeriodEnd: null,
        canceledAt: null,
        cancelAt: null,
      }
      return this.prisma.subscription.upsert({
        where: { userId },
        update: data,
        create: { userId, ...data },
      })
    }

    // Mes fiado: el admin ya le extendió el plan sin que pagara. Este pago CUBRE
    // ese mes; sumarle otro encima le regalaba un mes (le pasó a una alumna que
    // pagó con débito automático después de la extensión). Solo si el mes fiado
    // sigue corriendo: si ya se venció sin pagar, el pago da un mes desde hoy,
    // como cualquier plan vencido.
    if (
      existing?.pendienteDePago &&
      existing.status === 'active' &&
      existing.currentPeriodEnd &&
      existing.currentPeriodEnd > now
    ) {
      return this.prisma.subscription.update({
        where: { userId },
        data: { status: SubscriptionStatus.active, planId, pendienteDePago: false, canceledAt: null, cancelAt: null },
      })
    }

    // Alumno que vuelve con fecha de inicio futura (el admin le fijó "Empieza el
    // 14-dic"): pagar antes de empezar NO adelanta el inicio. Antes `startedAt`
    // pasaba a ser el día del pago y las clases podían aparecer antes de lo
    // acordado. Se conserva la fecha y el mes se cuenta desde ella:
    //  - si ya tenía ese mes cubierto (activo, sin "pendiente de pago", que se
    //    resolvió arriba), este pago es una renovación y suma un mes al final;
    //  - si no (sin fin, o un fin viejo anterior al inicio), cubre el primer mes:
    //    fin = inicio + 30 días.
    if (existing?.startedAt && existing.startedAt > now) {
      const MES = 30 * 24 * 60 * 60 * 1000
      const finVigente = existing.currentPeriodEnd
      const yaCubierto = existing.status === 'active' && !!finVigente && finVigente > existing.startedAt
      const nextPeriodEnd = yaCubierto
        ? new Date(finVigente!.getTime() + MES)
        : new Date(existing.startedAt.getTime() + MES)
      return this.prisma.subscription.update({
        where: { userId },
        data: {
          status: SubscriptionStatus.active,
          planId,
          currentPeriodEnd: nextPeriodEnd,
          canceledAt: null,
          cancelAt: null,
          pendienteDePago: false,
        },
      })
    }

    // Renovación anticipada: el nuevo mes se concatena al período vigente.
    const base =
      existing?.status === 'active' && existing.currentPeriodEnd && existing.currentPeriodEnd > now
        ? existing.currentPeriodEnd
        : now
    const nextPeriodEnd = new Date(base.getTime() + 30 * 24 * 60 * 60 * 1000)
    return this.prisma.subscription.upsert({
      where: { userId },
      update: { status: SubscriptionStatus.active, planId, startedAt: now, currentPeriodEnd: nextPeriodEnd, canceledAt: null, cancelAt: null, pendienteDePago: false },
      create: { userId, planId, status: SubscriptionStatus.active, startedAt: now, currentPeriodEnd: nextPeriodEnd },
    })
  }

  /**
   * Arranca el mes de una suscripción que estaba esperando profesor. Se llama
   * al asignar profe (automático o manual). Idempotente: si el período ya
   * estaba corriendo no lo toca, para no regalar ni quitar días.
   */
  async startPeriodOnTeacherAssigned(userId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { userId } })
    if (!sub || sub.status !== SubscriptionStatus.active) return null
    if (sub.currentPeriodEnd) return sub // ya estaba corriendo
    const now = new Date()
    return this.prisma.subscription.update({
      where: { userId },
      data: { startedAt: now, currentPeriodEnd: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000) },
    })
  }

  cancel(userId: string) {
    return this.prisma.subscription.update({
      where: { userId },
      data: { status: SubscriptionStatus.canceled, canceledAt: new Date() },
    })
  }

  resume(userId: string) {
    return this.prisma.subscription.update({
      where: { userId },
      data: { status: SubscriptionStatus.active, canceledAt: null, cancelAt: null },
    })
  }

  mine(userId: string) {
    return this.prisma.subscription.findUnique({ where: { userId }, include: { plan: true } })
  }
}

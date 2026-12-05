import { Injectable, Logger } from '@nestjs/common'
import * as crypto from 'crypto'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { ExchangeService } from '../exchange/exchange.service'
import { SlotsService } from '../scheduling/slots.service'
import { esRenovacionDe, precioDeListaCop } from '../checkout/precio-renovacion'
import { WompiApi, WompiError, TransaccionWompi } from './wompi-api'
import { WompiService } from './wompi.service'
import { DebitoAutomaticoService, MAX_FALLOS_DEBITO } from './debito-automatico.service'

const HORA = 60 * 60 * 1000
const DIA = 24 * HORA
/** Cuánto bloquea un cobro automático (o un pago aprobado) reciente a otro cobro. */
const VENTANA_NO_REPETIR_MS = 20 * HORA
/** Hasta cuántos días después del vencimiento se sigue intentando cobrar. */
const DIAS_GRACIA_REINTENTO = 5
/** Espera corta a que Wompi resuelva el cobro, para no vencer el plan mientras tanto. */
const ESPERAS_MS = [2000, 3000, 5000, 5000]

type SuscripcionConDatos = Prisma.SubscriptionGetPayload<{ include: { plan: true; user: true } }>
type Resultado = 'aprobado' | 'pendiente' | 'rechazado' | 'omitido' | 'error'

/**
 * Cobro mensual contra la fuente de pago del estudiante (débito automático).
 * Lo llama el tick diario ANTES de vencer planes.
 */
@Injectable()
export class CobroAutomaticoService {
  private readonly log = new Logger(CobroAutomaticoService.name)

  constructor(
    private prisma: PrismaService,
    private api: WompiApi,
    private wompi: WompiService,
    private exchange: ExchangeService,
    private slots: SlotsService,
    private debito: DebitoAutomaticoService,
  ) {}

  /**
   * Cobra a quien le toca: débito activo, vence en las próximas 24 h (o ya
   * venció hace poco y toca un reintento) o tiene el mes pendiente de pago, con
   * menos de 3 rechazos seguidos y sin reintento programado a futuro.
   */
  async cobrarDebitosAutomaticos(): Promise<Record<Resultado, number>> {
    const ahora = new Date()
    const resumen: Record<Resultado, number> = { aprobado: 0, pendiente: 0, rechazado: 0, omitido: 0, error: 0 }
    const candidatos = await this.prisma.subscription.findMany({
      where: {
        autoDebit: true,
        wompiPaymentSourceId: { not: null },
        status: { in: ['active', 'expired'] },
        autoDebitFailures: { lt: MAX_FALLOS_DEBITO },
        AND: [
          {
            OR: [
              // Le toca por fecha: vence en las próximas 24 h o venció hace poco.
              { currentPeriodEnd: { not: null, lte: new Date(ahora.getTime() + DIA), gte: new Date(ahora.getTime() - DIAS_GRACIA_REINTENTO * DIA) } },
              // Mes fiado: el admin le extendió el plan sin pagar. Se le cobra ya
              // (ese pago cubre el mes que está usando, no suma otro).
              { pendienteDePago: true, status: 'active' },
            ],
          },
          { OR: [{ nextChargeAttemptAt: null }, { nextChargeAttemptAt: { lte: ahora } }] },
        ],
        user: { deletedAt: null, disabledAt: null, role: 'student' },
      },
      include: { plan: true, user: true },
    })
    for (const sub of candidatos) {
      try {
        resumen[await this.cobrarUno(sub, ahora)]++
      } catch (e) {
        // Un estudiante con problemas no frena a los demás.
        resumen.error++
        this.log.error(`[debito] user=${sub.userId}: ${(e as Error).message}`)
      }
    }
    if (candidatos.length > 0) {
      this.log.log(`[debito] ${candidatos.length} candidato(s): ${JSON.stringify(resumen)}`)
    }
    return resumen
  }

  private async cobrarUno(sub: SuscripcionConDatos, ahora: Date): Promise<Resultado> {
    // Nunca dos cobros en el mismo ciclo: ni con uno automático en curso o
    // reciente, ni con un pago aprobado hace poco que aún no movió el período.
    const desde = new Date(ahora.getTime() - VENTANA_NO_REPETIR_MS)
    const previo = await this.prisma.paymentIntent.findFirst({
      where: {
        userId: sub.userId,
        OR: [
          { esCobroAutomatico: true, status: 'PENDING' },
          { esCobroAutomatico: true, createdAt: { gte: desde } },
          { status: 'APPROVED', approvedAt: { gte: desde } },
        ],
      },
      select: { id: true, status: true },
    })
    if (previo) {
      this.log.log(`[debito] user=${sub.userId} omitido: ya hay un cobro reciente/en curso (${previo.id} ${previo.status})`)
      return 'omitido'
    }
    // Igual que el checkout: un plan retirado no se puede comprar ni renovar.
    if (!sub.plan.isActive) {
      this.log.warn(`[debito] user=${sub.userId} omitido: el plan ${sub.plan.id} está inactivo`)
      return 'omitido'
    }

    // Se cobra EXACTAMENTE como una renovación normal, sin promociones.
    const listaCop = await precioDeListaCop(this.exchange, sub.plan)
    const propias = await this.slots.slotsOfStudent(sub.userId)
    const esRenovacion = esRenovacionDe(sub.user, propias.length, sub.plan.daysPerWeek)
    const amountInCents = listaCop * 100
    const reference = `FREAKN-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
    // `attempts: 1` desde el inicio: es el cobro `<reference>-1` y marca el
    // intento como de cobro directo para `finalizeTransaction`.
    let intent = await this.prisma.paymentIntent.create({
      data: {
        reference,
        userId: sub.userId,
        planId: sub.planId,
        amountInCents,
        currency: 'COP',
        status: 'PENDING',
        customerEmail: sub.user.email,
        customerName: sub.user.fullName,
        customerPhone: sub.user.phone ?? undefined,
        customerDocument: sub.user.documentNumber ?? undefined,
        scheduleJson: esRenovacion ? propias.map((s) => ({ weekday: s.weekday, hour: s.hour })) : undefined,
        esRenovacion,
        ...(esRenovacion ? { assignmentMode: 'auto' } : {}),
        timezone: sub.user.timezone ?? undefined,
        wompiPaymentSourceId: sub.wompiPaymentSourceId,
        cardBrand: sub.cardBrand,
        cardLast4: sub.cardLast4,
        esCobroAutomatico: true,
        attempts: 1,
        paymentStartedAt: ahora,
        wompiMethod: 'CARD',
      },
    })
    const refCobro = `${intent.reference}-1`

    let tx: TransaccionWompi | null
    try {
      tx = await this.api.crearTransaccion({
        reference: refCobro,
        amountInCents,
        email: sub.user.email,
        paymentSourceId: sub.wompiPaymentSourceId!,
      })
    } catch (e) {
      // Si Wompi no contestó, el cobro pudo crearse igual: se busca por referencia.
      tx = e instanceof WompiError && e.code === 'UNAVAILABLE' ? await this.api.transaccionPorReferencia(refCobro) : null
      if (!tx) {
        await this.prisma.paymentIntent.update({ where: { id: intent.id }, data: { status: 'ERROR' } })
        // Wompi rechazó la fuente o los datos: es un fallo del débito. Una caída
        // de Wompi o de las llaves no es culpa de la tarjeta: no se cuenta, y
        // mañana el tick vuelve a intentar (pasadas 20 h del intento).
        if (e instanceof WompiError && (e.code === 'REJECTED' || e.code === 'METHOD_NOT_ENABLED')) {
          this.log.warn(`[debito] user=${sub.userId} Wompi rechazó el cobro: ${e.message}`)
          await this.debito.alFallarCobroAutomatico(intent)
          return 'rechazado'
        }
        this.log.error(`[debito] user=${sub.userId} no se pudo crear el cobro: ${(e as Error).message}`)
        return 'error'
      }
      this.log.warn(`[debito] Wompi no contestó pero el cobro ${refCobro} sí se creó (${tx.id})`)
    }

    intent = await this.prisma.paymentIntent.update({ where: { id: intent.id }, data: { wompiId: tx.id, status: 'PENDING' } })
    this.log.log(`[debito] ${refCobro} → ${tx.id} ${tx.status}`)

    // Con tarjeta el resultado suele salir en segundos. Se espera un poco para
    // que el plan no se venza mientras el cobro está en vuelo; si no sale, lo
    // cierran el webhook o la conciliación de 5 minutos.
    for (let i = 0; tx.status === 'PENDING' && i < ESPERAS_MS.length; i++) {
      await new Promise((r) => setTimeout(r, ESPERAS_MS[i]))
      tx = (await this.api.transaccion(tx.id)) ?? tx
    }
    if (tx.status === 'PENDING') return 'pendiente'
    await this.wompi.finalizeTransaction(tx, 'cobro-automatico')
    return tx.status === 'APPROVED' ? 'aprobado' : 'rechazado'
  }
}

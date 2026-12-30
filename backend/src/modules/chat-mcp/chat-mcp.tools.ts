import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import { env } from '../../config/env'
import { PrismaService } from '../../prisma/prisma.service'
import { ExchangeService } from '../exchange/exchange.service'
import { mejorPromo, precioListaCop, type PromoElegible } from '../promotions/promo-precio'
import { PromotionsService } from '../promotions/promotions.service'
import { motivoSeleccionInvalida, SlotsService, type SlotRef } from '../scheduling/slots.service'
import { diaEnTexto, franjasEnTexto, horaEnTexto, leerFranjas } from './chat-mcp.horario'

export type Respuesta =
  | { ok: true; data: Record<string, unknown>; links: Array<{ kind: string; label: string; url: string }>; truncated: false; test: false }
  | { ok: false; error: { code: 'invalid_input' | 'not_found' | 'unavailable'; message: string; retryable: boolean; retry_after_s: null } }

const ZONA = 'America/Bogota'
const CACHE_MS = 10_000
const MAX_CACHE = 200
const MAX_ALTERNATIVAS = 5

const planId = z.string().trim().regex(/^[a-z0-9-]{1,40}$/)
const entradas = {
  get_course_plans: z.object({}).strict(),
  check_course_schedule: z.object({ plan_id: planId, slots: z.string().trim().max(200).optional() }).strict(),
}
export type NombreHerramienta = keyof typeof entradas

/** Lo que ve la plataforma en `tools/list`. Todo es de solo lectura. */
export const HERRAMIENTAS = [
  {
    name: 'get_course_plans',
    title: 'Planes y precios del One on One',
    description:
      'Planes que se venden hoy, precio mensual en dólares y en pesos, y la promoción vigente con el precio que queda. Los pesos cambian con el dólar del día: el valor exacto es el de la página al pagar.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'check_course_schedule',
    title: 'Horarios con cupo del One on One',
    description:
      'Sin «slots»: las horas que hoy tienen profesor para ese plan. Con «slots»: si ese horario completo tiene profesor y, si no, hasta 5 parecidos que sí. Siempre en hora de Colombia. No aparta nada.',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'El id del plan que dio get_course_plans, como 3-dias' },
        slots: {
          type: 'string',
          description:
            'Días y horas que quiere la persona, en hora de Colombia y tantos como clases tenga el plan: «lunes 18:00, miércoles 18:00, viernes 7:00»',
        },
      },
      required: ['plan_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
]

const falla = (code: 'invalid_input' | 'not_found' | 'unavailable', message: string): Respuesta => ({
  ok: false,
  error: { code, message, retryable: code === 'unavailable', retry_after_s: null },
})
const bien = (data: Record<string, unknown>, label: string, ruta: string): Respuesta => ({
  ok: true,
  data,
  links: [{ kind: 'checkout', label, url: `${env.PUBLIC_SITE_URL.replace(/\/$/, '')}${ruta}` }],
  truncated: false,
  test: false,
})
const cop = (amount: number) => ({ amount, currency: 'COP' })
const usd = (amount: number) => ({ amount, currency: 'USD' })

@Injectable()
export class ChatMcpTools {
  private readonly cache = new Map<string, { hasta: number; valor: Promise<Respuesta> }>()

  constructor(
    private prisma: PrismaService,
    private exchange: ExchangeService,
    private promos: PromotionsService,
    private slots: SlotsService,
  ) {}

  existe(nombre: unknown): nombre is NombreHerramienta {
    return typeof nombre === 'string' && Object.prototype.hasOwnProperty.call(entradas, nombre)
  }

  async llamar(nombre: NombreHerramienta, args: unknown): Promise<Respuesta> {
    const leido = entradas[nombre].safeParse(args ?? {})
    if (!leido.success) return falla('invalid_input', 'Los datos de la consulta no son válidos.')
    // La disponibilidad recorre los horarios de todos los profes: la misma
    // pregunta repetida en pocos segundos comparte una sola respuesta.
    const clave = `${nombre} ${JSON.stringify(leido.data)}`
    const guardado = this.cache.get(clave)
    if (guardado && guardado.hasta > Date.now()) return guardado.valor
    const valor =
      nombre === 'get_course_plans'
        ? this.planes()
        : this.horario(leido.data as z.infer<(typeof entradas)['check_course_schedule']>)
    if (this.cache.size >= MAX_CACHE) this.cache.clear()
    this.cache.set(clave, { hasta: Date.now() + CACHE_MS, valor })
    valor.catch(() => this.cache.delete(clave))
    return valor
  }

  private async planes(): Promise<Respuesta> {
    const [planes, trm, publicas] = await Promise.all([
      this.prisma.plan.findMany({ where: { isActive: true }, orderBy: { daysPerWeek: 'asc' } }),
      this.exchange.getCurrentTrm(),
      this.promos.publicas({}),
    ])
    // `publicas` ya quitó las campañas que solo valen con su enlace.
    const candidatas = publicas.map(
      (p): PromoElegible & (typeof publicas)[number] => ({
        ...p,
        audience: 'ALL',
        code: null,
        utmSource: null,
        utmMedium: null,
        utmCampaign: null,
      }),
    )
    return bien(
      {
        plans: planes.map((p) => {
          const enUsd = !!p.priceUsd && p.priceUsd > 0
          // Sin el dólar oficial, los pesos de un plan en dólares serían inventados.
          const hayPesos = !enUsd || trm.source !== 'fallback'
          const opcion = (esRenovacion: boolean) => {
            const m = mejorPromo(candidatas, p, trm.valueCop, esRenovacion, null)
            if (!m) return null
            const { promo, precio } = m
            return {
              name: promo.checkoutLabel ?? promo.badgeText ?? promo.bannerText,
              discount:
                promo.discountType === 'PERCENT' ? `${promo.discountValue} %` : `${promo.discountValue} ${promo.discountType}`,
              price_usd: precio.finalUsd === null ? null : usd(precio.finalUsd),
              price_cop: hayPesos ? cop(precio.finalCop) : null,
              ends_at: promo.endsAt?.toISOString() ?? null,
            }
          }
          return {
            id: p.id,
            name: p.name,
            classes_per_week: p.daysPerWeek,
            price_usd: enUsd ? usd(p.priceUsd as number) : null,
            price_cop: hayPesos ? cop(precioListaCop(p, trm.valueCop)) : null,
            // Lo que paga quien entra hoy. La renovación puede tener otra, o ninguna.
            new_student_promotion: opcion(false),
            renewal_promotion: opcion(true),
          }
        }),
        cop_is_approximate: true,
        timezone: ZONA,
      },
      'Ver planes',
      '/checkout',
    )
  }

  private async horario({ plan_id, slots }: { plan_id: string; slots?: string }): Promise<Respuesta> {
    const plan = await this.prisma.plan.findFirst({ where: { id: plan_id, isActive: true } })
    if (!plan) return falla('not_found', 'Ese plan no se vende hoy.')
    const comun = { plan: { id: plan.id, name: plan.name }, classes_per_week: plan.daysPerWeek, timezone: ZONA }
    const ruta = `/checkout/schedule/${encodeURIComponent(plan.id)}`

    if (!slots) {
      const { hints } = await this.slots.hints([], undefined, plan.daysPerWeek)
      const porDia = new Map<number, number[]>()
      for (const h of hints) if (h.auto) porDia.set(h.weekday, [...(porDia.get(h.weekday) ?? []), h.hour])
      return bien(
        {
          ...comun,
          open_hours: [...porDia].map(([d, horas]) => ({ day: diaEnTexto(d), hours: horas.map(horaEnTexto).join(', ') })),
          note: 'Cada hora tiene profesor por separado. El horario completo se comprueba con los días y horas elegidos.',
        },
        'Elegir horario',
        ruta,
      )
    }

    const franjas = leerFranjas(slots)
    if (typeof franjas === 'string') return falla('invalid_input', franjas)
    const motivo = motivoSeleccionInvalida(franjas, await this.slots.getConfig(), plan.daysPerWeek)
    if (motivo) return falla('invalid_input', `${motivo}.`)
    const { assignable, sugerencias } = await this.slots.sugerirHorarios(franjas, plan.daysPerWeek)
    const enlace = (s: SlotRef[]) => s.map((f) => `${f.weekday}-${f.hour}`).join(',')
    return bien(
      {
        ...comun,
        requested: franjasEnTexto(franjas),
        available: assignable,
        alternatives: sugerencias.slice(0, MAX_ALTERNATIVAS).map((s) => franjasEnTexto(s)),
        // Consultar no aparta: el cupo se toma al pagar.
        held: false,
      },
      assignable ? 'Tomar este horario' : 'Elegir horario',
      assignable ? `${ruta}?slots=${encodeURIComponent(enlace(franjas))}` : ruta,
    )
  }
}

import { ExchangeService } from '../exchange/exchange.service'
import { PlanPrecio, precioListaCop } from '../promotions/promo-precio'

/**
 * Lo que el checkout y el cobro automático tienen que decidir IGUAL: si no, el
 * débito automático cobraría un monto o marcaría la renovación distinto a como
 * lo haría la persona pagando a mano.
 */

/**
 * Precio de lista en COP: el precio en USD del plan convertido con la TRM de
 * este instante, o el fijo en COP si el plan no tiene USD. Sin promociones.
 */
export async function precioDeListaCop(exchange: ExchangeService, plan: PlanPrecio): Promise<number> {
  let trmCop = 0
  if (plan.priceUsd && plan.priceUsd > 0) trmCop = (await exchange.getCurrentTrm()).valueCop
  return precioListaCop(plan, trmCop)
}

/**
 * ¿Es una renovación? Solo con profe asignado, con franjas propias y con tantas
 * franjas como días por semana tiene el plan: si compra un plan de más días
 * hay que elegir las horas nuevas, así que ya no es renovación.
 */
export function esRenovacionDe(buyer: { assignedTeacherId: string | null } | null | undefined, franjasPropias: number, daysPerWeek: number): boolean {
  return !!buyer?.assignedTeacherId && franjasPropias > 0 && franjasPropias === daysPerWeek
}

import { randomInt } from 'node:crypto'

/** Reglas y fechas de las reservas de cupo, sin dependencias. */

/** Sin 0/o ni 1/l/i: si alguien lo dicta o lo copia a mano no se confunde. */
const ALFABETO = '23456789abcdefghjkmnpqrstuvwxyz'
const LARGO_CODIGO = 10
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/
const BOGOTA_OFFSET_MS = 5 * 60 * 60 * 1000

/** ~8×10^14 combinaciones con azar criptográfico: el link no se adivina probando. */
export function nuevoCodigo() {
  return Array.from({ length: LARGO_CODIGO }, () => ALFABETO[randomInt(ALFABETO.length)]).join('')
}

/** Un instante → su día en Colombia, AAAA-MM-DD. */
export function diaBogota(d: Date): string {
  return new Date(d.getTime() - BOGOTA_OFFSET_MS).toISOString().slice(0, 10)
}
/** Hoy en Colombia como AAAA-MM-DD. */
export const hoyBogota = (ahora = new Date()) => diaBogota(ahora)
/** "2027-01-05" → medianoche de ese día en Bogotá. */
export const inicioDelDia = (f: string) => new Date(`${f}T00:00:00-05:00`)
/** "2027-01-05" → el FINAL de ese día en Bogotá: la reserva vale todo el día. */
export const finDelDia = (f: string) => new Date(`${f}T23:59:59.999-05:00`)

const masDias = (f: string, n: number) => {
  const d = new Date(`${f}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
/** El mismo día del mes siguiente, o el último si ese mes es más corto. */
function masUnMes(f: string): string {
  const [a, m, d] = f.split('-').map(Number)
  const ultimo = new Date(Date.UTC(a, m + 1, 0)).getUTCDate()
  return new Date(Date.UTC(a, m, Math.min(d, ultimo))).toISOString().slice(0, 10)
}

/** Entre qué días puede empezar quien separa su cupo con el abono: mañana y un mes. */
export function ventanaDeAbono(ahora = new Date()) {
  const hoy = hoyBogota(ahora)
  return { desde: masDias(hoy, 1), hasta: masUnMes(hoy) }
}

/** El motivo por el que no puede empezar ese día, o null. */
export function motivoInicioInvalido(f: unknown, ahora = new Date()): string | null {
  if (typeof f !== 'string' || !FECHA_RE.test(f) || Number.isNaN(Date.parse(`${f}T00:00:00Z`)) || masDias(f, 0) !== f) {
    return 'Elige el día en que quieres empezar'
  }
  const { desde, hasta } = ventanaDeAbono(ahora)
  if (f < desde) return 'Para separar el cupo, elige una fecha de inicio desde mañana'
  if (f > hasta) return 'El cupo se guarda máximo un mes: elige una fecha más cercana'
  return null
}

/** El resto se paga ANTES de empezar: el cupo se guarda hasta el final del día anterior. */
export function guardarHasta(startsOn: Date, ahora = new Date()): Date {
  const vispera = masDias(diaBogota(startsOn), -1)
  const hoy = hoyBogota(ahora)
  // Un pago que el banco confirmó tarde no puede nacer vencido.
  return finDelDia(vispera < hoy ? hoy : vispera)
}

/** La mitad de lo que cuesta hoy el primer mes, en pesos enteros. */
export const mitadDe = (precioCop: number) => Math.ceil(precioCop / 2)

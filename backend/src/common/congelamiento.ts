/**
 * Límites de un congelamiento de plan, en instantes reales.
 *
 * Las fechas del formulario ("2026-12-09") son días de Colombia. Antes se
 * guardaban como medianoche UTC, que en Bogotá son las 7 p. m. del día ANTERIOR:
 * "desde el 9" empezaba la noche del 8 y "hasta el 17" terminaba la noche del 16.
 * Las clases de la noche quedaban del lado equivocado. Ahora se guardan como
 * medianoche de Bogotá (ver `fechaDeCongelamiento`), y los congelamientos viejos
 * —guardados a medianoche UTC exacta— se leen igual aquí.
 */

type Congelamiento = {
  status: string
  pausedAt: Date | null
  pausedFrom: Date | null
  pausedUntil: Date | null
}

const CINCO_HORAS = 5 * 60 * 60 * 1000

/** "2026-12-09" → medianoche de ese día en Bogotá. Otra cosa: el instante tal cual. */
export function fechaDeCongelamiento(valor?: string | null): Date | null {
  if (!valor) return null
  const d = /^\d{4}-\d{2}-\d{2}$/.test(valor) ? new Date(`${valor}T00:00:00-05:00`) : new Date(valor)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Un límite viejo a medianoche UTC exacta era un día elegido: se pasa a medianoche de Bogotá. */
function normalizar(d: Date): Date {
  const esMedianocheUtc =
    d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0
  return esMedianocheUtc ? new Date(d.getTime() + CINCO_HORAS) : d
}

/** Desde cuándo rige el congelamiento (null si no hay ninguno registrado). */
export function inicioDelCongelamiento(sub: Pick<Congelamiento, 'pausedAt' | 'pausedFrom'>): Date | null {
  const desde = sub.pausedFrom ?? sub.pausedAt
  return desde ? normalizar(desde) : null
}

/** Hasta cuándo (sin incluirlo): null si no tiene fecha de regreso. */
export function finDelCongelamiento(sub: Pick<Congelamiento, 'pausedUntil'>): Date | null {
  return sub.pausedUntil ? normalizar(sub.pausedUntil) : null
}

/**
 * ¿La clase cae dentro del congelamiento? Desde el inicio hasta la fecha de
 * regreso (sin incluirla). Sin fecha de regreso, todo lo que viene. Un
 * congelamiento programado (plan aún activo con inicio futuro) también cuenta:
 * así el profe ve desde ya qué clases no se darán.
 */
export function claseEnCongelamiento(startsAt: Date, sub: Congelamiento | null | undefined): boolean {
  if (!sub) return false
  if (sub.status !== 'paused' && sub.status !== 'active') return false
  const desde = inicioDelCongelamiento(sub)
  if (!desde) {
    // Congelamiento viejo sin fechas guardadas: solo se sabe que está pausado
    // ahora, así que se marcan las clases que todavía no pasan.
    return sub.status === 'paused' && startsAt.getTime() >= Date.now()
  }
  if (startsAt < desde) return false
  const hasta = finDelCongelamiento(sub)
  return !hasta || startsAt < hasta
}

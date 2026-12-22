import { BadRequestException, Injectable, Logger } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { IS_ACTIVE_TEACHER } from '../../common/roles'

export interface SlotRef {
  weekday: number
  hour: number
}

export interface ScheduleConfig {
  days: number[]
  startHour: number
  endHour: number
  maxPerDay: number
  durationMin: number
}

const DEFAULT_CONFIG: ScheduleConfig = {
  days: [1, 2, 3, 4, 5],
  // Jornada real de los profes: primera clase 6:00, última 20:00 (termina
  // 20:50). `endHour` es INCLUSIVO, por eso 20 y no 21.
  startHour: 6,
  endHour: 20,
  maxPerDay: 1,
  durationMin: 50,
}

export const PENDING_HOLD_MINUTES = 20
const HOLD_BUSINESS_DAYS = 10
/**
 * Estados de una franja que cuentan como OCUPADA. `reserved` es la de una
 * reserva de cupo del admin: no tiene alumno todavía, pero no se le puede dar a
 * nadie más hasta que se pague, se cancele o venza.
 */
export const ESTADOS_OCUPADOS = ['pending', 'active', 'held', 'reserved']
/** Una reserva con un pago empezado hace menos de esto no se vence por debajo del pagador. */
const GRACIA_PAGO_RESERVA_MIN = 30

/**
 * Marca en `Class.cancelReason` las clases que canceló el sistema al vencer el
 * hold, no una persona. Es lo que permite regenerarlas después sin resucitar
 * las que un profe canceló a propósito.
 */
export const MOTIVO_HOLD_VENCIDO = 'hold_expired'

/** 0=domingo … 6=sábado, como los guarda `ScheduleSlot.weekday`. */
export const DIAS_SEMANA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

const key = (s: SlotRef) => `${s.weekday}:${s.hour}`

/**
 * ¿Caben TODAS las horas que ocuparía la clase en las libres del profesor?
 *
 * Con 50 min es una sola casilla y da igual, pero con 75 son dos: mirar solo la
 * de inicio ofrecía las 6:00 a un comprador de clase larga aunque las 7:00 ya
 * estuvieran tomadas, y el choque solo aparecía al final del proceso.
 */
function cabeElTramo(libres: Set<string>, s: SlotRef, span: number): boolean {
  for (let i = 0; i < span; i++) if (!libres.has(`${s.weekday}:${s.hour + i}`)) return false
  return true
}

/**
 * Reglas de una selección de franjas contra la ventana y el plan. Devuelve el
 * motivo del primer incumplimiento, o `null` si es válida.
 *
 * Es la ÚNICA definición de "selección válida": la usa `validateSelection`
 * para rechazar una compra y `sugerirHorarios` para no proponer nunca un horario
 * que después el pago rechazaría. Con `durationMin` de 75, una clase ocupa
 * también la hora siguiente, así que no cabe al final de la ventana ni pegada
 * a otra franja del mismo día.
 */
export function motivoSeleccionInvalida(
  slots: SlotRef[],
  cfg: ScheduleConfig,
  daysPerWeek: number,
  durationMin = 50,
): string | null {
  if (!Array.isArray(slots) || slots.length !== daysPerWeek) {
    return `Debes seleccionar exactamente ${daysPerWeek} franjas`
  }
  // Horas-celda que abarca cada clase (75 min ⇒ 2 celdas).
  const span = Math.max(1, Math.ceil(durationMin / 60))
  const perDay = new Map<number, number>()
  const seen = new Set<string>()
  for (const s of slots) {
    if (!Number.isInteger(s?.weekday) || !Number.isInteger(s?.hour)) return 'Franja inválida'
    if (!cfg.days.includes(s.weekday)) return 'Día fuera de la ventana permitida'
    if (s.hour < cfg.startHour || s.hour > cfg.endHour) return 'Hora fuera de la ventana permitida'
    if (s.hour + span - 1 > cfg.endHour) {
      return `Una clase de ${durationMin} min que empieza a las ${s.hour}:00 se sale de la ventana de horario (última franja ${cfg.endHour}:00)`
    }
    if (seen.has(key(s))) return 'Franja repetida'
    seen.add(key(s))
    perDay.set(s.weekday, (perDay.get(s.weekday) ?? 0) + 1)
    if ((perDay.get(s.weekday) ?? 0) > cfg.maxPerDay) return `Máximo ${cfg.maxPerDay} clase(s) por día`
  }
  if (span > 1) {
    for (const a of slots) {
      for (const b of slots) {
        if (a === b || a.weekday !== b.weekday) continue
        if (Math.abs(a.hour - b.hour) < span) {
          return `Las franjas del mismo día deben ir separadas: una clase de ${durationMin} min ocupa también la(s) hora(s) siguiente(s)`
        }
      }
    }
  }
  return null
}

/**
 * Qué tan lejos queda una franja propuesta de la que pidió. Cambiar de día pesa
 * más que correrse de hora: quien pidió los lunes a las 8 suele preferir los
 * lunes a las 10 antes que los martes a las 8.
 */
function distanciaEntreFranjas(pedida: SlotRef, propuesta: SlotRef): number {
  const horas = Math.abs(pedida.hour - propuesta.hour)
  return pedida.weekday === propuesta.weekday ? horas : 3 + horas
}

/** Cuántas alternativas se le muestran a quien no tiene cupo inmediato. */
const MAX_SUGERENCIAS = 10
/** Opciones por franja y estados que se conservan en la búsqueda por profesor. */
const OPCIONES_POR_FRANJA = 6
const ANCHO_DEL_HAZ = 30
/**
 * Tope de opciones que aporta cada profe. Sin él, un mismo profe llenaba la
 * lista con variaciones de una hora de la misma idea (13-13-13, 13-13-12,
 * 13-12-13…); con él, las diez opciones son de verdad distintas.
 */
const MAX_POR_PROFE = 3

/** Quién ocupa una celda "día:hora" del horario de un profesor, y por qué. */
export interface CeldaOcupada {
  studentId: string | null
  /** Nombre para los mensajes; una reserva de pago aún no tiene estudiante. */
  quien: string
  /** Hora de INICIO de la clase dueña. Si no coincide con la celda, la invade. */
  horaInicio: number
  durationMin: number
  /** `false` ⇒ la celda la invade una clase larga que empieza antes. */
  esInicio: boolean
}

/**
 * Fusiona celdas contiguas del mismo día en rangos "HH:00".
 *
 * Gemela de `cellsToRanges` (`teacher.availability.tsx`): la misma operación en
 * el otro extremo del cable. Se duplica a conciencia — no hay paquete compartido
 * entre backend y storefront y montarlo por veinte líneas no se paga.
 */
export function celdasARangos(
  celdas: Iterable<string>,
): Array<{ weekday: number; startsAt: string; endsAt: string }> {
  const porDia = new Map<number, number[]>()
  for (const k of celdas) {
    const [d, h] = k.split(':').map(Number)
    if (!Number.isInteger(d) || !Number.isInteger(h)) continue
    if (!porDia.has(d)) porDia.set(d, [])
    porDia.get(d)!.push(h)
  }
  const hh = (n: number) => `${String(n).padStart(2, '0')}:00`
  const out: Array<{ weekday: number; startsAt: string; endsAt: string }> = []
  for (const [d, horas] of porDia) {
    horas.sort((a, b) => a - b)
    let inicio = horas[0]
    let previa = horas[0]
    for (let i = 1; i <= horas.length; i++) {
      const h = horas[i]
      if (h !== previa + 1) {
        out.push({ weekday: d, startsAt: hh(inicio), endsAt: hh(previa + 1) })
        inicio = h
      }
      previa = h
    }
  }
  return out.sort((a, b) => a.weekday - b.weekday || a.startsAt.localeCompare(b.startsAt))
}

/**
 * ¿La disponibilidad declarada cubre una clase que arranca a `hour` y dura
 * `durationMin`? El editor fusiona las horas contiguas pintadas en un solo
 * rango (`cellsToRanges`), así que basta con que UNO abarque el intervalo.
 *
 * Vive aquí —y no dentro de un servicio— porque la comprobación la necesitan
 * tanto la asignación (`SchedulingService`) como el reagendar recurrente
 * (`TeachersService`). Tenerla duplicada fue justo lo que dejó que las dos se
 * desincronizaran: una validaba la disponibilidad y la otra no.
 */
export function availabilityCovers(
  avail: Array<{ weekday: number; startsAt: string; endsAt: string }>,
  weekday: number,
  hour: number,
  durationMin: number,
): boolean {
  const toMin = (s: string) => {
    const [h, m] = s.split(':').map(Number)
    return (h ?? 0) * 60 + (m ?? 0)
  }
  const needStart = hour * 60
  const needEnd = needStart + durationMin
  return avail.some(
    (r) => r.weekday === weekday && toMin(r.startsAt) <= needStart && toMin(r.endsAt) >= needEnd,
  )
}

/** Suma n días hábiles (L–V, sin festivos — decisión Q1). */
export function addBusinessDays(from: Date, n: number): Date {
  const d = new Date(from)
  let added = 0
  while (added < n) {
    d.setDate(d.getDate() + 1)
    const wd = d.getDay()
    if (wd !== 0 && wd !== 6) added++
  }
  return d
}

/**
 * Lógica de franjas recurrentes (ScheduleSlot): configuración de la ventana
 * global, matching de disponibilidad SIN exponer profesores, reservas de pago
 * (pending, 20 min), holds de 10 días hábiles y limpieza. Ver docs/SDD-scheduling-v2.md.
 */
@Injectable()
export class SlotsService {
  private readonly log = new Logger(SlotsService.name)
  constructor(private prisma: PrismaService) {}

  // ── Config ──────────────────────────────────────────────────────────
  async getConfig(): Promise<ScheduleConfig> {
    const rows = await this.prisma.appSetting.findMany({
      where: { key: { in: ['schedule.days', 'schedule.startHour', 'schedule.endHour', 'schedule.maxPerDay'] } },
    })
    const map = new Map(rows.map((r) => [r.key, r.value as any]))
    const num = (k: string, d: number) => {
      const v = map.get(k)
      const n = typeof v === 'number' ? v : Number((v as any)?.value ?? v)
      return Number.isFinite(n) && n >= 0 ? n : d
    }
    let days = DEFAULT_CONFIG.days
    const rawDays = map.get('schedule.days')
    const arr = Array.isArray(rawDays) ? rawDays : (rawDays as any)?.value
    if (Array.isArray(arr) && arr.length > 0) {
      days = arr.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    }
    return {
      days,
      startHour: num('schedule.startHour', DEFAULT_CONFIG.startHour),
      endHour: num('schedule.endHour', DEFAULT_CONFIG.endHour),
      maxPerDay: Math.max(1, num('schedule.maxPerDay', DEFAULT_CONFIG.maxPerDay)),
      durationMin: DEFAULT_CONFIG.durationMin,
    }
  }

  async updateConfig(body: Partial<Pick<ScheduleConfig, 'days' | 'startHour' | 'endHour' | 'maxPerDay'>>) {
    const set = (k: string, v: unknown) =>
      this.prisma.appSetting.upsert({ where: { key: k }, update: { value: v as any }, create: { key: k, value: v as any } })
    if (body.days !== undefined) await set('schedule.days', body.days)
    if (body.startHour !== undefined) await set('schedule.startHour', body.startHour)
    if (body.endHour !== undefined) await set('schedule.endHour', body.endHour)
    if (body.maxPerDay !== undefined) await set('schedule.maxPerDay', body.maxPerDay)
    return this.getConfig()
  }

  /**
   * Valida una selección contra la ventana global y el plan. `durationMin`
   * (default 50) aplica a planes internos con clases largas: una clase de
   * 75 min ocupa también la hora siguiente, así que no cabe al final de la
   * ventana ni pegada a otra franja del mismo día.
   */
  async validateSelection(slots: SlotRef[], daysPerWeek: number, durationMin = 50): Promise<ScheduleConfig> {
    const cfg = await this.getConfig()
    const motivo = motivoSeleccionInvalida(slots, cfg, daysPerWeek, durationMin)
    if (motivo) throw new BadRequestException(motivo)
    return cfg
  }

  // ── Matching (sin exponer profesores) ───────────────────────────────
  /**
   * Celdas semanales que un profesor NO puede darle a otro estudiante, ya
   * expandidas por la duración de la clase de SU dueño: una de 75 min que
   * empieza a las 6:00 ocupa las 6 Y las 7.
   *
   * Es la ÚNICA definición de "ocupado" del sistema. Vivía metida dentro de
   * `freeSlotsByTeacher` y los otros cuatro sitios que necesitaban lo mismo la
   * reimplementaron por su cuenta —tres de ellos mal, mirando solo la hora de
   * inicio—, que es exactamente cómo se coló que las 7:00 de una clase de las
   * 6:00 se ofrecieran como libres.
   *
   * Devuelve un Map y no un Set a propósito: `.has(k)` sigue sirviendo igual
   * para quien solo pregunta, y `.get(k)` da el nombre de quien la ocupa, que
   * hace falta para poder decir CON QUIÉN choca.
   */
  async celdasOcupadasPorProfe(opts?: {
    teacherIds?: string[]
    excludeStudentId?: string
    /** Las franjas de ESTA reserva de cupo cuentan como libres (para quien la paga). */
    excludeReservaId?: string
  }): Promise<Map<string, Map<string, CeldaOcupada>>> {
    const excludeStudentId = opts?.excludeStudentId
    // Higiene: las reservas vencidas no deben ocupar franjas ni causar conflictos.
    await this.cleanupExpiredPending()
    await this.expirarReservasVencidas()
    // Los intents PENDING del propio estudiante tampoco lo bloquean (renovación/reintento).
    let ownIntentIds: string[] = []
    if (excludeStudentId) {
      const own = await this.prisma.paymentIntent.findMany({
        where: { userId: excludeStudentId, status: 'PENDING' },
        select: { id: true },
      })
      ownIntentIds = own.map((o) => o.id)
    }
    const occupied = await this.prisma.scheduleSlot.findMany({
        // Las franjas del propio estudiante (renovación) cuentan como libres para él.
        //
        // NO añadir aquí un filtro de `student.deletedAt`: parece el arreglo
        // obvio para las franjas de alumnos eliminados, pero mentiría en la
        // dirección peligrosa. La hora se pintaría libre y al crear la franja
        // saltaría igual el único [teacherId, weekday, hour]. La única forma de
        // soltarlas es BORRARLAS — lo hace `softDeleteUser` al eliminar, y el
        // barrido de "Salud del horario" con las que ya quedaron sueltas.
        where: {
        status: { in: ESTADOS_OCUPADOS },
        ...(opts?.teacherIds ? { teacherId: { in: opts.teacherIds } } : {}),
        ...(opts?.excludeReservaId ? { OR: [{ reservaId: null }, { reservaId: { not: opts.excludeReservaId } }] } : {}),
        ...(excludeStudentId
            ? {
                NOT: {
                  OR: [
                    { studentId: excludeStudentId },
                    ...(ownIntentIds.length ? [{ intentId: { in: ownIntentIds } }] : []),
                  ],
                },
              }
            : {}),
        },
      select: {
        teacherId: true,
        weekday: true,
        hour: true,
        // Un estudiante con clase larga (ej. 75 min) ocupa también la(s)
        // hora(s) siguiente(s) aunque el slot solo viva en la hora de inicio.
        student: { select: { id: true, fullName: true, classDurationMin: true } },
        reserva: { select: { nombre: true } },
      },
    })
    const occ = new Map<string, Map<string, CeldaOcupada>>()
    for (const o of occupied) {
      if (!occ.has(o.teacherId)) occ.set(o.teacherId, new Map())
      const durationMin = o.student?.classDurationMin ?? 50
      const span = Math.max(1, Math.ceil(durationMin / 60))
      for (let i = 0; i < span; i++) {
        occ.get(o.teacherId)!.set(`${o.weekday}:${o.hour + i}`, {
          studentId: o.student?.id ?? null,
          // Sin alumno es una reserva de cupo del admin o un pago en curso:
          // las dos siguen ocupando.
          quien: o.student?.fullName ?? (o.reserva ? `la reserva de cupo de ${o.reserva.nombre}` : 'una reserva de pago en curso'),
          horaInicio: o.hour,
          durationMin,
          esInicio: i === 0,
        })
      }
    }
    return occ
  }

  /**
   * F(t) = disponibilidad declarada − franjas ocupadas (pending|active|held).
   * Devuelve mapa teacherId → Set("weekday:hour").
   */
  async freeSlotsByTeacher(excludeStudentId?: string): Promise<Map<string, Set<string>>> {
    const occ = await this.celdasOcupadasPorProfe({ excludeStudentId })
    const teachers = await this.prisma.user.findMany({
      where: IS_ACTIVE_TEACHER,
      include: { availability: true },
    })
    const free = new Map<string, Set<string>>()
    for (const t of teachers) {
      const set = new Set<string>()
      for (const a of t.availability) {
        const s = parseInt(a.startsAt.split(':')[0] ?? '0', 10)
        const e = parseInt(a.endsAt.split(':')[0] ?? '0', 10)
        for (let h = s; h < e; h++) {
          const k = `${a.weekday}:${h}`
          if (!occ.get(t.id)?.has(k)) set.add(k)
        }
      }
      free.set(t.id, set)
    }
    return free
  }

  /**
   * Profes que cubren TODA la selección, ordenados por menor carga.
   *
   * `preferirTeacherId` va PRIMERO si cubre la selección. Sin eso, un alumno que
   * solo cambia de plan (de 3 días a 5) o que mueve una hora acababa con otro
   * profesor, porque el reparto por menor carga no tiene ningún término que
   * favorezca al suyo. La renovación pura ya no pasa por aquí, pero esos otros
   * caminos sí — y perder al profe con quien llevas meses no es aceptable en
   * ninguno de ellos.
   */
  async candidateTeachers(
    slots: SlotRef[],
    excludeStudentId?: string,
    preferirTeacherId?: string | null,
    durationMin = 50,
  ): Promise<string[]> {
    // 50 por defecto ⇒ tramo de 1 ⇒ exactamente el comportamiento de antes para
    // los alumnos normales, que son la inmensa mayoría.
    const span = Math.max(1, Math.ceil(durationMin / 60))
    const free = await this.freeSlotsByTeacher(excludeStudentId)
    const loads = await this.prisma.scheduleSlot.groupBy({
      by: ['teacherId'],
      where: { status: { in: ['active', 'held', 'reserved'] } },
      _count: { _all: true },
    })
    const load = new Map(loads.map((l) => [l.teacherId, l._count._all]))
    const out: string[] = []
    for (const [tid, set] of free) {
      if (slots.every((s) => cabeElTramo(set, s, span))) out.push(tid)
    }
    out.sort((a, b) => (load.get(a) ?? 0) - (load.get(b) ?? 0) || a.localeCompare(b))
    if (preferirTeacherId && out.includes(preferirTeacherId)) {
      return [preferirTeacherId, ...out.filter((t) => t !== preferirTeacherId)]
    }
    return out
  }

  /**
   * Hints del picker: por franja, ¿algún profe compatible con la selección
   * actual la tiene libre? Solo booleanos — jamás datos de profesores (AC-6).
   */
  /**
   * Cuántas franjas del plan puede llegar a cubrir un profe, respetando el
   * máximo por día. Cuenta las ya elegidas y suma, por cada día de la ventana,
   * lo que le queda libre sin pasarse de `maxPerDay`.
   */
  private capacidadDelProfe(libres: Set<string>, cfg: ScheduleConfig, sel: SlotRef[]): number {
    const elegidasPorDia = new Map<number, number>()
    for (const s of sel) elegidasPorDia.set(s.weekday, (elegidasPorDia.get(s.weekday) ?? 0) + 1)
    const yaElegida = new Set(sel.map(key))

    let total = sel.length
    for (const d of cfg.days) {
      const cupo = cfg.maxPerDay - (elegidasPorDia.get(d) ?? 0)
      if (cupo <= 0) continue
      let libresEseDia = 0
      for (let h = cfg.startHour; h <= cfg.endHour; h++) {
        const k = `${d}:${h}`
        if (libres.has(k) && !yaElegida.has(k)) libresEseDia++
      }
      total += Math.min(cupo, libresEseDia)
    }
    return total
  }

  /**
   * Marca qué franjas tienen profesor disponible para arrancar de inmediato.
   *
   * `daysPerWeek` importa: un profe con solo 2 días libres NO sirve para un
   * plan de 3, así que sus franjas no deben salir como disponibles. Antes se
   * marcaban igual y el estudiante elegía dos, se quedaba sin tercera opción
   * viable y terminaba en asignación manual sin entender por qué.
   */
  async hints(
    selection: SlotRef[],
    excludeStudentId?: string,
    daysPerWeek?: number,
    durationMin = 50,
  ): Promise<{ assignable: boolean; hints: Array<SlotRef & { auto: boolean }> }> {
    const span = Math.max(1, Math.ceil(durationMin / 60))
    const cfg = await this.getConfig()
    const free = await this.freeSlotsByTeacher(excludeStudentId)
    const sel = (selection ?? []).filter((s) => Number.isInteger(s?.weekday) && Number.isInteger(s?.hour))
    // Sin plan conocido, basta con cubrir lo ya elegido (comportamiento previo).
    const necesita = Number.isFinite(daysPerWeek) && (daysPerWeek as number) > 0 ? (daysPerWeek as number) : 0

    const compatible = Array.from(free.entries()).filter(
      ([, set]) =>
        sel.every((s) => cabeElTramo(set, s, span)) &&
        (necesita === 0 || this.capacidadDelProfe(set, cfg, sel) >= necesita),
    )
    const union = new Set<string>()
    for (const [, set] of compatible) for (const k of set) union.add(k)
    const hints: Array<SlotRef & { auto: boolean }> = []
    for (const d of cfg.days) {
      for (let h = cfg.startHour; h <= cfg.endHour; h++) {
        hints.push({ weekday: d, hour: h, auto: cabeElTramo(union, { weekday: d, hour: h }, span) })
      }
    }
    return { assignable: compatible.length > 0, hints }
  }

  /**
   * ¿Hay un profe para el horario que pidió? Y si no, los horarios parecidos que
   * sí lo tienen.
   *
   * El checkout deja elegir el horario ideal sin pistas y pregunta esto UNA vez
   * al confirmar. `assignable` usa la misma regla que `candidateTeachers` —un
   * mismo profe con todas las franjas libres—, que es la que decide la
   * asignación real al pagar: si aquí dice que sí, al pagar también.
   *
   * Las sugerencias se buscan por profe: cada franja pedida se conserva si ese
   * profe la tiene libre o se cambia por sus horas libres más cercanas. Así cada
   * sugerencia la puede dar UN profe entero, no una mezcla de huecos de varios.
   * Solo devuelve franjas, nunca quién las daría (AC-6).
   */
  async sugerirHorarios(
    seleccion: SlotRef[],
    daysPerWeek: number,
    durationMin = 50,
    excludeStudentId?: string,
  ): Promise<{ assignable: boolean; sugerencias: SlotRef[][] }> {
    const cfg = await this.getConfig()
    const span = Math.max(1, Math.ceil(durationMin / 60))
    const pedidas = (seleccion ?? [])
      .filter((s) => Number.isInteger(s?.weekday) && Number.isInteger(s?.hour))
      .map((s) => ({ weekday: s.weekday, hour: s.hour }))
    // Una selección que el pago rechazaría no se evalúa: el paso 1 ya no deja
    // continuar con ella, y sugerir a partir de algo inválido no tiene sentido.
    if (motivoSeleccionInvalida(pedidas, cfg, daysPerWeek, durationMin)) {
      return { assignable: false, sugerencias: [] }
    }

    const libresPorProfe = await this.freeSlotsByTeacher(excludeStudentId)
    const profes = Array.from(libresPorProfe.values())
    if (profes.some((libres) => pedidas.every((s) => cabeElTramo(libres, s, span)))) {
      return { assignable: true, sugerencias: [] }
    }

    type Estado = { franjas: SlotRef[]; costo: number; cambios: number }
    const mejores = new Map<string, Estado>()
    const huella = (franjas: SlotRef[]) => franjas.map(key).sort().join('|')
    const orden = (a: Estado, b: Estado) => a.costo - b.costo || a.cambios - b.cambios

    for (const libres of profes) {
      // Las celdas de este profe donde cabe una clase entera.
      const celdas: SlotRef[] = []
      for (const d of cfg.days) {
        for (let h = cfg.startHour; h <= cfg.endHour; h++) {
          const c = { weekday: d, hour: h }
          if (cabeElTramo(libres, c, span)) celdas.push(c)
        }
      }
      if (celdas.length < pedidas.length) continue

      // Búsqueda en haz: franja por franja, quedarse con los mejores parciales.
      let haz: Estado[] = [{ franjas: [], costo: 0, cambios: 0 }]
      for (const pedida of pedidas) {
        // Lo que este profe SÍ puede dar se conserva: solo se buscan reemplazos
        // para lo que no. Sin esto salían opciones que movían también el
        // viernes de 18 a 17 cuando el problema era solo el miércoles: correctas,
        // pero ruido que tapaba las útiles.
        const opciones = cabeElTramo(libres, pedida, span)
          ? [pedida]
          : [...celdas]
              .sort((a, b) => distanciaEntreFranjas(pedida, a) - distanciaEntreFranjas(pedida, b) || a.hour - b.hour)
              .slice(0, OPCIONES_POR_FRANJA)
        const siguiente: Estado[] = []
        for (const estado of haz) {
          for (const c of opciones) {
            const franjas = [...estado.franjas, c]
            // Las mismas reglas que el pago, sobre el parcial: así nunca se
            // arma algo que después habría que descartar.
            if (motivoSeleccionInvalida(franjas, cfg, franjas.length, durationMin)) continue
            const igual = c.weekday === pedida.weekday && c.hour === pedida.hour
            siguiente.push({
              franjas,
              costo: estado.costo + distanciaEntreFranjas(pedida, c),
              cambios: estado.cambios + (igual ? 0 : 1),
            })
          }
        }
        haz = siguiente.sort(orden).slice(0, ANCHO_DEL_HAZ)
        if (haz.length === 0) break
      }

      const deEsteProfe = haz
        .filter((e) => e.franjas.length === pedidas.length && e.cambios > 0)
        .sort(orden)
        .slice(0, MAX_POR_PROFE)
      for (const estado of deEsteProfe) {
        const k = huella(estado.franjas)
        const previo = mejores.get(k)
        // El mismo horario con otro profe es la misma opción para el visitante.
        if (!previo || orden(estado, previo) < 0) mejores.set(k, estado)
      }
    }

    const temprano = (f: SlotRef[]) => f.reduce((s, x) => s + x.weekday * 24 + x.hour, 0)
    const sugerencias = Array.from(mejores.values())
      .sort((a, b) => orden(a, b) || temprano(a.franjas) - temprano(b.franjas))
      .slice(0, MAX_SUGERENCIAS)
      .map((e) => [...e.franjas].sort((a, b) => a.weekday - b.weekday || a.hour - b.hour))
    return { assignable: false, sugerencias }
  }

  // ── Reserva de pago (pending, 20 min) ───────────────────────────────
  /**
   * Reserva las franjas con el mejor candidato. Devuelve modo y (interno)
   * el profe reservado. Conflicto → siguiente candidato → manual.
   */
  async reserveForIntent(intentId: string, slots: SlotRef[], studentId?: string): Promise<{ mode: 'auto' | 'manual'; teacherId?: string }> {
    // Si ya tiene profe, se le prueba a él primero. Un alumno que solo sube de
    // plan o mueve una hora no tiene por qué cambiar de profesor, y el reparto
    // por menor carga se lo cambiaba sin que nadie lo pidiera.
    const comprador = studentId
      ? await this.prisma.user.findUnique({
          where: { id: studentId },
          select: { assignedTeacherId: true, classDurationMin: true },
        })
      : null
    const suyo = comprador?.assignedTeacherId ?? null
    const durationMin = comprador?.classDurationMin ?? 50
    const span = Math.max(1, Math.ceil(durationMin / 60))
    const candidates = await this.candidateTeachers(slots, studentId, suyo, durationMin)
    const holdExpiresAt = new Date(Date.now() + PENDING_HOLD_MINUTES * 60 * 1000)
    const own = studentId
      ? await this.prisma.scheduleSlot.findMany({
          where: { studentId, status: { in: ['active', 'held'] } },
          select: { teacherId: true, weekday: true, hour: true },
        })
      : []
    for (const teacherId of candidates) {
      // Franjas que el propio estudiante ya ocupa con ESTE profe no necesitan pending.
      const ownKeys = new Set(own.filter((o) => o.teacherId === teacherId).map((o) => `${o.weekday}:${o.hour}`))
      const toReserve = slots.filter((s) => !ownKeys.has(`${s.weekday}:${s.hour}`))
      // El único de la base solo cubre la hora de INICIO, así que una reserva
      // que invade la hora siguiente de otro alumno entraría sin dar error. Se
      // revalida justo antes de insertar: la ventana de carrera baja de todo el
      // cálculo de candidatos a una sola consulta, y lo que se escape cae del
      // lado seguro (el segundo comprador va a asignación manual).
      if (span > 1) {
        const ocup =
          (await this.celdasOcupadasPorProfe({ teacherIds: [teacherId], excludeStudentId: studentId }))
            .get(teacherId) ?? new Map()
        const choca = slots.some((sl) => {
          for (let i = 0; i < span; i++) if (ocup.has(`${sl.weekday}:${sl.hour + i}`)) return true
          return false
        })
        if (choca) continue
      }
      try {
        if (toReserve.length > 0) {
          await this.prisma.$transaction(
            toReserve.map((s) =>
              this.prisma.scheduleSlot.create({
                data: { teacherId, intentId, weekday: s.weekday, hour: s.hour, status: 'pending', holdExpiresAt },
              }),
            ),
          )
        }
        return { mode: 'auto', teacherId }
      } catch (e) {
        // Carrera: franja tomada entre el cálculo y la reserva → probar siguiente.
        await this.prisma.scheduleSlot.deleteMany({ where: { intentId, status: 'pending' } }).catch(() => null)
      }
    }
    return { mode: 'manual' }
  }

  /** Suelta las reservas pending de intents anteriores del mismo comprador. */
  async releasePreviousPendings(customerEmail: string, userId?: string) {
    const prev = await this.prisma.paymentIntent.findMany({
      where: {
        status: 'PENDING',
        OR: [
          { customerEmail: { equals: customerEmail, mode: 'insensitive' } },
          ...(userId ? [{ userId }] : []),
        ],
      },
      select: { id: true },
    })
    if (prev.length === 0) return
    await this.prisma.scheduleSlot.deleteMany({
      where: { status: 'pending', intentId: { in: prev.map((p) => p.id) } },
    })
  }

  async releasePendingForIntent(intentId: string) {
    await this.prisma.scheduleSlot.deleteMany({ where: { intentId, status: 'pending' } })
  }

  async cleanupExpiredPending() {
    const r = await this.prisma.scheduleSlot.deleteMany({
      where: { status: 'pending', holdExpiresAt: { lt: new Date() } },
    })
    if (r.count > 0) this.log.log(`Released ${r.count} expired pending slot(s)`)
  }

  // ── Reservas de cupo (admin) ─────────────────────────────────────────
  /**
   * Vence las reservas de cupo cuyo "guardar hasta" ya pasó y suelta sus franjas.
   *
   * Corre en el tick de 5 min Y antes de calcular la ocupación (como
   * `cleanupExpiredPending`): el cupo no puede seguir bloqueado por una reserva
   * que ya venció solo porque el job aún no pasó. Una reserva con un pago
   * empezado hace poco se deja terminar: soltarle las franjas al pagador a mitad
   * del cobro era darle su hora a otro.
   */
  async expirarReservasVencidas(): Promise<number> {
    const ahora = new Date()
    const reciente = new Date(ahora.getTime() - GRACIA_PAGO_RESERVA_MIN * 60 * 1000)
    const vencidas = await this.prisma.reservaCupo.findMany({
      where: {
        status: 'activa',
        holdUntil: { lt: ahora },
        intents: { none: { status: 'PENDING', updatedAt: { gt: reciente } } },
      },
      select: { id: true },
    })
    if (vencidas.length === 0) return 0
    const ids = vencidas.map((v) => v.id)
    await this.prisma.$transaction([
      this.prisma.scheduleSlot.deleteMany({ where: { reservaId: { in: ids }, status: 'reserved' } }),
      this.prisma.reservaCupo.updateMany({ where: { id: { in: ids }, status: 'activa' }, data: { status: 'vencida' } }),
    ])
    this.log.log(`Vencidas ${ids.length} reserva(s) de cupo; franjas liberadas`)
    return ids.length
  }

  // ── Holds de vencimiento (10 días hábiles) ───────────────────────────
  /** active → held para estudiantes con suscripción no activa. */
  async holdSlotsForExpired() {
    const active = await this.prisma.scheduleSlot.findMany({
      where: { status: 'active', studentId: { not: null } },
      select: { studentId: true },
      distinct: ['studentId'],
    })
    for (const { studentId } of active) {
      if (!studentId) continue
      const sub = await this.prisma.subscription.findUnique({ where: { userId: studentId } })
      if (sub?.status === 'active') continue
      // Un plan congelado que conservó la franja la conserva de verdad: sin esto
      // el tick diario la pasaba a retenida y, al vencer la retencion, la
      // borraba junto con sus clases. El congelamiento que SI libera la franja
      // ya la borro al congelar, asi que aqui no queda nada suyo.
      if (sub?.status === 'paused') continue
      const base = sub?.currentPeriodEnd ?? new Date()
      const holdExpiresAt = addBusinessDays(base, HOLD_BUSINESS_DAYS)
      await this.prisma.scheduleSlot.updateMany({
        where: { studentId, status: 'active' },
        data: { status: 'held', holdExpiresAt },
      })
      this.log.log(`Held slots for expired student ${studentId} until ${holdExpiresAt.toISOString()}`)
    }
  }

  /**
   * Devuelve a `active` las franjas retenidas de quien tiene el plan al día.
   *
   * Es el reverso de `holdSlotsForExpired`, y existe porque la retención se
   * pone por un lado y no la quitaba nadie por el otro: sólo un pago por Wompi
   * lo hacía. Ampliar un plan a mano dejaba las franjas retenidas para siempre.
   */
  async reactivarFranjasDePlanesAlDia(): Promise<number> {
    const retenidas = await this.prisma.scheduleSlot.findMany({
      where: { status: 'held', studentId: { not: null } },
      select: { studentId: true },
      distinct: ['studentId'],
    })
    if (retenidas.length === 0) return 0
    const alDia = await this.prisma.subscription.findMany({
      where: { userId: { in: retenidas.map((r) => r.studentId!) }, status: 'active' },
      select: { userId: true },
    })
    if (alDia.length === 0) return 0
    const r = await this.prisma.scheduleSlot.updateMany({
      where: { studentId: { in: alDia.map((s) => s.userId) }, status: 'held' },
      data: { status: 'active', holdExpiresAt: null },
    })
    if (r.count > 0) {
      this.log.warn(`Reactivadas ${r.count} franja(s) retenida(s) de ${alDia.length} estudiante(s) con el plan al día`)
    }
    return r.count
  }

  /**
   * Libera holds vencidos y cancela las clases futuras de esos estudiantes.
   *
   * El filtro por suscripción NO es una optimización: sin él esto le borraba la
   * franja y le cancelaba las clases a estudiantes que SÍ tenían el plan al día.
   * Pasa siempre que un plan se amplía a mano después de haber vencido: el tick
   * ya había pasado las franjas a `held` con un vencimiento, y `holdExpiresAt`
   * se sigue cumpliendo aunque la suscripción vuelva a estar activa.
   *
   * Y como ese estado no debería existir, no basta con saltárselo: se repara.
   * Dejarlo pasar en silencio es lo que hizo que nadie lo viera hasta que las
   * clases desaparecieron.
   */
  async releaseExpiredHolds(): Promise<string[]> {
    const expired = await this.prisma.scheduleSlot.findMany({
      where: { status: 'held', holdExpiresAt: { lt: new Date() } },
      select: { id: true, studentId: true },
    })
    if (expired.length === 0) return []

    const candidatos = Array.from(new Set(expired.map((e) => e.studentId).filter(Boolean))) as string[]
    const alDia = await this.prisma.subscription.findMany({
      where: { userId: { in: candidatos }, status: 'active' },
      select: { userId: true },
    })
    const protegidos = new Set(alDia.map((s) => s.userId))

    if (protegidos.size > 0) {
      const rescatadas = await this.prisma.scheduleSlot.updateMany({
        where: { id: { in: expired.filter((e) => e.studentId && protegidos.has(e.studentId)).map((e) => e.id) } },
        data: { status: 'active', holdExpiresAt: null },
      })
      this.log.warn(
        `Rescatadas ${rescatadas.count} franja(s) de ${protegidos.size} estudiante(s) con plan ACTIVO que estaban a punto de liberarse. ` +
          `Suele venir de ampliar el plan a mano sin reactivar las franjas.`,
      )
    }

    const aLiberar = expired.filter((e) => e.studentId && !protegidos.has(e.studentId))
    if (aLiberar.length === 0) return []
    const ids = aLiberar.map((e) => e.id)
    const studentIds = Array.from(new Set(aLiberar.map((e) => e.studentId))) as string[]
    await this.prisma.scheduleSlot.deleteMany({ where: { id: { in: ids } } })
    // `cancelReason` marca de quién fue la decisión: sin él no hay forma de
    // distinguir después una cancelación del sistema de una del profe, y por
    // tanto tampoco de saber cuáles se pueden regenerar sin pisar a nadie.
    await this.prisma.class.updateMany({
      where: { studentId: { in: studentIds }, status: 'scheduled', startsAt: { gt: new Date() } },
      data: { status: 'cancelled', cancelledAt: new Date(), cancelReason: MOTIVO_HOLD_VENCIDO },
    })
    this.log.log(`Released holds of ${studentIds.length} student(s); future classes cancelled`)
    return studentIds
  }

  // ── Utilidades ──────────────────────────────────────────────────────
  async slotsOfStudent(studentId: string) {
    return this.prisma.scheduleSlot.findMany({
      where: { studentId, status: { in: ['active', 'held'] } },
      orderBy: [{ weekday: 'asc' }, { hour: 'asc' }],
    })
  }

  /**
   * Backfill perezoso (decisión Q6): estudiantes con profe + preferencias pero
   * sin ScheduleSlots → se crean como active. Idempotente; corre en tick diario.
   */
  async backfillFromPreferences() {
    const students = await this.prisma.user.findMany({
      where: {
        role: 'student',
        deletedAt: null,
        disabledAt: null,
        assignedTeacherId: { not: null },
        studentSlots: { none: {} },
        // SOLO quien sigue siendo alumno. Un plan cancelado, vencido, pausado o
        // sin estrenar se quedó sin franja a propósito —al cancelar se libera la
        // hora para que otro la tome—, y este trabajo se la devolvía esa misma
        // noche como "retenida": al día siguiente la hora volvía a aparecer
        // ocupada por alguien que ya no está, y no se podía montar al nuevo
        // estudiante. `past_due` sí entra: ese todavía es alumno, solo debe.
        subscription: { status: { in: ['active', 'past_due'] } },
      },
      select: { id: true, assignedTeacherId: true, classDurationMin: true, schedulePreferences: true, subscription: { select: { status: true, currentPeriodEnd: true } } },
    })
    // El `.catch` de abajo solo atrapa el choque de la hora de INICIO, que es
    // lo único que protege la base. Invadir la hora de un tercero con una clase
    // larga entraba en silencio y creaba una doble reserva en un trabajo diario
    // que nadie mira. Se consulta la ocupación una vez para todos.
    const ocupacion = await this.celdasOcupadasPorProfe()
    for (const u of students) {
      const blocks = (u.schedulePreferences as any as SlotRef[] | null) ?? []
      if (!Array.isArray(blocks) || blocks.length === 0) continue
      const isActive = u.subscription?.status === 'active'
      const status = isActive ? 'active' : 'held'
      const holdExpiresAt = isActive ? null : addBusinessDays(u.subscription?.currentPeriodEnd ?? new Date(), HOLD_BUSINESS_DAYS)
      const span = Math.max(1, Math.ceil((u.classDurationMin ?? 50) / 60))
      const suyas = ocupacion.get(u.assignedTeacherId!) ?? new Map()
      for (const b of blocks) {
        if (!Number.isInteger(b?.weekday) || !Number.isInteger(b?.hour)) continue
        const choque = Array.from({ length: span }, (_, i) => suyas.get(`${b.weekday}:${b.hour + i}`)).find(
          (o) => !!o && o.studentId !== u.id,
        )
        if (choque) {
          this.log.warn(
            `Backfill omitido: ${DIAS_SEMANA[b.weekday]} ${b.hour}:00 del profe ${u.assignedTeacherId} la ocupa ${choque.quien} (estudiante ${u.id})`,
          )
          continue
        }
        await this.prisma.scheduleSlot
          .create({ data: { teacherId: u.assignedTeacherId!, studentId: u.id, weekday: b.weekday, hour: b.hour, status, holdExpiresAt } })
          .catch(() => null) // conflicto: franja ya ocupada — se resuelve manualmente
      }
      this.log.log(`Backfilled slots for student ${u.id}`)
    }
  }
}

import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common'
import { AppRole, Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { normalizarEmail } from '../../common/email'
import { IS_TEACHER, hasRole } from '../../common/roles'
import { InjectQueue } from '@nestjs/bullmq'
import { Queue } from 'bullmq'
import { env } from '../../config/env'
import { JwtService } from '@nestjs/jwt'
import { randomBytes, randomUUID, createHash } from 'crypto'
import { StorageService } from '../storage/storage.service'
import { NotificationsService } from '../notifications/notifications.service'
import { SchedulingService } from '../scheduling/scheduling.service'
import { ADMIN_RESET_TTL_MS, INVITE_TTL_MS, resetTtlMs, ttlLabel } from '../../common/password-reset-ttl'
import { SlotsService, SlotRef, MOTIVO_HOLD_VENCIDO, DIAS_SEMANA } from '../scheduling/slots.service'
import { esZonaValida } from '../../common/zona-horaria'
import { AuthService, IMPERSONATION_TTL } from '../auth/auth.service'
import { validateQuestion } from '../learning/checkpoint-questions'
import { hashDeContenido, slidesDeHtml } from '../learning/content-sync.service'
import { fechaDeCongelamiento, inicioDelCongelamiento } from '../../common/congelamiento'

/**
 * Motivo de las clases que cayeron dentro de un congelamiento: eran el cupo
 * guardado, no clases dadas. No cuentan para nómina ni como tomadas.
 */
export const MOTIVO_PLAN_CONGELADO = 'plan_congelado'

@Injectable()
export class AdminService {
  private readonly log = new Logger(AdminService.name)
  private readonly demoUserAliases: Record<string, string> = {
    usr_demo_student: 'estudiante@freakn.dev',
    usr_demo_teacher: 'profe@freakn.dev',
    usr_demo_admin: 'admin@freakn.dev',
  }

  constructor(
    private prisma: PrismaService,
    @InjectQueue('automations') private automationsQueue: Queue,
    private jwt: JwtService,
    private storage: StorageService,
    private notificationsSvc: NotificationsService,
    private schedulingSvc: SchedulingService,
    private slotsSvc: SlotsService,
    private auth: AuthService,
  ) {}

  private async resolveExistingUserId(idOrAlias: string): Promise<string> {
    const byId = await this.prisma.user.findUnique({ where: { id: idOrAlias }, select: { id: true } })
    if (byId) return byId.id

    const email = this.demoUserAliases[idOrAlias] ?? (idOrAlias.includes('@') ? idOrAlias : null)
    if (email) {
      const byEmail = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() }, select: { id: true } })
      if (byEmail) return byEmail.id
    }

    throw new NotFoundException('User not found')
  }

  async analytics() {
    const [activeSubs, plans, surveys, totalClasses, validatedClasses] = await Promise.all([
      // Un plan congelado sigue siendo un estudiante nuestro: no se fue, vuelve
      // a su horario cuando termine la pausa. Por eso cuenta para el total. Lo
      // que no hace es facturar este mes, así que el MRR se calcula aparte.
      this.prisma.subscription.findMany({
        where: { status: { in: ['active', 'paused'] } },
        include: { plan: true },
      }),
      this.prisma.plan.findMany(),
      this.prisma.satisfactionSurvey.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 }),
      this.prisma.class.count(),
      this.prisma.class.count({ where: { status: 'validated' } }),
    ])
    const facturando = activeSubs.filter((s) => s.status === 'active')
    const mrr = facturando.reduce((s, sub) => s + sub.plan.priceCop, 0)
    const promoters = surveys.filter((s) => s.score >= 9).length
    const detractors = surveys.filter((s) => s.score <= 6).length
    const nps = surveys.length ? Math.round(((promoters - detractors) / surveys.length) * 100) : 0
    return {
      mrrCop: mrr,
      activeSubscriptions: activeSubs.length,
      congeladas: activeSubs.filter((s) => s.status === 'paused').length,
      nps,
      surveys: surveys.length,
      attendanceRate: totalClasses ? Math.round((validatedClasses / totalClasses) * 100) : 0,
      byPlan: plans.map((p) => ({
        planId: p.id,
        active: activeSubs.filter((s) => s.planId === p.id).length,
      })),
    }
  }

  /**
   * Listado del CRM. Los eliminados quedan FUERA salvo que se pidan: hasta
   * ahora no se filtraban, así que una cuenta borrada seguía apareciendo y
   * parecía que no se podía eliminar a nadie.
   */
  users(q?: string, incluirEliminados = false) {
    return this.prisma.user.findMany({
      where: {
        ...(incluirEliminados ? {} : { deletedAt: null }),
        ...(q ? { OR: [{ email: { contains: q, mode: 'insensitive' } }, { fullName: { contains: q, mode: 'insensitive' } }] } : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: { subscription: { include: { plan: true } } },
      take: 500,
    })
  }

  // ─── D7 · Métricas admin reales ────────────────────────────────────
  /**
   * Devuelve KPIs agregados y series temporales para el dashboard admin.
   * `range` en días (30/90/365). Todas las series comparten el mismo eje.
   */
  async metrics(rangeDays = 30) {
    const days = Math.min(Math.max(rangeDays, 7), 365)
    const to = new Date()
    const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000)
    const periodStartMs = from.getTime()

    const [activeSubs, allClasses, payments, surveys, teachers, totalStudents] = await Promise.all([
      // Activos + congelados: cuentan como estudiantes, no como facturación.
      this.prisma.subscription.findMany({
        where: { status: { in: ['active', 'paused'] } },
        include: { plan: true },
      }),
      this.prisma.class.findMany({
        where: { startsAt: { gte: from } },
        select: { id: true, teacherId: true, studentId: true, status: true, startsAt: true, endsAt: true },
      }),
      this.prisma.paymentIntent.findMany({
        where: { status: 'APPROVED', approvedAt: { gte: from } },
        select: { amountInCents: true, currency: true, approvedAt: true },
      }),
      this.prisma.satisfactionSurvey.findMany({
        where: { createdAt: { gte: from } },
        select: { score: true, teacherScore: true },
      }),
      this.prisma.user.findMany({
        where: { ...IS_TEACHER, deletedAt: null },
        select: { id: true, fullName: true },
      }),
      this.prisma.user.count({ where: { role: 'student', deletedAt: null } }),
    ])

    // MRR/ARR
    const mrrCop = activeSubs
      .filter((s) => s.status === 'active')
      .reduce((s, sub) => s + sub.plan.priceCop, 0)
    const arrCop = mrrCop * 12

    // Churn: subs canceladas en el rango / activas al inicio del rango
    const [cancelledInRange, activeAtStart] = await Promise.all([
      this.prisma.subscription.count({
        where: { status: 'canceled', updatedAt: { gte: from, lte: to } },
      }),
      this.prisma.subscription.count({
        where: {
          OR: [
            { status: 'active', createdAt: { lte: from } },
            { status: 'canceled', updatedAt: { gt: from } },
          ],
        },
      }),
    ])
    const churnRate = activeAtStart ? Math.round((cancelledInRange / activeAtStart) * 1000) / 10 : 0

    // Asistencia
    const validated = allClasses.filter((c) => c.status === 'validated').length
    const scheduledOrDone = allClasses.filter((c) =>
      ['scheduled', 'validated', 'rescheduled', 'no_show'].includes(c.status),
    ).length
    const attendanceRate = scheduledOrDone ? Math.round((validated / scheduledOrDone) * 100) : 0

    // NPS
    const promoters = surveys.filter((s) => s.score >= 9).length
    const detractors = surveys.filter((s) => s.score <= 6).length
    const nps = surveys.length ? Math.round(((promoters - detractors) / surveys.length) * 100) : 0

    // Serie de ingresos por día
    const bucketByDay = new Map<string, number>()
    for (let i = 0; i <= days; i++) {
      const d = new Date(periodStartMs + i * 86400000)
      bucketByDay.set(d.toISOString().slice(0, 10), 0)
    }
    for (const p of payments) {
      if (!p.approvedAt) continue
      const k = p.approvedAt.toISOString().slice(0, 10)
      bucketByDay.set(k, (bucketByDay.get(k) ?? 0) + p.amountInCents)
    }
    const revenueSeries = Array.from(bucketByDay.entries()).map(([date, cents]) => ({ date, cents }))
    const revenueCop = payments.reduce((s, p) => s + p.amountInCents, 0) / 100

    // Serie de clases validadas por día
    const classesByDay = new Map<string, number>()
    for (const [k] of bucketByDay) classesByDay.set(k, 0)
    for (const c of allClasses) {
      if (c.status !== 'validated') continue
      const k = c.startsAt.toISOString().slice(0, 10)
      if (classesByDay.has(k)) classesByDay.set(k, (classesByDay.get(k) ?? 0) + 1)
    }
    const classesSeries = Array.from(classesByDay.entries()).map(([date, count]) => ({ date, count }))

    // Top profesores por clases validadas + horas
    const teacherStats = new Map<string, { validated: number; minutes: number }>()
    for (const c of allClasses) {
      if (!c.teacherId || c.status !== 'validated') continue
      const cur = teacherStats.get(c.teacherId) ?? { validated: 0, minutes: 0 }
      cur.validated += 1
      cur.minutes += Math.round((c.endsAt.getTime() - c.startsAt.getTime()) / 60000)
      teacherStats.set(c.teacherId, cur)
    }
    const topTeachers = teachers
      .map((t) => ({
        id: t.id,
        fullName: t.fullName,
        validatedClasses: teacherStats.get(t.id)?.validated ?? 0,
        hours: Math.round(((teacherStats.get(t.id)?.minutes ?? 0) / 60) * 10) / 10,
      }))
      .sort((a, b) => b.validatedClasses - a.validatedClasses)
      .slice(0, 10)

    // Retención cohortes (últimos 6 meses):
    // cohorte = mes en que el estudiante activó suscripción
    // retenido = tuvo al menos 1 clase validada en el mes N
    const cohorts = await this.retentionCohorts(6)

    // Pagos fallidos en el rango (finanzas).
    const failedPayments = await this.prisma.paymentIntent.count({
      where: { status: { in: ['DECLINED', 'VOIDED', 'ERROR'] }, createdAt: { gte: from } },
    })

    // Módulos donde los estudiantes se estancan: agrupa a cada estudiante por
    // el módulo de su última lección completada (dónde está "parado" hoy).
    const completedProgress = await this.prisma.lessonProgress.findMany({
      where: { completedAt: { not: null } },
      select: { userId: true, updatedAt: true, lesson: { select: { moduleId: true, module: { select: { title: true } } } } },
      orderBy: { updatedAt: 'desc' },
    })
    const latestByUser = new Map<string, { moduleId: string; title: string }>()
    for (const pr of completedProgress) {
      if (latestByUser.has(pr.userId)) continue
      latestByUser.set(pr.userId, { moduleId: pr.lesson.moduleId, title: pr.lesson.module?.title ?? pr.lesson.moduleId })
    }
    const stuckMap = new Map<string, { title: string; students: number }>()
    for (const { moduleId, title } of latestByUser.values()) {
      const cur = stuckMap.get(moduleId) ?? { title, students: 0 }
      cur.students += 1
      stuckMap.set(moduleId, cur)
    }
    const stuckModules = Array.from(stuckMap.entries())
      .map(([moduleId, v]) => ({ moduleId, title: v.title, students: v.students }))
      .sort((a, b) => b.students - a.students)
      .slice(0, 10)

    return {
      range: { from: from.toISOString(), to: to.toISOString(), days },
      failedPayments,
      stuckModules,
      mrrCop,
      arrCop,
      activeSubscriptions: activeSubs.length,
      congeladas: activeSubs.filter((s) => s.status === 'paused').length,
      totalStudents,
      churnRate,
      attendanceRate,
      nps,
      surveys: surveys.length,
      revenueCop,
      revenueSeries,
      classesSeries,
      topTeachers,
      cohorts,
    }
  }

  private async retentionCohorts(months: number) {
    const now = new Date()
    const cohortStart = new Date(now.getFullYear(), now.getMonth() - months + 1, 1)
    const subs = await this.prisma.subscription.findMany({
      where: { createdAt: { gte: cohortStart } },
      select: { userId: true, createdAt: true },
    })
    if (subs.length === 0) return [] as any[]

    const cohortMap = new Map<string, Set<string>>() // 'YYYY-MM' -> userIds
    for (const s of subs) {
      const key = s.createdAt.toISOString().slice(0, 7)
      const set = cohortMap.get(key) ?? new Set<string>()
      set.add(s.userId)
      cohortMap.set(key, set)
    }

    const allUserIds = Array.from(new Set(subs.map((s) => s.userId)))
    const validated = await this.prisma.class.findMany({
      where: { studentId: { in: allUserIds }, status: 'validated', startsAt: { gte: cohortStart } },
      select: { studentId: true, startsAt: true },
    })

    return Array.from(cohortMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([cohort, users]) => {
        const cohortDate = new Date(cohort + '-01')
        const buckets: number[] = []
        for (let m = 0; m < months; m++) {
          const start = new Date(cohortDate.getFullYear(), cohortDate.getMonth() + m, 1)
          const end = new Date(cohortDate.getFullYear(), cohortDate.getMonth() + m + 1, 1)
          if (start > now) break
          const retained = new Set<string>()
          for (const v of validated) {
            if (!users.has(v.studentId)) continue
            if (v.startsAt >= start && v.startsAt < end) retained.add(v.studentId)
          }
          buckets.push(Math.round((retained.size / users.size) * 100))
        }
        return { cohort, size: users.size, retention: buckets }
      })
  }

  // ─── Payroll (config + cálculo POR CLASE) ─────────────────────────────
  // La tarifa es por CLASE completa: una clase de 50 min paga la tarifa
  // entera, sin prorratear por minutos. (Se mantiene la clave histórica
  // `payroll.hourlyRateCop` en app_settings para no migrar datos.)

  private async getClassRateCop(): Promise<number> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: 'payroll.hourlyRateCop' } as any }).catch(() => null as any)
    const stored = row?.value as any
    const fromDb = typeof stored === 'number' ? stored : Number(stored?.value ?? NaN)
    return Number.isFinite(fromDb) && fromDb > 0 ? fromDb : env.TEACHER_PAYRATE_COP
  }

  async getPayrollSettings() {
    return { hourlyRateCop: await this.getClassRateCop() }
  }

  async setPayrollSettings(hourlyRateCop: number) {
    if (!Number.isFinite(hourlyRateCop) || hourlyRateCop <= 0) throw new Error('Invalid class rate')
    await this.prisma.appSetting.upsert({
      where: { key: 'payroll.hourlyRateCop' },
      update: { value: hourlyRateCop as any },
      create: { key: 'payroll.hourlyRateCop', value: hourlyRateCop as any },
    })
    return { hourlyRateCop }
  }

  async payroll(period: string) {
    const [year, month] = period.split('-').map(Number)
    const start = new Date(year, month - 1, 1)
    const end = new Date(year, month, 1)
    const classes = await this.prisma.class.findMany({
      // validated (tomadas) + no_show (ausencia del estudiante: el profe
      // estuvo presente, se paga igual). Las no_show se ubican por endsAt.
      where: {
        teacherId: { not: null },
        OR: [
          { status: 'validated', validatedAt: { gte: start, lt: end } },
          { status: 'no_show', endsAt: { gte: start, lt: end } },
        ],
      },
      select: { teacherId: true, startsAt: true, endsAt: true },
    })
    // Tarifa por BLOQUE de 50 min, proporcional a la duración real: una clase
    // de 50 paga la tarifa completa y una de 75 paga 1.5× (mismos pesos por
    // minuto). Una clase sin duración válida cuenta como un bloque estándar.
    const minutes = new Map<string, number>()
    const counts = new Map<string, number>()
    for (const c of classes) {
      const tid = c.teacherId!
      const durMin = Math.max(
        0,
        Math.round((c.endsAt.getTime() - c.startsAt.getTime()) / 60000),
      ) || 50
      minutes.set(tid, (minutes.get(tid) ?? 0) + durMin)
      counts.set(tid, (counts.get(tid) ?? 0) + 1)
    }

    // Horas cruzadas: desde que se puede poner una reposición encima de una
    // clase que no se tomó, el mismo profe puede tener dos clases pagables a la
    // misma hora — y esto suma las dos, o sea 100 minutos por 50 de reloj. No
    // se cambia el cálculo (una no_show se paga porque el profe estuvo), pero
    // se avisa para poder revisarlo antes de aprobar el pago.
    const cruces = new Map<string, number>()
    const porProfe = new Map<string, typeof classes>()
    for (const c of classes) {
      const tid = c.teacherId!
      porProfe.set(tid, [...(porProfe.get(tid) ?? []), c])
    }
    for (const [tid, lista] of porProfe) {
      const orden = [...lista].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
      let n = 0
      for (let i = 0; i < orden.length; i++) {
        for (let j = i + 1; j < orden.length; j++) {
          if (orden[j].startsAt.getTime() >= orden[i].endsAt.getTime()) break
          n++
        }
      }
      if (n > 0) cruces.set(tid, n)
    }

    const teacherIds = Array.from(minutes.keys())
    const teachers = await this.prisma.user.findMany({ where: { id: { in: teacherIds } } })
    const classRate = await this.getClassRateCop()
    return teachers.map((t) => {
      const mins = minutes.get(t.id) ?? 0
      const count = counts.get(t.id) ?? 0
      return {
        teacherId: t.id,
        fullName: t.fullName,
        classes: count,
        minutes: mins,
        hours: Number((mins / 60).toFixed(2)),
        hourlyRateCop: classRate,
        amountCop: Math.round((mins / 50) * classRate),
        /** Pares de clases pagables que se pisan en el tiempo. 0 = sin cruces. */
        clasesCruzadas: cruces.get(t.id) ?? 0,
      }
    })
  }

  async payrollCsv(period: string) {
    const rows = await this.payroll(period)
    const header = 'teacher_id,full_name,classes,hours,hourly_rate_cop,amount_cop'
    const body = rows
      .map((r) => [r.teacherId, JSON.stringify(r.fullName), r.classes, r.hours, r.hourlyRateCop, r.amountCop].join(','))
      .join('\n')
    return `${header}\n${body}\n`
  }

  // ─── Nómina · persistencia (PayrollRun) + dispersión Wompi ────────────
  /**
   * Calcula y PERSISTE la nómina del período como filas `PayrollRun`
   * (una por profesor, status inicial `pending`). Idempotente por
   * (period, teacherId): re-generar actualiza montos pero respeta las ya
   * pagadas. La dispersión NO es automática: el admin revisa y aprueba/paga
   * cada profesor (ver `payPayrollRun`).
   */
  async generatePayrollRuns(period: string) {
    const rows = await this.payroll(period)
    for (const r of rows) {
      const existing = await this.prisma.payrollRun.findUnique({
        where: { period_teacherId: { period, teacherId: r.teacherId } },
      })
      if (existing?.status === 'paid') continue
      await this.prisma.payrollRun.upsert({
        where: { period_teacherId: { period, teacherId: r.teacherId } },
        update: { classes: r.classes, rateCop: r.hourlyRateCop, amountCop: r.amountCop },
        create: {
          period,
          teacherId: r.teacherId,
          classes: r.classes,
          rateCop: r.hourlyRateCop,
          amountCop: r.amountCop,
          status: 'pending',
        },
      })
    }
    return this.listPayrollRuns(period)
  }

  async listPayrollRuns(period: string) {
    const runs = await this.prisma.payrollRun.findMany({
      where: { period },
      orderBy: { amountCop: 'desc' },
    })
    const teachers = await this.prisma.user.findMany({
      where: { id: { in: runs.map((r) => r.teacherId) } },
      select: { id: true, fullName: true, email: true },
    })
    const byId = new Map(teachers.map((t) => [t.id, t]))
    return runs.map((r) => ({ ...r, teacher: byId.get(r.teacherId) ?? null }))
  }

  /**
   * Marca una corrida de nómina como pagada. Si `WOMPI_PAYOUTS_ENABLED=true`
   * intenta la dispersión vía Wompi; si no (default), queda como pago manual
   * registrado por el admin. Decisión de producto: dispersión automática vía
   * Wompi PERO disparada tras la aprobación/revisión del admin, nunca sola.
   */
  /**
   * Ajuste manual sobre el valor final de una corrida (bono, descuento,
   * corrección). Positivo suma, negativo resta. Exige nota: el ajuste sin
   * explicación es imposible de auditar tres meses después.
   */
  async adjustPayrollRun(id: string, adjustmentCop: number, note: string) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } })
    if (!run) throw new NotFoundException('Payroll run not found')
    if (run.status === 'paid') {
      throw new BadRequestException('No se puede ajustar una nómina ya pagada')
    }
    if (!note?.trim()) throw new BadRequestException('El ajuste necesita una nota que lo explique')
    const monto = Math.round(Number(adjustmentCop) || 0)
    if (run.amountCop + monto < 0) {
      throw new BadRequestException('El ajuste dejaría el pago en negativo')
    }
    return this.prisma.payrollRun.update({
      where: { id },
      data: { adjustmentCop: monto, adjustmentNote: note.trim() },
    })
  }

  /** Datos bancarios del profesor para dispersar su nómina. */
  async setTeacherPayoutAccount(
    teacherId: string,
    cuenta: { bankCode?: string; accountType?: string; accountNumber?: string } | null,
  ) {
    const limpia =
      cuenta && cuenta.accountNumber && cuenta.bankCode
        ? {
            bankCode: String(cuenta.bankCode).trim(),
            accountType: cuenta.accountType === 'CHECKING' ? 'CHECKING' : 'SAVINGS',
            accountNumber: String(cuenta.accountNumber).trim(),
          }
        : null
    const user = await this.prisma.user.update({
      where: { id: teacherId },
      data: { payoutAccount: (limpia ?? Prisma.DbNull) as any },
      select: { id: true, payoutAccount: true },
    })
    return user
  }

  /** Total a pagar de una corrida: lo calculado más el ajuste manual. */
  private totalAPagar(run: { amountCop: number; adjustmentCop?: number | null }) {
    return run.amountCop + (run.adjustmentCop ?? 0)
  }

  /**
   * Paga TODAS las corridas pendientes del período, una por una. Cada pago es
   * independiente: si la dispersión de un profesor falla, ese queda registrado
   * con su error y el resto sigue — no se aborta el lote entero por uno.
   */
  async payAllPayrollRuns(period: string) {
    const pendientes = await this.prisma.payrollRun.findMany({
      where: { period, status: 'pending' },
    })
    const resultados = []
    for (const run of pendientes) {
      try {
        const r = await this.payPayrollRun(run.id)
        resultados.push({ id: run.id, teacherId: run.teacherId, ok: true, dispersed: (r as any).dispersed })
      } catch (e) {
        this.log.error(`[nomina] falló el pago de ${run.id}: ${(e as Error).message}`)
        resultados.push({ id: run.id, teacherId: run.teacherId, ok: false, error: (e as Error).message })
      }
    }
    return {
      periodo: period,
      intentados: pendientes.length,
      pagados: resultados.filter((r) => r.ok).length,
      fallidos: resultados.filter((r) => !r.ok).length,
      totalCop: pendientes.reduce((s, r) => s + this.totalAPagar(r), 0),
      resultados,
    }
  }

  async payPayrollRun(id: string) {
    const run = await this.prisma.payrollRun.findUnique({ where: { id } })
    if (!run) throw new NotFoundException('Payroll run not found')
    if (run.status === 'paid') return run
    const total = this.totalAPagar(run)
    const payout = await this.dispersePayrollRun({ ...run, amountCop: total })
    // El pago SIEMPRE queda registrado en la plataforma, dispersara o no:
    // la nómina es la fuente de verdad y Wompi es solo el medio. Si la
    // dispersión falla, se guarda el motivo para reintentarla o pagarla a mano.
    const updated = await this.prisma.payrollRun.update({
      where: { id },
      data: {
        status: 'paid',
        paidAt: new Date(),
        paidMethod: payout.dispersed ? 'wompi' : 'manual',
        payoutRef: payout.reference ?? null,
        payoutError: payout.error ?? null,
      },
    })
    // Comprobante al profesor con el detalle del pago y sus clases.
    const teacher = await this.prisma.user.findUnique({
      where: { id: run.teacherId },
      select: { id: true, email: true, fullName: true },
    })
    if (teacher) {
      await this.notificationsSvc.enqueue({
        userId: teacher.id,
        toEmail: teacher.email,
        template: 'payroll_paid',
        subject: `Tu pago de ${run.period} fue aprobado 🎉`,
        dedupeKey: `payroll-paid:${run.id}`,
        vars: {
          fullName: teacher.fullName?.split(' ')[0],
          period: run.period,
          classes: run.classes,
          rateCop: run.rateCop,
          amountCop: total,
          adjustmentCop: run.adjustmentCop ?? 0,
          adjustmentNote: run.adjustmentNote ?? undefined,
        },
        type: 'payment',
        title: 'Pago de nómina aprobado',
        body: `Tu pago del período ${run.period} (${run.classes} clases) fue aprobado.`,
        linkUrl: '/teacher',
      }).catch((e) => this.log.error(`payroll_paid email failed: ${(e as Error).message}`))
    }
    return { ...updated, dispersed: payout.dispersed, reference: payout.reference, error: payout.error }
  }

  /**
   * Dispersión a terceros vía Wompi. Es OPCIONAL a propósito:
   *   · `WOMPI_PAYOUTS_ENABLED=false` (default) → el pago se registra como
   *     manual y no se llama a nadie. Sirve para operar sin comisiones de
   *     dispersión, transfiriendo por fuera.
   *   · `true` → se intenta la transferencia. Si falla (red, credenciales,
   *     datos bancarios incompletos), NO se rompe la nómina: el pago queda
   *     igualmente registrado como manual con el motivo del fallo, para
   *     reintentarlo o hacerlo por fuera. Nunca se pierde el registro.
   *
   * El profesor necesita sus datos bancarios cargados; sin ellos se degrada a
   * manual con ese motivo, en vez de fallar de forma opaca.
   */
  private async dispersePayrollRun(run: {
    id: string
    teacherId: string
    amountCop: number
    period: string
  }): Promise<{ dispersed: boolean; reference?: string; error?: string }> {
    if (!env.WOMPI_PAYOUTS_ENABLED) {
      return { dispersed: false, reference: undefined }
    }
    const teacher = await this.prisma.user.findUnique({
      where: { id: run.teacherId },
      select: { fullName: true, email: true, documentNumber: true, payoutAccount: true },
    })
    const cuenta = (teacher?.payoutAccount ?? null) as {
      bankCode?: string
      accountType?: string
      accountNumber?: string
    } | null
    if (!cuenta?.accountNumber || !cuenta?.bankCode) {
      const motivo = 'el profesor no tiene datos bancarios cargados'
      this.log.warn(`[payouts] ${run.id}: ${motivo} — se registra como pago manual`)
      return { dispersed: false, error: motivo }
    }

    try {
      const referencia = `payroll-${run.period}-${run.teacherId}`.slice(0, 60)
      const apiUrl =
        env.WOMPI_ENV === 'production'
          ? 'https://production.wompi.co/v1'
          : 'https://sandbox.wompi.co/v1'
      const res = await fetch(`${apiUrl}/payouts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.WOMPI_PRIVATE_KEY}`,
        },
        body: JSON.stringify({
          amount_in_cents: run.amountCop * 100,
          currency: 'COP',
          reference: referencia,
          beneficiary: {
            full_name: teacher?.fullName,
            document_number: teacher?.documentNumber,
            email: teacher?.email,
            bank_code: cuenta.bankCode,
            account_type: cuenta.accountType ?? 'SAVINGS',
            account_number: cuenta.accountNumber,
          },
        }),
      })
      const cuerpo: any = await res.json().catch(() => ({}))
      if (!res.ok) {
        const motivo = `Wompi respondió ${res.status}: ${JSON.stringify(cuerpo).slice(0, 300)}`
        this.log.error(`[payouts] ${run.id} falló — ${motivo}`)
        return { dispersed: false, error: motivo }
      }
      const ref = cuerpo?.data?.id ?? referencia
      this.log.log(`[payouts] ${run.id} dispersado OK ref=${ref}`)
      return { dispersed: true, reference: String(ref) }
    } catch (e) {
      const motivo = `no se pudo contactar a Wompi: ${(e as Error).message}`
      this.log.error(`[payouts] ${run.id} — ${motivo}`)
      return { dispersed: false, error: motivo }
    }
  }

  /**
   * Árbol del CMS. Cada lección lleva `editadaEnPlataforma`: su HTML ya no
   * coincide con el del repositorio con el que se sincronizó, así que el
   * arranque la respeta y no la sobreescribe (ver ContentSyncService). Se
   * calcula aquí y no se guarda porque es una comparación entre dos cosas que
   * ya están en la fila.
   */
  async content() {
    const modulos = await this.prisma.module.findMany({
      orderBy: [{ level: 'asc' }, { position: 'asc' }],
      include: { lessons: { orderBy: { position: 'asc' } }, checkpoints: true },
    })
    return modulos.map((m) => ({
      ...m,
      lessons: m.lessons.map((l) => ({
        ...l,
        editadaEnPlataforma:
          !!l.contentSourceHash && hashDeContenido(l.contentHtml ?? '') !== l.contentSourceHash,
      })),
    }))
  }

  notifications(status?: 'queued' | 'sent' | 'failed') {
    return this.prisma.notification.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 200,
    })
  }

  async runAutomationsManually() {
    await this.automationsQueue.add('tick-5m', { manual: true }, { removeOnComplete: true })
    await this.automationsQueue.add('tick-daily', { manual: true }, { removeOnComplete: true })
    return { ok: true, enqueued: ['tick-5m', 'tick-daily'] }
  }

  /**
   * Encuestas NPS con filtros: promotores/detractores, mes (period YYYY-MM,
   * para conocer el NPS de un mes puntual) y ordenamiento.
   */
  async surveys(
    filter?: 'promoters' | 'detractors' | 'all',
    month?: string,
    orderBy?: 'recent' | 'oldest' | 'score_desc' | 'score_asc',
  ) {
    const where: Prisma.SatisfactionSurveyWhereInput = {
      ...(filter === 'promoters' ? { score: { gte: 9 } } : filter === 'detractors' ? { score: { lte: 6 } } : {}),
      ...(month ? { period: month } : {}),
    }
    const order: Prisma.SatisfactionSurveyOrderByWithRelationInput =
      orderBy === 'score_desc'
        ? { score: 'desc' }
        : orderBy === 'score_asc'
          ? { score: 'asc' }
          : orderBy === 'oldest'
            ? { createdAt: 'asc' }
            : { createdAt: 'desc' }
    const rows = await this.prisma.satisfactionSurvey.findMany({
      where,
      orderBy: order,
      take: 500,
      include: {
        user: {
          select: { id: true, fullName: true, email: true, role: true },
        },
      },
    })
    const promoters = rows.filter((r) => r.score >= 9).length
    const detractors = rows.filter((r) => r.score <= 6).length
    const nps = rows.length ? Math.round(((promoters - detractors) / rows.length) * 100) : null
    // Meses disponibles para el dropdown del filtro.
    const periods = await this.prisma.satisfactionSurvey.groupBy({ by: ['period'], _count: true })
    return {
      rows,
      totals: { count: rows.length, promoters, detractors, nps },
      periods: periods.map((p) => p.period).sort().reverse(),
    }
  }

  /**
   * Pide la encuesta NPS YA a un estudiante: el flag hace que `pending`
   * devuelva true de inmediato y además se le envía el correo.
   */
  async requestNps(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } })
    if (!user) throw new NotFoundException('User not found')
    await this.prisma.user.update({ where: { id: userId }, data: { npsRequestedAt: new Date() } })
    await this.notificationsSvc.enqueue({
      userId,
      toEmail: user.email,
      template: 'nps_monthly',
      subject: '¿Cómo vamos?',
      dedupeKey: `nps-request:${userId}:${new Date().toISOString().slice(0, 10)}`,
      type: 'system',
      title: 'Cuéntanos cómo vamos',
      body: 'Tu opinión nos ayuda a mejorar tus clases.',
      linkUrl: '/app',
    })
    return { ok: true }
  }

  /**
   * Invitación: link para configurar contraseña (reusa el flujo de reset, TTL 7
   * días) y el correo `account_invite`. Sin plan, un estudiante NO queda activo
   * hasta pagar o hasta que el admin se lo active. La usan `createUser` y el
   * "ya pagó por otro lado" de las reservas de cupo. Devuelve el link.
   */
  async enviarInvitacion(
    user: { id: string; email: string; fullName: string },
    role: 'student' | 'teacher' | 'admin',
    extra?: { planName?: string; planEndsAt?: string },
  ) {
    const token = randomBytes(32).toString('hex')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    await this.prisma.passwordReset.create({
      data: { userId: user.id, tokenHash, expiresAt: new Date(Date.now() + INVITE_TTL_MS) },
    })
    const link = `${env.PUBLIC_SITE_URL}/reset-password?token=${token}`
    await this.notificationsSvc.enqueue({
      userId: user.id,
      toEmail: user.email,
      template: 'account_invite',
      subject: `Tu invitación a ${env.BRAND_NAME} 💛`,
      dedupeKey: `invite:${user.id}:${token.slice(0, 12)}`,
      vars: {
        fullName: user.fullName,
        link,
        role,
        ...(extra?.planName ? { planName: extra.planName } : {}),
        ...(extra?.planEndsAt ? { planEndsAt: extra.planEndsAt } : {}),
      },
      type: 'system',
    })
    return link
  }

  /**
   * Crea un usuario sin contraseña: dispara email "set-password" vía Resend.
   * El estudiante no queda activo hasta completar pago Wompi.
   */
  async createUser(input: {
    email: string
    fullName: string
    role: 'student' | 'teacher' | 'admin'
    /** Roles adicionales (p. ej. un admin que también da clases). */
    extraRoles?: AppRole[]
    level?: 'beginner' | 'intermediate' | 'advanced'
    // Empalme: estudiantes que ya pagaron por fuera de Wompi. Si viene, la
    // suscripción queda activa desde `startDate` (o ya) y vence en `endDate`.
    plan?: { planId: string; endDate: string; startDate?: string | null }
    /** Horario semanal del estudiante, con las mismas reglas del checkout. */
    schedule?: SlotRef[]
    /** Profesor a asignar de una vez (requiere `schedule`). */
    teacherId?: string
    /** Minutos por clase (planes internos tipo 2×75); vacío = 50. */
    classDurationMin?: number | null
  }) {
    const email = normalizarEmail(input.email)
    if (input.classDurationMin !== undefined && input.classDurationMin !== null) {
      const dur = input.classDurationMin
      if (!Number.isInteger(dur) || dur < 25 || dur > 180) {
        throw new BadRequestException('La duración debe ser un entero entre 25 y 180 minutos')
      }
    }
    const extraRoles = (input.extraRoles ?? []).filter((r) => r !== input.role)

    // El correo es único y el borrado es LÓGICO, así que una cuenta eliminada
    // lo sigue ocupando. Aquí había un `throw new Error('User already exists')`
    // pelado, que Nest convierte en un 500 sin mensaje: al admin le salía
    // "internal server error" y no tenía forma de saber que el correo era el
    // problema, ni de resolverlo desde ninguna pantalla.
    const exists = await this.prisma.user.findUnique({ where: { email } })
    if (exists && !exists.deletedAt) {
      throw new BadRequestException(
        `Ese correo ya lo usa ${exists.fullName}. Usa otra dirección o edita esa cuenta.`,
      )
    }

    const datosBase = {
      fullName: input.fullName,
      role: input.role,
      extraRoles,
      englishLevel: input.level,
      classDurationMin: input.role === 'student' ? (input.classDurationMin ?? null) : null,
    }

    // Volver a crear a alguien que se eliminó por error es una operación real y
    // frecuente: se reutiliza SU cuenta en vez de pedir otro correo. Se le suelta
    // antes el horario viejo para que no arrastre franjas ni clases del intento
    // anterior — que es justo lo que dejó una franja bloqueada la primera vez.
    let user: Awaited<ReturnType<typeof this.prisma.user.create>>
    let reactivado = false
    if (exists) {
      await this.liberarHorario(exists.id)
      user = await this.prisma.user.update({
        where: { id: exists.id },
        data: { ...datosBase, deletedAt: null, disabledAt: null },
      })
      reactivado = true
      this.log.log(`Cuenta reactivada al recrearla: ${email}`)
    } else {
      user = await this.prisma.user.create({ data: { ...datosBase, email, passwordHash: null } })
    }

    let planName: string | undefined
    let planEndsAt: string | undefined
    if (input.role === 'student' && input.plan?.planId && input.plan.endDate) {
      const sub = await this.setUserSubscription(user.id, {
        planId: input.plan.planId,
        status: 'active',
        currentPeriodEnd: input.plan.endDate,
        startedAt: input.plan.startDate ?? undefined,
      })
      planName = sub.plan.name
      planEndsAt = sub.currentPeriodEnd?.toISOString()

      // Horario + profesor en el mismo paso. Se valida con las MISMAS reglas
      // que el checkout (cantidad del plan, ventana y máximo por día) para no
      // dejar entrar por el admin selecciones que la app rechazaría.
      if (input.schedule?.length) {
        await this.slotsSvc.validateSelection(input.schedule, sub.plan.daysPerWeek, input.classDurationMin ?? 50)
        await this.prisma.user.update({
          where: { id: user.id },
          data: {
            schedulePreferences: input.schedule as any,
            // Sin profesor queda en la cola de asignación manual del admin.
            scheduleAssignmentStatus: input.teacherId ? undefined : 'manual_pending',
          },
        })
        if (input.teacherId) {
          // Crea slots, valida cruces con la agenda del profe, notifica a ambos
          // y materializa las clases. Si el profe está ocupado, lanza y el
          // usuario queda creado sin asignar (el admin reintenta desde la ficha).
          await this.schedulingSvc.assignRequest(user.id, input.teacherId)
        }
      }
    }

    const link = await this.enviarInvitacion(user, input.role, { planName, planEndsAt })
    // En dev devolvemos el link para poder probar sin SMTP.
    return { user, link, reactivado }
  }

  /**
   * Crea/edita la suscripción de un estudiante a mano (empalmes, cortesías,
   * extensiones). `currentPeriodEnd` acepta 'YYYY-MM-DD' (se normaliza a fin
   * de día, hora Colombia) o ISO completo; `null` la deja sin vencimiento.
   */
  async setUserSubscription(
    id: string,
    input: {
      planId: string
      status?: 'pending' | 'active' | 'past_due' | 'canceled' | 'expired' | 'paused'
      currentPeriodEnd?: string | null
      startedAt?: string | null
      pendienteDePago?: boolean
    },
  ) {
    const userId = await this.resolveExistingUserId(id)
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } })
    if (user.role !== 'student') throw new Error('Sólo los estudiantes tienen suscripción')
    const plan = await this.prisma.plan.findUnique({ where: { id: input.planId } })
    if (!plan) throw new NotFoundException('Plan not found')

    const parseDate = (v: string | null | undefined): Date | null | undefined => {
      if (v === undefined) return undefined
      if (v === null || v === '') return null
      // Fecha sin hora → fin del día en Colombia (UTC-5): el plan cubre ese día completo.
      const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T23:59:59-05:00`) : new Date(v)
      if (Number.isNaN(d.getTime())) throw new Error(`Fecha inválida: ${v}`)
      return d
    }

    const status = input.status ?? 'active'
    let currentPeriodEnd = parseDate(input.currentPeriodEnd)
    // El inicio es el COMIENZO del día en Colombia (el fin usa el final del día):
    // un alumno que vuelve "el 15" tiene clase desde la primera hora del 15.
    const startedAt =
      input.startedAt && /^\d{4}-\d{2}-\d{2}$/.test(input.startedAt)
        ? new Date(`${input.startedAt}T00:00:00-05:00`)
        : parseDate(input.startedAt)
    if (startedAt && Number.isNaN(startedAt.getTime())) throw new Error(`Fecha inválida: ${input.startedAt}`)
    // Reinicio con fecha futura sin fin elegido: el mes corre desde el reinicio.
    if (status === 'active' && startedAt && startedAt > new Date() && !currentPeriodEnd) {
      currentPeriodEnd = new Date(startedAt.getTime() + 30 * 24 * 60 * 60 * 1000)
    }
    // "Pendiente de pago" solo tiene sentido con el plan activo: es un mes que
    // se le dio sin pagar. Si no viene en el body, se deja como estaba.
    const pendienteDePago =
      input.pendienteDePago === undefined ? undefined : input.pendienteDePago === true && status === 'active'

    const existing = await this.prisma.subscription.findUnique({ where: { userId } })
    const sub = await this.prisma.subscription.upsert({
      where: { userId },
      update: {
        planId: plan.id,
        status,
        ...(currentPeriodEnd !== undefined ? { currentPeriodEnd } : {}),
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(status === 'active' ? { canceledAt: null, cancelAt: null } : {}),
        ...(pendienteDePago !== undefined ? { pendienteDePago } : {}),
      },
      create: {
        userId,
        planId: plan.id,
        status,
        startedAt: startedAt ?? new Date(),
        currentPeriodEnd: currentPeriodEnd ?? null,
        pendienteDePago: pendienteDePago ?? false,
      },
      include: { plan: true },
    })
    this.log.log(
      `Suscripción ${existing ? 'actualizada' : 'creada'} manualmente: user=${user.email} plan=${plan.id} status=${status} hasta=${sub.currentPeriodEnd?.toISOString() ?? '—'} pendienteDePago=${sub.pendienteDePago}`,
    )

    // Antes esto solo tocaba la suscripción y se daba por terminado. Como el
    // horizonte de generación lo marca `currentPeriodEnd`, ampliar el plan sin
    // regenerar dejaba al estudiante con el plan al día y SIN clases, y sus
    // franjas seguían en `held` con un vencimiento corriendo que después se las
    // borraba. Ampliar a mano tiene que dejar el horario tan sano como lo deja
    // un pago.
    const reparacion = status === 'active' ? await this.reactivarHorario(userId) : null

    // Alumno que vuelve con fecha de reinicio futura: ninguna clase antes de esa
    // fecha. La generación ya respeta `startedAt`, pero quedaban las que tenía
    // de antes (o las que `reactivarHorario` revive), y el admin tenía que esperar
    // al día anterior para crearlo y no llenarle el calendario de clases que no
    // se iban a dar. Se borran solo las futuras sin dar.
    let clasesAntesDelInicio = 0
    if (status === 'active' && sub.startedAt && sub.startedAt > new Date()) {
      const borradas = await this.prisma.class.deleteMany({
        where: {
          studentId: userId,
          status: { in: ['scheduled', 'rescheduled'] },
          startsAt: { gte: new Date(), lt: sub.startedAt },
        },
      })
      clasesAntesDelInicio = borradas.count
    }

    // Y el reverso, que faltaba por completo: cancelar o dar por vencido un plan
    // dejaba la franja ocupada y las clases futuras pintadas en la agenda del
    // profesor. El único control que liberaba era "Congelar plan", que es otra
    // cosa — de ahí que cancelar pareciera no hacer nada.
    //
    // `paused` NO entra aquí: lo gestiona `pauseSubscription`, que además guarda
    // el motivo y permite reanudar.
    const liberado =
      status === 'canceled' || status === 'expired' ? await this.liberarHorario(userId) : null
    if (liberado && (liberado.franjas || liberado.clases)) {
      this.log.log(
        `Plaza liberada por ${status}: user=${userId} franjas=${liberado.franjas} clases=${liberado.clases}`,
      )
    }

    return {
      ...sub,
      ...(reparacion ?? {}),
      ...(clasesAntesDelInicio ? { clasesAntesDelInicio } : {}),
      ...(liberado ? { franjasLiberadas: liberado.franjas, clasesLiberadas: liberado.clases } : {}),
    }
  }

  /**
   * "Reactivar alumno": deja a un alumno con plan cancelado o vencido listo en
   * UNA sola operación — profesor, horario semanal, fecha de inicio, fecha de
   * fin y "pendiente de pago". Antes eran tres pasos en tres pestañas, y entre
   * uno y otro la franja quedaba libre para otro alumno o el plan activo sin
   * horario (y sin clases).
   *
   * Reutiliza lo que ya existe en vez de duplicarlo:
   *  - `validarHorarioParaReactivar` / `setStudentSchedule` (pestaña "Horario"):
   *    reservan la franja desde ya y fijan profesor + preferencias.
   *  - `setUserSubscription` ("Modificar suscripción"): activa el plan con
   *    `startedAt`/fin/pendienteDePago y llama a `reactivarHorario`.
   *
   * Orden: primero horario y después suscripción, a propósito. Con la
   * suscripción primero, `reactivarHorario` restauraría las franjas viejas desde
   * las preferencias antiguas (otro profesor, otras horas).
   *
   * Todo lo que pueda fallar por datos se valida ANTES de escribir. Lo que falle
   * después (caída de base, carrera por una franja) se deshace con un snapshot:
   * no hay transacción única porque los helpers existentes usan el cliente
   * global, pero el alumno no queda a medias.
   */
  async reactivarAlumno(
    id: string,
    input: {
      teacherId: string
      blocks: SlotRef[]
      /** 'YYYY-MM-DD' (día Colombia): primera fecha en que puede tener clase. */
      startedAt: string
      /** 'YYYY-MM-DD'; por defecto un mes después del inicio. */
      currentPeriodEnd?: string | null
      pendienteDePago?: boolean
    },
  ) {
    const userId = await this.resolveExistingUserId(id)
    const fechaRe = /^\d{4}-\d{2}-\d{2}$/
    if (!input?.teacherId) throw new BadRequestException('Elige el profesor')
    if (!Array.isArray(input.blocks) || input.blocks.length === 0) {
      throw new BadRequestException('Elige el horario semanal')
    }
    const blocks: SlotRef[] = input.blocks.map((b) => ({ weekday: Number(b?.weekday), hour: Number(b?.hour) }))
    if (blocks.some((b) => !Number.isInteger(b.weekday) || !Number.isInteger(b.hour))) {
      throw new BadRequestException('Horario inválido')
    }
    if (typeof input.startedAt !== 'string' || !fechaRe.test(input.startedAt)) {
      throw new BadRequestException('La fecha de inicio debe venir como AAAA-MM-DD')
    }
    const inicio = new Date(`${input.startedAt}T00:00:00-05:00`)
    if (Number.isNaN(inicio.getTime())) throw new BadRequestException('Fecha de inicio inválida')

    // Fin por defecto: un mes calendario después (31-ene → 28/29-feb), como en el formulario.
    let finStr = input.currentPeriodEnd ?? null
    if (finStr === null || finStr === '') {
      const [y, m, d] = input.startedAt.split('-').map(Number)
      const diasMesSiguiente = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
      finStr = new Date(Date.UTC(y, m, Math.min(d, diasMesSiguiente))).toISOString().slice(0, 10)
    }
    if (!fechaRe.test(finStr)) throw new BadRequestException('La fecha de fin debe venir como AAAA-MM-DD')
    const fin = new Date(`${finStr}T23:59:59-05:00`)
    if (Number.isNaN(fin.getTime()) || fin <= inicio) {
      throw new BadRequestException('La fecha de fin debe ser posterior a la de inicio')
    }

    const [user, teacher] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, include: { subscription: { include: { plan: true } } } }),
      this.prisma.user.findUnique({ where: { id: input.teacherId } }),
    ])
    if (!user || user.role !== 'student') throw new BadRequestException('Solo los estudiantes se reactivan')
    if (user.deletedAt || user.disabledAt) {
      throw new BadRequestException('La cuenta está desactivada o eliminada: habilítala antes de reactivar')
    }
    const sub = user.subscription
    if (!sub?.plan) throw new BadRequestException('El alumno no tiene plan: actívalo desde la pestaña Suscripción')
    if (sub.status !== 'canceled' && sub.status !== 'expired') {
      throw new BadRequestException('Solo se reactivan alumnos con el plan cancelado o vencido')
    }
    if (!teacher || !hasRole(teacher, 'teacher') || teacher.deletedAt || teacher.disabledAt) {
      throw new BadRequestException('Profesor inválido')
    }

    // Todo lo validable, ANTES de escribir: ventana, cantidad del plan, máximo
    // por día y que ninguna hora esté ocupada por otro alumno del profesor.
    const durationMin = user.classDurationMin ?? 50
    const avisos = await this.schedulingSvc.validarHorarioParaReactivar(
      userId,
      teacher.id,
      blocks,
      sub.plan.daysPerWeek,
      durationMin,
    )

    // Snapshot para deshacer si algo falla a mitad.
    const t0 = new Date()
    const [slotsPrevios, subPrevia] = await Promise.all([
      this.prisma.scheduleSlot.findMany({ where: { studentId: userId } }),
      this.prisma.subscription.findUnique({ where: { userId } }),
    ])
    const userPrevio = {
      assignedTeacherId: user.assignedTeacherId,
      schedulePreferences: user.schedulePreferences,
      classDurationMin: user.classDurationMin,
      scheduleAssignmentStatus: user.scheduleAssignmentStatus,
    }

    let reparacion: Awaited<ReturnType<AdminService['setUserSubscription']>>
    try {
      // 1) Profesor + franjas reservadas desde ya (con la suscripción aún
      //    cancelada no genera clases: eso lo hace el paso 2, respetando el inicio).
      await this.schedulingSvc.setStudentSchedule(userId, blocks, teacher.id)
      // Clases futuras que el sistema canceló por un hold vencido: `reactivarHorario`
      // las resucitaría en horas del horario viejo, y además bloquean crear la nueva.
      await this.prisma.class.deleteMany({
        where: {
          studentId: userId,
          status: 'cancelled',
          cancelReason: MOTIVO_HOLD_VENCIDO,
          startsAt: { gt: new Date() },
        },
      })
      // 2) Plan activo con inicio/fin/pendiente. Dentro, `reactivarHorario` genera
      //    las clases (nunca antes de `startedAt`) y borra las que cayeran antes.
      reparacion = await this.setUserSubscription(userId, {
        planId: sub.planId,
        status: 'active',
        startedAt: input.startedAt,
        currentPeriodEnd: finStr,
        pendienteDePago: input.pendienteDePago === true,
      })
    } catch (e) {
      await this.deshacerReactivacion(userId, t0, userPrevio, slotsPrevios, subPrevia).catch((err) =>
        this.log.error(`No se pudo deshacer la reactivación de ${userId}: ${(err as Error).message}`),
      )
      throw e
    }

    // Avisos a estudiante y profesor; no puede romper la reactivación.
    await this.schedulingSvc
      .avisarAsignacion(userId, teacher.id, `reactivar:${input.startedAt}`)
      .catch((e) => this.log.error(`Aviso de reactivación ${userId}: ${(e as Error).message}`))

    const primera = await this.prisma.class.findFirst({
      where: { studentId: userId, status: { in: ['scheduled', 'rescheduled'] }, startsAt: { gte: new Date() } },
      orderBy: { startsAt: 'asc' },
      select: { startsAt: true },
    })
    const bloquesOrdenados = [...blocks].sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.hour - b.hour)
    this.log.log(
      `Alumno reactivado: user=${userId} profe=${teacher.id} inicio=${input.startedAt} fin=${finStr} clasesCreadas=${reparacion.clasesCreadas} pendienteDePago=${reparacion.pendienteDePago}`,
    )
    return {
      ok: true,
      student: { id: user.id, fullName: user.fullName },
      teacher: { id: teacher.id, fullName: teacher.fullName },
      blocks: bloquesOrdenados,
      /** "lunes 7:00, miércoles 7:00" (hora de Colombia). */
      horario: bloquesOrdenados.map((b) => `${DIAS_SEMANA[b.weekday]} ${b.hour}:00`).join(', '),
      durationMin,
      startedAt: reparacion.startedAt,
      currentPeriodEnd: reparacion.currentPeriodEnd,
      pendienteDePago: reparacion.pendienteDePago,
      /** Instante de la primera clase generada (null si aún no hay ninguna). */
      primeraClase: primera?.startsAt ?? null,
      clasesCreadas: reparacion.clasesCreadas,
      clasesAntesDelInicio: reparacion.clasesAntesDelInicio ?? 0,
      avisos,
    }
  }

  /** Reverso de `reactivarAlumno` cuando algo falla después de haber escrito. */
  private async deshacerReactivacion(
    userId: string,
    desde: Date,
    userPrevio: {
      assignedTeacherId: string | null
      schedulePreferences: Prisma.JsonValue | null
      classDurationMin: number | null
      scheduleAssignmentStatus: string | null
    },
    slotsPrevios: Array<{ teacherId: string; weekday: number; hour: number; status: string; holdExpiresAt: Date | null; intentId: string | null }>,
    subPrevia: {
      planId: string
      status: any
      startedAt: Date | null
      currentPeriodEnd: Date | null
      canceledAt: Date | null
      cancelAt: Date | null
      pendienteDePago: boolean
    } | null,
  ) {
    await this.prisma.class.deleteMany({ where: { studentId: userId, createdAt: { gte: desde }, status: 'scheduled' } })
    await this.prisma.scheduleSlot.deleteMany({ where: { studentId: userId } })
    for (const s of slotsPrevios) {
      await this.prisma.scheduleSlot
        .create({
          data: {
            teacherId: s.teacherId,
            studentId: userId,
            weekday: s.weekday,
            hour: s.hour,
            status: s.status,
            holdExpiresAt: s.holdExpiresAt,
            intentId: s.intentId,
          },
        })
        .catch(() => null)
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        assignedTeacherId: userPrevio.assignedTeacherId,
        schedulePreferences: userPrevio.schedulePreferences ?? Prisma.DbNull,
        classDurationMin: userPrevio.classDurationMin,
        scheduleAssignmentStatus: userPrevio.scheduleAssignmentStatus,
      },
    })
    if (subPrevia) {
      await this.prisma.subscription.update({
        where: { userId },
        data: {
          planId: subPrevia.planId,
          status: subPrevia.status,
          startedAt: subPrevia.startedAt,
          currentPeriodEnd: subPrevia.currentPeriodEnd,
          canceledAt: subPrevia.canceledAt,
          cancelAt: subPrevia.cancelAt,
          pendienteDePago: subPrevia.pendienteDePago,
        },
      })
    }
    this.log.warn(`Reactivación de ${userId} deshecha tras un fallo`)
  }

  /**
   * Devuelve el horario del estudiante al estado que corresponde a un plan
   * activo: franjas `active`, sin vencimiento pendiente, y clases generadas
   * hasta el final de la vigencia.
   *
   * Es idempotente a propósito: la usan tanto la ampliación manual como la
   * reparación masiva, y ambas se pueden ejecutar varias veces sin daño.
   */
  private async reactivarHorario(userId: string): Promise<{
    slotsReactivados: number
    slotsRestaurados: number
    clasesRevividas: number
    clasesCreadas: number
  }> {
    // Primero desbloquear las franjas propias. `restoreSlotsFromPreferences` NO
    // sirve para esto: se salta la franja si ya está ocupada, y aquí lo está
    // por el propio estudiante en `held`, así que restauraría cero.
    const reactivados = await this.prisma.scheduleSlot.updateMany({
      where: { studentId: userId, status: 'held' },
      data: { status: 'active', holdExpiresAt: null },
    })
    // Y solo entonces rellenar las que falten desde las preferencias.
    const restaurados = await this.restoreSlotsFromPreferences(userId)

    // Resucitar lo que canceló el sistema, y SOLO eso: `ensureUpcomingClasses`
    // comprueba si ya existe una clase a esa hora sin mirar el estado, así que
    // una cancelada bloquea para siempre que se cree otra. Se revive en vez de
    // borrarla para no perder las notas de clase que cuelgan de ella.
    const revividas = await this.prisma.class.updateMany({
      where: {
        studentId: userId,
        status: 'cancelled',
        cancelReason: MOTIVO_HOLD_VENCIDO,
        startsAt: { gt: new Date() },
      },
      data: { status: 'scheduled', cancelledAt: null, cancelReason: null },
    })

    const { created } = await this.schedulingSvc
      .ensureUpcomingClasses(userId)
      .catch(() => ({ created: 0 }))
    if (reactivados.count || restaurados || revividas.count || created) {
      this.log.log(
        `Horario reactivado: user=${userId} franjasReactivadas=${reactivados.count} franjasRestauradas=${restaurados} clasesRevividas=${revividas.count} clasesCreadas=${created}`,
      )
    }
    return {
      slotsReactivados: reactivados.count,
      slotsRestaurados: restaurados,
      clasesRevividas: revividas.count,
      clasesCreadas: created,
    }
  }

  /**
   * Congela el plan de un estudiante (solo admin).
   *
   * Congelar clase por clase no alcanzaba: mientras la suscripción siguiera
   * `active`, el job diario le seguía generando clases nuevas y el de 5 min se
   * las daba por tomadas. Aquí se corta de raíz:
   *  1. La suscripción pasa a `paused` — deja de entrar en `ensureUpcomingClasses`.
   *  2. Se borran sus clases futuras: salen del calendario y de la agenda del
   *     profe (son regenerables desde `schedulePreferences` al reanudar).
   *  3. Se libera su franja, para que otro estudiante la pueda tomar.
   *
   * La fecha de vencimiento NO se corre sola: `resume` devuelve los días
   * pausados y el admin decide cuánto extender.
   */
  async pauseSubscription(
    id: string,
    opciones: { reason?: string; desde?: string; hasta?: string; liberarFranja?: boolean } = {},
  ) {
    const userId = await this.resolveExistingUserId(id)
    const sub = await this.prisma.subscription.findUnique({ where: { userId } })
    if (!sub) throw new NotFoundException('Este usuario no tiene suscripción')
    if (sub.status === 'paused') throw new BadRequestException('El plan ya está pausado')

    const ahora = new Date()
    // Días de Colombia: "desde el 9" es desde la medianoche del 9 en Bogotá.
    const desde = fechaDeCongelamiento(opciones.desde) ?? ahora
    const hasta = fechaDeCongelamiento(opciones.hasta)
    if (hasta && hasta <= desde) {
      throw new BadRequestException('La fecha de fin tiene que ser posterior a la de inicio')
    }
    const liberarFranja = opciones.liberarFranja === true
    const reason = opciones.reason?.trim() || null
    const programado = desde.getTime() > ahora.getTime()

    // Congelamiento con fecha futura: se deja anotado y lo aplica el tick
    // diario. El plan sigue activo hasta entonces —el estudiante tiene clases
    // esos días y tiene que poder tomarlas—.
    if (programado) {
      const updated = await this.prisma.subscription.update({
        where: { userId },
        data: {
          pausedFrom: desde,
          pausedUntil: hasta,
          pauseKeepSlot: !liberarFranja,
          pauseReason: reason,
        },
        include: { plan: true },
      })
      this.log.log(`Congelamiento programado: user=${userId} desde=${desde.toISOString()}`)
      return { subscription: updated, programado: true, classesRemoved: 0, slotsFreed: 0 }
    }

    const efecto = await this.aplicarCongelamiento(userId, { liberarFranja })
    const updated = await this.prisma.subscription.update({
      where: { userId },
      data: {
        status: 'paused',
        pausedAt: ahora,
        pausedFrom: desde,
        pausedUntil: hasta,
        pauseKeepSlot: !liberarFranja,
        pauseReason: reason,
      },
      include: { plan: true },
    })

    this.log.log(
      `Plan pausado: user=${userId} clasesLiberadas=${efecto.classesRemoved} franjasLiberadas=${efecto.slotsFreed} hasta=${hasta?.toISOString() ?? '—'}`,
    )
    return { subscription: updated, programado: false, ...efecto }
  }

  /**
   * El efecto del congelamiento sobre el horario, que es lo único que cambia
   * entre las dos formas de congelar:
   *
   * - Conservando la franja (lo habitual, para una pausa corta): no se toca
   *   nada. Las clases ya generadas se quedan en el calendario del profe, que
   *   las ve congeladas, y nadie más puede tomar esa hora. Al volver, el
   *   estudiante sigue teniendo su horario de siempre.
   * - Liberándola (para una pausa larga): se borran sus clases futuras y su
   *   franja, para que el profesor no se quede con la hora muerta tres meses.
   *   Al reanudar hay que ver si alguien la tomó.
   */
  private async aplicarCongelamiento(userId: string, opts: { liberarFranja: boolean }) {
    if (!opts.liberarFranja) return { classesRemoved: 0, slotsFreed: 0 }
    const canceladas = await this.prisma.class.deleteMany({
      where: {
        studentId: userId,
        status: { in: ['scheduled', 'rescheduled'] },
        startsAt: { gte: new Date() },
      },
    })
    const franjas = await this.prisma.scheduleSlot.deleteMany({ where: { studentId: userId } })
    return { classesRemoved: canceladas.count, slotsFreed: franjas.count }
  }

  /**
   * Aplica los congelamientos con fecha de inicio ya cumplida y reanuda los que
   * llegaron a su fecha de fin. Lo llama el tick diario: sin esto, elegir fechas
   * no serviría de nada.
   */
  async procesarCongelamientosProgramados() {
    const ahora = new Date()

    const porEmpezar = await this.prisma.subscription.findMany({
      where: { status: 'active', pausedFrom: { not: null, lte: ahora } },
      select: { userId: true, pauseKeepSlot: true, pausedUntil: true },
    })
    let congelados = 0
    for (const s of porEmpezar) {
      // Si la fecha de fin ya pasó, el congelamiento quedó viejo: se descarta en
      // vez de congelar a alguien por un periodo que ya terminó.
      if (s.pausedUntil && s.pausedUntil <= ahora) {
        await this.prisma.subscription.update({
          where: { userId: s.userId },
          data: { pausedFrom: null, pausedUntil: null, pauseReason: null },
        })
        continue
      }
      await this.aplicarCongelamiento(s.userId, { liberarFranja: !s.pauseKeepSlot })
      await this.prisma.subscription.update({
        where: { userId: s.userId },
        data: { status: 'paused', pausedAt: ahora },
      })
      congelados++
    }

    const porReanudar = await this.prisma.subscription.findMany({
      where: { status: 'paused', pausedUntil: { not: null, lte: ahora } },
      select: { userId: true },
    })
    let reanudados = 0
    for (const s of porReanudar) {
      await this.resumeSubscription(s.userId).catch((e) =>
        this.log.error(`No se pudo reanudar el plan de ${s.userId}: ${(e as Error).message}`),
      )
      reanudados++
    }

    if (congelados > 0 || reanudados > 0) {
      this.log.log(`Congelamientos: ${congelados} aplicado(s), ${reanudados} reanudado(s)`)
    }
    return { congelados, reanudados }
  }

  /**
   * Estudiantes con el plan al día cuyo horario NO está sano.
   *
   * Existe porque los desajustes de horario son invisibles desde el panel: el
   * plan se ve activo, el profe asignado y la ficha correcta, y sin embargo el
   * estudiante no tiene clases. Sólo se notaba cuando un profe reportaba que
   * alguien había desaparecido de su calendario.
   *
   * Es de solo lectura: enumera y explica, nunca toca nada.
   */
  async diagnosticarHorarios() {
    const ahora = new Date()
    const estudiantes = await this.prisma.user.findMany({
      where: { role: 'student', deletedAt: null, disabledAt: null, subscription: { status: 'active' } },
      select: {
        id: true,
        fullName: true,
        email: true,
        assignedTeacherId: true,
        assignedTeacher: { select: { fullName: true } },
        subscription: { select: { currentPeriodEnd: true } },
        studentSlots: { select: { status: true } },
        _count: {
          select: {
            classesAsStudent: {
              where: { status: { in: ['scheduled', 'rescheduled'] }, startsAt: { gt: ahora } },
            },
          },
        },
      },
      orderBy: { fullName: 'asc' },
    })

    // Las canceladas por el sistema van aparte: son las únicas recuperables sin
    // riesgo de resucitar algo que un profe canceló a propósito.
    const canceladas = await this.prisma.class.groupBy({
      by: ['studentId'],
      where: {
        status: 'cancelled',
        cancelReason: MOTIVO_HOLD_VENCIDO,
        startsAt: { gt: ahora },
        studentId: { in: estudiantes.map((e) => e.id) },
      },
      _count: { _all: true },
    })
    const porSistema = new Map(canceladas.map((c) => [c.studentId, c._count._all]))

    const afectados = estudiantes
      .map((e) => {
        const enHold = e.studentSlots.filter((s) => s.status === 'held').length
        const activas = e.studentSlots.filter((s) => s.status === 'active').length
        const clasesFuturas = e._count.classesAsStudent
        const revivibles = porSistema.get(e.id) ?? 0

        // Un plan que vence hoy o mañana no tiene por qué tener clases futuras:
        // sin este matiz, la lista se llenaba de gente a la que no le pasa nada.
        const finVigencia = e.subscription?.currentPeriodEnd
        const leQuedaPlan = !finVigencia || finVigencia.getTime() > ahora.getTime() + 86_400_000

        const problemas: string[] = []
        if (!e.assignedTeacherId) problemas.push('Sin profesor asignado')
        if (enHold > 0) problemas.push(`${enHold} franja(s) retenida(s) a punto de liberarse`)
        if (activas === 0 && enHold === 0) problemas.push('Sin franjas de horario')
        if (revivibles > 0) problemas.push(`${revivibles} clase(s) canceladas por el sistema`)
        if (clasesFuturas === 0 && leQuedaPlan) problemas.push('Sin clases programadas')

        return {
          id: e.id,
          fullName: e.fullName,
          email: e.email,
          profesor: e.assignedTeacher?.fullName ?? null,
          vigenteHasta: e.subscription?.currentPeriodEnd ?? null,
          franjasActivas: activas,
          franjasRetenidas: enHold,
          clasesFuturas,
          clasesRecuperables: revivibles,
          // Sin profesor no hay nada que reparar automáticamente: hay que
          // asignarle uno a mano antes, y decirlo es más útil que ofrecer un
          // botón que no va a hacer nada.
          reparable: !!e.assignedTeacherId,
          problemas,
        }
      })
      .filter((e) => e.problemas.length > 0)

    // Franjas que siguen reservando la hora de un profesor sin que haya nadie
    // detrás: alumnos eliminados, baneados o con el plan cancelado/vencido. Van aparte de
    // `afectados` porque el problema no es del alumno —ya no está— sino del
    // profesor, que no puede recibir a nadie a esa hora.
    const fantasmas = await this.prisma.scheduleSlot.findMany({
      where: {
        studentId: { not: null },
        OR: [
          // Eliminado o baneado: no hay nada que esperar, la franja sobra siempre.
          { student: { deletedAt: { not: null } } },
          { student: { disabledAt: { not: null } } },
          // Plan vencido: la franja sobra SALVO que esté dentro de su retención.
          // Esos 10 días hábiles son a propósito —le guardan el horario por si
          // renueva— y barrerlos aquí rompería esa promesa. `releaseExpiredHolds`
          // ya se encarga de soltarlos cuando toca.
          {
            student: { deletedAt: null, subscription: { status: 'expired' } },
            NOT: { status: 'held', holdExpiresAt: { gt: ahora } },
          },
          // Cancelado es distinto de vencido: no se le venció el plan, avisó que
          // no sigue. No hay nada que guardarle, así que la franja sobra desde
          // ya y la hora tiene que quedar libre para el que entra.
          { student: { deletedAt: null, subscription: { status: 'canceled' } } },
        ],
      },
      select: {
        id: true,
        weekday: true,
        hour: true,
        teacher: { select: { fullName: true } },
        student: { select: { fullName: true, deletedAt: true, disabledAt: true } },
      },
      orderBy: [{ weekday: 'asc' }, { hour: 'asc' }],
    })

    // Cruces reales: dos alumnos ocupando la misma hora del mismo profesor,
    // contando las que invade una clase larga. La base no los ve —su único
    // índice cubre solo la hora de inicio— así que hasta ahora solo salían a la
    // luz cuando dos personas se presentaban a la misma clase.
    //
    // NO se tocan: resolverlos implica mover a alguien y esa decisión es del
    // admin. Se listan para poder verlos antes de chocar contra el bloqueo.
    const franjasVivas = await this.prisma.scheduleSlot.findMany({
      where: { status: { in: ['pending', 'active', 'held'] }, studentId: { not: null } },
      select: {
        weekday: true,
        hour: true,
        teacher: { select: { fullName: true } },
        teacherId: true,
        student: { select: { fullName: true, classDurationMin: true } },
      },
    })
    const duenosPorCelda = new Map<string, { profesor: string; alumnos: Set<string> }>()
    for (const sl of franjasVivas) {
      const span = Math.max(1, Math.ceil((sl.student?.classDurationMin ?? 50) / 60))
      for (let i = 0; i < span; i++) {
        const k = `${sl.teacherId}|${sl.weekday}:${sl.hour + i}`
        if (!duenosPorCelda.has(k)) {
          duenosPorCelda.set(k, { profesor: sl.teacher?.fullName ?? '—', alumnos: new Set() })
        }
        duenosPorCelda.get(k)!.alumnos.add(sl.student?.fullName ?? 'sin nombre')
      }
    }
    const cruces = [...duenosPorCelda.entries()]
      .filter(([, v]) => v.alumnos.size > 1)
      .map(([k, v]) => {
        const [, celda] = k.split('|')
        const [d, h] = celda.split(':').map(Number)
        return {
          profesor: v.profesor,
          cuando: `${DIAS_SEMANA[d] ?? d} ${h}:00`,
          alumnos: [...v.alumnos],
        }
      })

    return {
      revisados: estudiantes.length,
      afectados,
      cruces,
      franjasFantasma: fantasmas.map((f) => ({
        id: f.id,
        profesor: f.teacher?.fullName ?? '—',
        alumno: f.student?.fullName ?? '—',
        motivo: f.student?.deletedAt ? 'eliminado' : f.student?.disabledAt ? 'baneado' : 'plan cancelado',
        cuando: `${DIAS_SEMANA[f.weekday] ?? f.weekday} ${f.hour}:00`,
      })),
    }
  }

  /**
   * Repara el horario de los estudiantes indicados (o de todos los afectados).
   *
   * No recupera las clases de hoy ni de días pasados: `ensureUpcomingClasses`
   * genera a partir de mañana a propósito, y forzarlo aquí crearía clases en
   * horas que ya pasaron. Esas hay que reponerlas a mano.
   */
  async repararHorarios(ids?: string[]) {
    const diagnostico = await this.diagnosticarHorarios()

    // Primero soltar las franjas fantasma. Va antes que nada porque son las que
    // impiden asignar a otro alumno: mientras la fila exista, el único
    // [teacherId, weekday, hour] rechaza la nueva por más que la ignoremos en
    // las comprobaciones. Solo se pueden liberar borrándolas.
    const fantasmas = await this.prisma.scheduleSlot.deleteMany({
      where: { id: { in: diagnostico.franjasFantasma.map((f) => f.id) } },
    })
    if (fantasmas.count > 0) {
      this.log.log(`Liberadas ${fantasmas.count} franja(s) de alumnos eliminados o sin plan`)
    }

    const objetivo = ids?.length
      ? ids
      : diagnostico.afectados.filter((a) => a.reparable).map((a) => a.id)

    const resultados: Array<{ id: string; fullName: string; ok: boolean; detalle: string }> = []
    for (const id of objetivo) {
      const u = await this.prisma.user.findUnique({ where: { id }, select: { fullName: true, assignedTeacherId: true } })
      if (!u) continue
      if (!u.assignedTeacherId) {
        resultados.push({ id, fullName: u.fullName, ok: false, detalle: 'Necesita un profesor asignado primero' })
        continue
      }
      try {
        const r = await this.reactivarHorario(id)
        resultados.push({
          id,
          fullName: u.fullName,
          ok: true,
          detalle: `${r.slotsReactivados + r.slotsRestaurados} franja(s), ${r.clasesRevividas} clase(s) recuperada(s), ${r.clasesCreadas} creada(s)`,
        })
      } catch (e) {
        resultados.push({ id, fullName: u.fullName, ok: false, detalle: (e as Error).message })
      }
    }
    this.log.log(`Reparación de horarios: ${resultados.filter((r) => r.ok).length}/${resultados.length} correctos`)
    return {
      reparados: resultados.filter((r) => r.ok).length,
      franjasLiberadas: fantasmas.count,
      resultados,
    }
  }

  /**
   * Reanuda un plan pausado y regenera el horizonte de clases.
   *
   * Devuelve `daysPaused` para que el admin corra el vencimiento a mano. Si en
   * el entretanto otro estudiante tomó la franja, `ensureUpcomingClasses` no
   * podrá recrear las clases: por eso también se informa `slotsRestored`.
   */
  async resumeSubscription(id: string) {
    const userId = await this.resolveExistingUserId(id)
    const sub = await this.prisma.subscription.findUnique({ where: { userId } })
    if (!sub) throw new NotFoundException('Este usuario no tiene suscripción')
    if (sub.status !== 'paused') throw new BadRequestException('El plan no está pausado')

    const now = new Date()
    const daysPaused = sub.pausedAt
      ? Math.max(0, Math.round((now.getTime() - sub.pausedAt.getTime()) / 86_400_000))
      : 0

    // Las clases que caían dentro de la pausa eran solo el cupo guardado: no se
    // dieron. Si quedaran `scheduled`, al volver el plan a `active` el tick de 5
    // min las daría todas por tomadas (pagándole al profe y contándoselas al
    // estudiante). Se cancelan antes de reactivar, con su propio motivo para que
    // no se confundan con otras cancelaciones. También se corrigen las que el
    // tick alcanzó a validar solo justo antes de pausar; las que el profe validó
    // a mano se respetan (sí se dieron).
    const clasesDeLaPausa = await this.cancelarClasesDeLaPausa(userId, inicioDelCongelamiento(sub), now)

    const updated = await this.prisma.subscription.update({
      where: { userId },
      data: {
        status: 'active',
        pausedAt: null,
        pausedFrom: null,
        pausedUntil: null,
        pauseKeepSlot: true,
        pauseReason: null,
      },
      include: { plan: true },
    })

    // Reconstruye la franja desde las preferencias guardadas; si alguna hora ya
    // la tomó otro estudiante, `restoreSlots` la salta y queda por reasignar.
    // Cuando el congelamiento conservó la franja esto no hace nada —las horas
    // siguen siendo suyas— y es justamente lo que se busca.
    const slotsRestored = await this.restoreSlotsFromPreferences(userId)
    await this.schedulingSvc.ensureUpcomingClasses(userId).catch(() => null)

    this.log.log(
      `Plan reanudado: user=${userId} díasPausado=${daysPaused} franjas=${slotsRestored} clasesDeLaPausa=${clasesDeLaPausa}`,
    )
    return { subscription: updated, daysPaused, slotsRestored, clasesDeLaPausa }
  }

  /** Cancela las clases de la pausa (ver `resumeSubscription`). Devuelve cuántas. */
  private async cancelarClasesDeLaPausa(studentId: string, desde: Date | null, hasta: Date): Promise<number> {
    if (!desde || desde >= hasta) return 0
    const { count } = await this.prisma.class.updateMany({
      where: {
        studentId,
        startsAt: { gte: desde, lt: hasta },
        OR: [
          { status: { in: ['scheduled', 'rescheduled'] } },
          { status: 'validated', autoValidated: true, teacherValidatedAt: null },
        ],
      },
      data: {
        status: 'cancelled',
        cancelledAt: hasta,
        cancelReason: MOTIVO_PLAN_CONGELADO,
        validatedAt: null,
        autoValidated: false,
      },
    })
    return count
  }

  /**
   * Vuelve a ocupar las franjas del estudiante según sus `schedulePreferences`.
   * Las horas que otro estudiante ya tomó se saltan en silencio: el admin las
   * ve vacías en el calendario y le asigna otras.
   */
  private async restoreSlotsFromPreferences(studentId: string): Promise<number> {
    const user = await this.prisma.user.findUnique({
      where: { id: studentId },
      select: { assignedTeacherId: true, schedulePreferences: true },
    })
    if (!user?.assignedTeacherId) return 0
    const prefs = Array.isArray(user.schedulePreferences)
      ? (user.schedulePreferences as any[])
      : []
    let restored = 0
    for (const p of prefs) {
      const weekday = Number(p?.weekday)
      const hour = Number(p?.hour)
      if (!Number.isInteger(weekday) || !Number.isInteger(hour)) continue
      const ocupada = await this.prisma.scheduleSlot.findUnique({
        where: { teacherId_weekday_hour: { teacherId: user.assignedTeacherId, weekday, hour } },
      })
      if (ocupada) continue
      await this.prisma.scheduleSlot.create({
        data: { teacherId: user.assignedTeacherId, studentId, weekday, hour, status: 'active' },
      })
      restored++
    }
    return restored
  }

  /**
   * Asigna (o limpia) un profesor para un estudiante.
   * Requiere columna `assignedTeacherId` en `User` (Prisma migration).
   */
  async assignTeacher(studentId: string, teacherId: string | null) {
    const resolvedStudentId = await this.resolveExistingUserId(studentId)
    let resolvedTeacherId: string | null = null

    if (teacherId) {
      resolvedTeacherId = await this.resolveExistingUserId(teacherId)
      const t = await this.prisma.user.findUnique({ where: { id: resolvedTeacherId } })
      if (!t || !hasRole(t, 'teacher')) throw new Error('Invalid teacher')
    }

    // Migración completa (slots, clases, aula) con validación de cruces.
    await this.schedulingSvc.adminReassignTeacher(resolvedStudentId, resolvedTeacherId)
    return this.prisma.user.findUnique({ where: { id: resolvedStudentId } })
  }

  /**
   * Genera un JWT de impersonación (ver IMPERSONATION_TTL) y registra log de auditoría.
   * Claim adicional `actAs` + `impersonatorId` para que el frontend pueda
   * mostrar el banner y permitir regresar.
   */
  async impersonate(adminId: string, targetId: string) {
    const resolvedTargetId = await this.resolveExistingUserId(targetId)
    const target = await this.prisma.user.findUnique({ where: { id: resolvedTargetId } })
    if (!target) throw new Error('Target not found')
    await this.prisma.impersonationLog.create({ data: { adminId, targetId } }).catch(() => null)
    const accessToken = await this.jwt.signAsync(
      { sub: target.id, role: target.role, impersonatorId: adminId, actAs: target.id },
      { expiresIn: IMPERSONATION_TTL },
    )
    // El vale es lo que hace que la suplantación aguante una recarga; el
    // controlador lo guarda en cookie httpOnly. Ver auth.service.
    const ticket = await this.auth.signImpersonationTicket(adminId, target.id)
    return { accessToken, ticket, target: { id: target.id, fullName: target.fullName, role: target.role } }
  }

  // ────────────────────────────────────────────────────────────────────────
  // CRM · detalle, edición, estado, soft delete, reset password
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Devuelve TODO lo necesario para pintar el perfil completo en `/admin/users/:id`.
   * - Profesor: estudiantes asignados, NPS recibido (de sus clases), nómina del mes.
   * - Estudiante: profesor asignado, suscripción, pagos, clases, progreso, NPS, notas.
   */
  async userDetail(id: string) {
    const resolvedId = await this.resolveExistingUserId(id)
    const user = await this.prisma.user.findUnique({
      where: { id: resolvedId },
      include: {
        subscription: { include: { plan: true } },
        assignedTeacher: { select: { id: true, fullName: true, email: true } },
      },
    })
    if (!user) throw new Error('User not found')

    const isTeacher = hasRole(user, 'teacher')
    const isStudent = user.role === 'student'

    const [payments, classesAsStudent, classesAsTeacher, surveys, progress, notesByTeacher, notesAboutStudent, assignedStudents] =
      await Promise.all([
        this.prisma.paymentIntent.findMany({ where: { userId: resolvedId }, orderBy: { createdAt: 'desc' }, take: 50 }),
        isStudent
          ? this.prisma.class.findMany({
              where: { studentId: resolvedId },
              orderBy: { startsAt: 'desc' },
              take: 50,
              include: { teacher: { select: { id: true, fullName: true } } },
            })
          : Promise.resolve([] as any[]),
        isTeacher
          ? this.prisma.class.findMany({
              where: { teacherId: resolvedId },
              orderBy: { startsAt: 'desc' },
              take: 50,
              include: { student: { select: { id: true, fullName: true } } },
            })
          : Promise.resolve([] as any[]),
        this.prisma.satisfactionSurvey.findMany({ where: { userId: resolvedId }, orderBy: { createdAt: 'desc' }, take: 20 }),
        isStudent
          ? this.prisma.lessonProgress.findMany({
              where: { userId: resolvedId, completedAt: { not: null } },
              include: { lesson: { select: { id: true, title: true, moduleId: true } } },
              orderBy: { updatedAt: 'desc' },
              take: 100,
            })
          : Promise.resolve([] as any[]),
        isTeacher
          ? this.prisma.classNote.findMany({ where: { teacherId: resolvedId }, orderBy: { createdAt: 'desc' }, take: 50 })
          : Promise.resolve([] as any[]),
        isStudent
          ? this.prisma.classNote.findMany({
              // Notas de clase (classId) Y notas a nivel estudiante (studentId
              // sin clase) — antes solo se traían las de clase y el admin no
              // veía las notas generales del profe.
              where: { OR: [{ studentId: resolvedId }, { class: { studentId: resolvedId } }] },
              orderBy: { createdAt: 'desc' },
              take: 50,
              include: { teacher: { select: { id: true, fullName: true } } },
            })
          : Promise.resolve([] as any[]),
        isTeacher
          ? this.prisma.user.findMany({
              where: { assignedTeacherId: resolvedId, deletedAt: null },
              select: { id: true, fullName: true, email: true, englishLevel: true, disabledAt: true },
            })
          : Promise.resolve([] as any[]),
      ])

    // Totales de clases por estado (todas, no solo las 50 listadas):
    // estudiante → las suyas; profesor → todas las de sus estudiantes.
    const totalsWhere = isStudent
      ? { studentId: resolvedId }
      : isTeacher
        ? { teacherId: resolvedId }
        : null
    const classTotals: Record<string, number> = {}
    if (totalsWhere) {
      const grouped = await this.prisma.class.groupBy({ by: ['status'], where: totalsWhere, _count: true })
      for (const g of grouped) classTotals[g.status] = g._count
    }

    return {
      user,
      payments,
      classes: isStudent ? classesAsStudent : classesAsTeacher,
      classTotals,
      surveys, // sólo admin las verá — el guard ya bloquea profesores
      progress,
      notes: isStudent ? notesAboutStudent : notesByTeacher,
      assignedStudents,
    }
  }

  async updateUser(
    id: string,
    data: {
      fullName?: string
      phone?: string
      /**
       * Cambiar el correo. Hace falta de verdad: si alguien pierde el acceso a
       * su buzón no puede establecer contraseña ni recuperarla, y la cuenta
       * queda muerta. Después de cambiarlo, "Resetear clave" ya manda el enlace
       * al nuevo, porque lee el correo del registro.
       */
      email?: string
      role?: 'student' | 'teacher' | 'admin'
      /** Roles adicionales: así un admin puede además dar clases. */
      extraRoles?: AppRole[]
      englishLevel?: 'beginner' | 'intermediate' | 'advanced' | null
      /** Minutos por clase del estudiante; null = estándar (50). */
      classDurationMin?: number | null
      /** Zona IANA del estudiante ("America/Los_Angeles"); null la borra. */
      timezone?: string | null
    },
  ) {
    const resolvedId = await this.resolveExistingUserId(id)
    if (data.classDurationMin !== undefined && data.classDurationMin !== null) {
      const dur = data.classDurationMin
      if (!Number.isInteger(dur) || dur < 25 || dur > 180) {
        throw new BadRequestException('La duración debe ser un entero entre 25 y 180 minutos')
      }
    }
    if (data.timezone && !esZonaValida(data.timezone)) {
      throw new BadRequestException(`Zona horaria desconocida: ${data.timezone}`)
    }
    const patch: Prisma.UserUpdateInput = { ...(data as any) }
    if (data.email !== undefined) {
      const email = normalizarEmail(data.email)
      if (!email || !email.includes('@')) throw new BadRequestException('Correo inválido')
      // El correo es único: sin este aviso saldría un error crudo de la base.
      // Se busca incluyendo eliminados, porque una cuenta oculta sigue
      // ocupando la dirección.
      const ocupado = await this.prisma.user.findUnique({
        where: { email },
        select: { id: true, fullName: true, deletedAt: true },
      })
      if (ocupado && ocupado.id !== resolvedId) {
        throw new BadRequestException(
          `Ese correo ya lo usa ${ocupado.fullName}${ocupado.deletedAt ? ' (cuenta eliminada)' : ''}. ` +
            'Cámbialo en esa cuenta primero o usa otra dirección.',
        )
      }
      patch.email = email
    }
    if (data.extraRoles) {
      const current = await this.prisma.user.findUniqueOrThrow({
        where: { id: resolvedId },
        select: { role: true },
      })
      // El rol principal no se repite en los extras: `rolesOf()` lo suma solo.
      const role = data.role ?? current.role
      patch.extraRoles = { set: [...new Set(data.extraRoles)].filter((r) => r !== role) }
    }
    // Si cambia la duración, las clases futuras se re-estiran — pero ANTES se
    // valida que ninguna quede solapada con otra clase del profesor o del
    // estudiante (una clase de 75 min invade la hora siguiente). Sin este
    // chequeo quedaban doble-reservas en la base y la generación semanal
    // dejaba de crear la clase del otro estudiante en silencio.
    if (data.classDurationMin !== undefined) {
      const durMs = (data.classDurationMin ?? 50) * 60 * 1000
      const future = await this.prisma.class.findMany({
        where: {
          studentId: resolvedId,
          status: { in: ['scheduled', 'rescheduled'] },
          startsAt: { gte: new Date() },
        },
        select: { id: true, startsAt: true, teacherId: true },
      })
      for (const f of future) {
        const newEnd = new Date(f.startsAt.getTime() + durMs)
        const clash = await this.prisma.class.findFirst({
          where: {
            id: { not: f.id },
            status: { in: ['scheduled', 'rescheduled'] },
            startsAt: { lt: newEnd },
            endsAt: { gt: f.startsAt },
            OR: [
              ...(f.teacherId ? [{ teacherId: f.teacherId }] : []),
              { studentId: resolvedId },
            ],
          },
          select: { id: true, startsAt: true, studentId: true },
        })
        if (clash) {
          const cuando = new Date(f.startsAt.getTime() - 5 * 60 * 60 * 1000)
            .toISOString().slice(0, 16).replace('T', ' ')
          throw new BadRequestException(
            `Con ${data.classDurationMin ?? 50} min, la clase del ${cuando} (hora Bogotá) quedaría cruzada con otra clase del profesor o del estudiante. Ajusta primero la agenda y vuelve a intentar.`,
          )
        }
      }
      const updated = await this.prisma.user.update({ where: { id: resolvedId }, data: patch })
      for (const f of future) {
        await this.prisma.class.update({
          where: { id: f.id },
          data: { endsAt: new Date(f.startsAt.getTime() + durMs) },
        })
      }
      return updated
    }
    return this.prisma.user.update({ where: { id: resolvedId }, data: patch })
  }

  /**
   * Banear / reactivar. Al deshabilitar se LIBERA el horario, igual que al
   * cancelar el plan o eliminar: el botón promete que pierde todo acceso de
   * inmediato, y un alumno sin acceso no puede seguir reservando la hora del
   * profesor. Para un parón temporal que conserve el horario está "Congelar
   * plan". Al reactivar no se recrea nada: el horario se le vuelve a asignar
   * desde la ficha.
   */
  async setUserStatus(id: string, disabled: boolean) {
    const resolvedId = await this.resolveExistingUserId(id)
    if (disabled) await this.liberarHorario(resolvedId)
    return this.prisma.user.update({
      where: { id: resolvedId },
      data: { disabledAt: disabled ? new Date() : null },
    })
  }

  /**
   * Oculta a un usuario del CRM y, si es estudiante, LIBERA su horario.
   *
   * Antes esto solo escribía dos fechas. La franja seguía viva y, como
   * `ScheduleSlot` tiene único [teacherId, weekday, hour], reservaba esa hora
   * del profesor PARA SIEMPRE: al admin le decía que el profe estaba ocupado
   * con una estudiante que ella misma había eliminado, y no había forma de
   * soltarla desde ninguna pantalla. Sus clases futuras seguían pintadas en la
   * agenda del profe por el mismo motivo.
   */
  async softDeleteUser(id: string) {
    const resolvedId = await this.resolveExistingUserId(id)
    const liberado = await this.liberarHorario(resolvedId)
    const user = await this.prisma.user.update({
      where: { id: resolvedId },
      data: { deletedAt: new Date(), disabledAt: new Date() },
    })
    this.log.log(
      `Usuario eliminado: ${user.email} franjasLiberadas=${liberado.franjas} clasesQuitadas=${liberado.clases}`,
    )
    return { ...user, ...liberado }
  }

  /**
   * Suelta la franja del estudiante y le quita las clases futuras de la agenda
   * del profesor. Es el reverso de `reactivarHorario`.
   *
   * Las clases futuras se BORRAN, no se cancelan. Cancelarlas no serviría: el
   * calendario del profe pinta las canceladas en gris y no las filtra
   * (`teacher.calendar.tsx`), así que el alumno seguiría ahí ocupando el hueco
   * visualmente. Es además lo que ya hace `pauseSubscription`, cuyo texto
   * promete exactamente esto.
   *
   * Las clases PASADAS no se tocan nunca: sostienen la nómina del profesor que
   * sí las dio.
   */
  private async liberarHorario(userId: string): Promise<{ franjas: number; clases: number }> {
    const clases = await this.prisma.class.deleteMany({
      where: {
        studentId: userId,
        status: { in: ['scheduled', 'rescheduled', 'pending_reschedule'] },
        startsAt: { gte: new Date() },
      },
    })
    const franjas = await this.prisma.scheduleSlot.deleteMany({ where: { studentId: userId } })
    return { franjas: franjas.count, clases: clases.count }
  }

  /**
   * Genera token de reset, lo persiste en `password_resets` y devuelve el link
   * para que el caller (o un job) envíe el email vía Resend.
   *
   * El plazo depende de a quién se le manda: si el usuario nunca configuró
   * contraseña esto es en la práctica un reenvío de su invitación y vale 7
   * días; si ya tiene contraseña es un restablecimiento y vale 24 h.
   */
  async resetUserPassword(id: string) {
    const resolvedId = await this.resolveExistingUserId(id)
    const user = await this.prisma.user.findUnique({ where: { id: resolvedId } })
    const token = randomBytes(32).toString('hex')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const ttlMs = resetTtlMs(!!user?.passwordHash, ADMIN_RESET_TTL_MS)
    const expiresAt = new Date(Date.now() + ttlMs)
    await this.prisma.passwordReset.create({ data: { userId: resolvedId, tokenHash, expiresAt } })
    const link = `${env.PUBLIC_SITE_URL}/reset-password?token=${token}`
    if (user) {
      await this.notificationsSvc.enqueue({
        userId: user.id,
        toEmail: user.email,
        template: 'password_reset',
        subject: 'Restablece tu contraseña',
        dedupeKey: `pwreset:${user.id}:${token.slice(0, 12)}`,
        vars: { link, expiryLabel: ttlLabel(ttlMs) },
        type: 'system',
      })
    }
    return { ok: true, link, expiresAt }
  }

  // ────────────────────────────────────────────────────────────────────────
  // CMS · módulos, lecciones, adjuntos
  // ────────────────────────────────────────────────────────────────────────

  async saveModule(input: {
    id?: string
    level: 'beginner' | 'intermediate' | 'advanced'
    title: string
    summary?: string
    position?: number
    /** Unidad dentro del nivel. Sin esto, todo lo creado desde el admin caía
     *  en el grupo "sin unidad" mientras el contenido sembrado sí se agrupaba. */
    unit?: number | null
  }) {
    const id = input.id ?? randomUUID()
    const existing = await this.prisma.module.findUnique({ where: { id } })
    if (existing) {
      return this.prisma.module.update({
        where: { id },
        data: {
          title: input.title ?? existing.title,
          description: input.summary ?? existing.description,
          level: (input.level ?? existing.level) as any,
          position: input.position ?? existing.position,
          unit: input.unit !== undefined ? input.unit : existing.unit,
        },
      })
    }
    const last = await this.prisma.module.findFirst({ where: { level: input.level as any }, orderBy: { position: 'desc' } })
    return this.prisma.module.create({
      data: {
        id,
        title: input.title,
        description: input.summary ?? '',
        level: input.level as any,
        position: input.position ?? (last ? last.position + 1 : 1),
        unit: input.unit ?? null,
      },
    })
  }

  async deleteModule(id: string) {
    await this.prisma.module.delete({ where: { id } })
    return { ok: true }
  }

  // ────────────────────────────────────────────────────────────────────────
  // CMS · material extra para profesores
  // ────────────────────────────────────────────────────────────────────────

  /** Listado del admin: incluye los despublicados, pero nunca el HTML. */
  async listTeacherResources() {
    return this.prisma.teacherResource.findMany({
      orderBy: [{ level: 'asc' }, { category: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        title: true,
        description: true,
        objective: true,
        category: true,
        level: true,
        position: true,
        published: true,
        updatedAt: true,
      },
    })
  }

  async getTeacherResource(id: string) {
    const r = await this.prisma.teacherResource.findUnique({ where: { id } })
    if (!r) throw new NotFoundException('Material no encontrado')
    return r
  }

  async saveTeacherResource(
    input: {
      id?: string
      title?: string
      description?: string | null
      category?: string | null
      objective?: string | null
      level?: 'beginner' | 'intermediate' | 'advanced' | null
      contentHtml?: string
      position?: number
      published?: boolean
    },
    adminId?: string,
  ) {
    const id = input.id ?? randomUUID()
    const existing = await this.prisma.teacherResource.findUnique({ where: { id } })

    // Omitir un campo lo CONSERVA; para vaciarlo hay que mandarlo en null o en
    // blanco. Sin esto, el botón de publicar/ocultar —que manda sólo
    // `{ published }`— se estrellaba con "El título es obligatorio".
    const texto = (nuevo: string | null | undefined, previo: string | null) =>
      nuevo === undefined ? previo : (nuevo?.trim() || null)

    const title = input.title !== undefined ? input.title.trim() : (existing?.title ?? '')
    if (!title) throw new BadRequestException('El título es obligatorio')
    if (!existing && !input.contentHtml?.trim()) {
      throw new BadRequestException('Falta el contenido HTML del material')
    }
    const data = {
      title,
      description: texto(input.description, existing?.description ?? null),
      category: texto(input.category, existing?.category ?? null),
      objective: texto(input.objective, existing?.objective ?? null),
      // Omitirlo conserva lo que había; mandarlo en null lo pone en "todos los
      // niveles", que es el valor por defecto.
      level: (input.level !== undefined ? input.level : existing?.level) ?? null,
      contentHtml: input.contentHtml ?? existing?.contentHtml ?? '',
      position: input.position ?? existing?.position ?? 0,
      published: input.published ?? existing?.published ?? true,
    }
    if (existing) return this.prisma.teacherResource.update({ where: { id }, data })
    return this.prisma.teacherResource.create({ data: { id, ...data, createdById: adminId ?? null } })
  }

  async deleteTeacherResource(id: string) {
    await this.prisma.teacherResource.delete({ where: { id } })
    return { ok: true }
  }

  async saveLesson(input: any) {
    const id = input.id ?? randomUUID()
    const existing = await this.prisma.lesson.findUnique({ where: { id } })
    const contentHtml = input.contentHtml ?? existing?.contentHtml
    // Los slides se recuentan en cada guardado: son el denominador de la barra
    // de avance que ve el profe, y una lección creada o editada ahí nunca pasa
    // por la sincronización del repositorio.
    const slides = slidesDeHtml(contentHtml)
    const data = {
      title: input.title ?? existing?.title,
      kind: input.kind ?? existing?.kind ?? 'video',
      durationMin: input.durationMin ?? existing?.durationMin ?? 15,
      videoUrl: input.videoUrl ?? existing?.videoUrl,
      pdfUrl: input.pdfUrl ?? existing?.pdfUrl,
      slidesUrl: input.slidesUrl ?? existing?.slidesUrl,
      contentHtml,
      ...(slides ? { slideCount: slides.total, slideRefs: slides.refs as any } : {}),
      notes: input.notes ?? existing?.notes,
      // Compuerta: bloquea todo lo que va después hasta completarla.
      isCheckpoint: input.isCheckpoint ?? existing?.isCheckpoint ?? false,
      ...(input.position != null ? { position: Number(input.position) } : {}),
    }
    if (existing) {
      return this.prisma.lesson.update({ where: { id }, data: data as any })
    }
    if (!input.moduleId) throw new Error('moduleId required')
    const last = await this.prisma.lesson.findFirst({ where: { moduleId: input.moduleId }, orderBy: { position: 'desc' } })
    return this.prisma.lesson.create({
      data: {
        id,
        moduleId: input.moduleId,
        position: input.position ?? (last ? last.position + 1 : 1),
        ...data,
      } as any,
    })
  }

  /**
   * Reordena las lecciones de un módulo según el orden recibido. Sirve para
   * mover un checkpoint entre lecciones (p. ej. dejarlo tras la 2ª).
   */
  async reorderLessons(moduleId: string, lessonIds: string[]) {
    const lessons = await this.prisma.lesson.findMany({
      where: { moduleId },
      select: { id: true },
    })
    const validos = new Set(lessons.map((l) => l.id))
    const orden = lessonIds.filter((id) => validos.has(id))
    if (orden.length !== lessons.length) {
      throw new BadRequestException('La lista debe incluir todas las lecciones del módulo')
    }
    await this.prisma.$transaction(
      orden.map((id, i) =>
        this.prisma.lesson.update({ where: { id }, data: { position: i + 1 } }),
      ),
    )
    return { ok: true, orden }
  }

  async deleteLesson(id: string) {
    await this.prisma.lesson.delete({ where: { id } })
    return { ok: true }
  }

  // ─── CMS · checkpoints (exámenes) ─────────────────────────────────────
  async saveCheckpoint(input: {
    id?: string
    moduleId?: string
    fromLevel?: 'beginner' | 'intermediate' | 'advanced'
    toLevel?: 'beginner' | 'intermediate' | 'advanced'
    passingScore?: number
    questions?: unknown
    settings?: unknown
  }) {
    const id = input.id ?? randomUUID()
    const existing = await this.prisma.checkpoint.findUnique({ where: { id } })
    const moduleId = input.moduleId ?? existing?.moduleId
    if (!moduleId) throw new Error('moduleId required')
    // Validación por tipo de pregunta (checkpoints v2).
    if (Array.isArray(input.questions)) {
      for (let i = 0; i < input.questions.length; i++) {
        const err = validateQuestion(input.questions[i], i)
        if (err) throw new BadRequestException(err)
      }
    }
    const data = {
      moduleId,
      fromLevel: (input.fromLevel ?? existing?.fromLevel) as any,
      toLevel: (input.toLevel ?? existing?.toLevel) as any,
      passingScore: input.passingScore ?? existing?.passingScore ?? 70,
      questions: (input.questions ?? existing?.questions ?? []) as any,
      settings: (input.settings ?? (existing as any)?.settings ?? {}) as any,
    }
    if (existing) return this.prisma.checkpoint.update({ where: { id }, data })
    return this.prisma.checkpoint.create({ data: { id, ...data } })
  }

  async deleteCheckpoint(id: string) {
    await this.prisma.checkpoint.delete({ where: { id } })
    return { ok: true }
  }

  // ─── CRM · estudiantes en riesgo ──────────────────────────────────────
  /**
   * Segmenta estudiantes con señales de riesgo de churn para seguimiento del
   * equipo: suscripción con problemas, sin clases recientes, o aprendizaje
   * inactivo. Devuelve razones + score (nº de señales) ordenado desc.
   */
  async atRiskStudents() {
    const DAY = 86400000
    const now = Date.now()
    const NO_CLASS_DAYS = 14
    const NO_LEARN_DAYS = 21

    const [students, subs, classes, progress] = await Promise.all([
      this.prisma.user.findMany({
        where: { role: 'student', deletedAt: null },
        select: { id: true, fullName: true, email: true, assignedTeacherId: true, createdAt: true },
      }),
      this.prisma.subscription.findMany({
        select: { userId: true, status: true, currentPeriodEnd: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.class.findMany({
        where: { status: 'validated' },
        select: { studentId: true, validatedAt: true, startsAt: true },
        orderBy: { startsAt: 'desc' },
      }),
      this.prisma.lessonProgress.findMany({
        where: { completedAt: { not: null } },
        select: { userId: true, updatedAt: true },
        orderBy: { updatedAt: 'desc' },
      }),
    ])

    const latestSub = new Map<string, { status: string; currentPeriodEnd: Date | null }>()
    for (const s2 of subs) if (!latestSub.has(s2.userId)) latestSub.set(s2.userId, s2)
    const lastClass = new Map<string, Date>()
    for (const c of classes) {
      const d = c.validatedAt ?? c.startsAt
      if (d && !lastClass.has(c.studentId)) lastClass.set(c.studentId, d)
    }
    const lastLearn = new Map<string, Date>()
    for (const pr of progress) if (!lastLearn.has(pr.userId)) lastLearn.set(pr.userId, pr.updatedAt)

    const rows = students.map((st) => {
      const reasons: string[] = []
      const sub = latestSub.get(st.id)
      if (!sub) reasons.push('Sin suscripción')
      else if (['past_due', 'canceled', 'expired'].includes(sub.status)) reasons.push(`Suscripción ${sub.status}`)

      const lc = lastClass.get(st.id)
      const daysSinceClass = lc ? Math.floor((now - lc.getTime()) / DAY) : null
      const daysSinceSignup = Math.floor((now - st.createdAt.getTime()) / DAY)
      if (!lc && daysSinceSignup > 7) reasons.push('Nunca ha tomado clase')
      else if (daysSinceClass !== null && daysSinceClass >= NO_CLASS_DAYS) reasons.push(`Sin clases hace ${daysSinceClass}d`)

      const ll = lastLearn.get(st.id)
      const daysSinceLearn = ll ? Math.floor((now - ll.getTime()) / DAY) : null
      if (daysSinceLearn === null && daysSinceSignup > 7) reasons.push('Sin avance de aprendizaje')
      else if (daysSinceLearn !== null && daysSinceLearn >= NO_LEARN_DAYS) reasons.push('Aprendizaje inactivo')

      return {
        id: st.id,
        fullName: st.fullName,
        email: st.email,
        assignedTeacherId: st.assignedTeacherId,
        subscriptionStatus: sub?.status ?? null,
        lastClassAt: lc ?? null,
        daysSinceClass,
        reasons,
        risk: reasons.length,
      }
    })

    return rows.filter((r) => r.risk > 0).sort((a, b) => b.risk - a.risk)
  }

  // ─── Planes (precios configurables) ──────────────────────────────────
  listPlans() {
    return this.prisma.plan.findMany({ orderBy: { daysPerWeek: 'asc' } })
  }

  // ─── Ajustes de contacto (WhatsApp) ──────────────────────────────────
  async contactSettings() {
    const rows = await this.prisma.appSetting.findMany({
      where: { key: { in: ['contact.whatsappNumber', 'contact.whatsappMessage'] } },
    })
    const map = new Map(rows.map((r) => [r.key, r.value as any]))
    const read = (k: string, d: string) => {
      const v = map.get(k)
      if (v && typeof v === 'object' && 'value' in v) return String((v as any).value)
      return v == null ? d : String(v)
    }
    return {
      whatsappNumber: read('contact.whatsappNumber', '573000000000'),
      whatsappMessage: read('contact.whatsappMessage', 'Hola, quiero más información de FreaknEnglish'),
    }
  }

  async updateContactSettings(body: { whatsappNumber?: string; whatsappMessage?: string }) {
    const set = (key: string, value: string) =>
      this.prisma.appSetting.upsert({ where: { key }, update: { value: value as any }, create: { key, value: value as any } })
    if (body.whatsappNumber !== undefined) await set('contact.whatsappNumber', String(body.whatsappNumber).replace(/[^0-9]/g, ''))
    if (body.whatsappMessage !== undefined) await set('contact.whatsappMessage', String(body.whatsappMessage))
    return this.contactSettings()
  }

  // ─── Contenido del sitio público (home) ──────────────────────────────
  /**
   * Contenido editable de la home: media (imágenes/videos por slot, URLs de
   * MinIO), FAQs, documentos legales y redes sociales. El storefront tiene
   * defaults quemados y hace merge con esto — si la API se cae, la home
   * sigue funcionando con los defaults/último cache.
   */
  /** URL actual del objeto de un slot de media, o null si no se configuró. */
  async siteMediaUrl(slot: string): Promise<string | null> {
    const { media } = await this.siteContent()
    const url = (media as Record<string, unknown>)[slot]
    if (typeof url !== 'string' || !url.trim()) return null
    // Bucket privado: directo a la URL firmada (sin pasar por /files → otro 302).
    return this.storage.readUrl(url)
  }

  async siteContent() {
    const row = await this.prisma.appSetting
      .findUnique({ where: { key: 'site.content' } })
      .catch(() => null)
    const v = (row?.value as any) ?? {}
    return {
      media: v.media && typeof v.media === 'object' ? v.media : {},
      faqs: Array.isArray(v.faqs) ? v.faqs : null,
      legal: v.legal && typeof v.legal === 'object' ? v.legal : {},
      social: v.social && typeof v.social === 'object' ? v.social : {},
      // Nombre y rol de cada testimonio, por slot de imagen. Vacío = se usan
      // los que vienen quemados en el bundle de la home.
      testimonials: v.testimonials && typeof v.testimonials === 'object' ? v.testimonials : {},
    }
  }

  async updateSiteContent(patch: {
    media?: Record<string, string | null>
    faqs?: Array<{ q: string; a: string }> | null
    legal?: Record<string, string | null>
    social?: Record<string, string | null>
    /** slot de imagen → { name, role }. Sin entrada se usa el texto por defecto. */
    testimonials?: Record<string, { name?: string; role?: string } | null>
  }) {
    const current = await this.siteContent()
    const mergeMap = (base: Record<string, string>, p?: Record<string, string | null>) => {
      const out: Record<string, string> = { ...base }
      for (const [k, val] of Object.entries(p ?? {})) {
        if (val === null || val === '') delete out[k]
        else out[k] = String(val)
      }
      return out
    }
    // Los testimonios se mezclan por slot: mandar solo el que cambió no borra
    // los demás, y un campo vacío vuelve al texto por defecto de la home.
    const testimonials: Record<string, { name?: string; role?: string }> = {
      ...((current as any).testimonials ?? {}),
    }
    for (const [slot, val] of Object.entries(patch.testimonials ?? {})) {
      const name = val?.name?.trim()
      const role = val?.role?.trim()
      if (!name && !role) delete testimonials[slot]
      else testimonials[slot] = { ...(name ? { name } : {}), ...(role ? { role } : {}) }
    }
    const next = {
      media: mergeMap(current.media, patch.media),
      faqs: patch.faqs !== undefined ? patch.faqs : current.faqs,
      legal: mergeMap(current.legal, patch.legal),
      social: mergeMap(current.social, patch.social),
      testimonials,
    }
    await this.prisma.appSetting.upsert({
      where: { key: 'site.content' },
      update: { value: next as any },
      create: { key: 'site.content', value: next as any },
    })
    return next
  }

  async updatePlan(
    id: string,
    body: { name?: string; daysPerWeek?: number; priceUsd?: number; priceCop?: number; isActive?: boolean; features?: unknown },
  ) {
    const data: any = {}
    for (const k of ['name', 'daysPerWeek', 'priceUsd', 'priceCop', 'isActive'] as const) {
      if (body[k] !== undefined) data[k] = body[k]
    }
    if (body.features !== undefined) data.features = body.features as any
    return this.prisma.plan.update({ where: { id }, data })
  }

  signUpload(body: { filename: string; contentType?: string; lessonId?: string; siteSlot?: string }) {
    // `siteSlot`: asset del sitio con clave estable (site/<slot>) — re-subir
    // reemplaza el objeto y la URL pública no cambia.
    if (body.siteSlot) {
      const slot = body.siteSlot.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
      return this.storage.signUpload({
        filename: body.filename,
        contentType: body.contentType,
        fixedKey: `site/${slot}`,
      })
    }
    return this.storage.signUpload({
      filename: body.filename,
      contentType: body.contentType,
      prefix: body.lessonId ? `lessons/${body.lessonId}` : 'cms/uploads',
    })
  }

  // ─── Explorador de storage (módulo Storage del admin) ─────────────────

  /** Lista el bucket. `prefix` filtra por carpeta ("audio/", "site/"…). */
  storageList(opts: { prefix?: string; cursor?: string }) {
    return this.storage.list(opts)
  }

  /**
   * Firma una subida al explorador. A diferencia de `signUpload`, aquí el
   * admin elige carpeta y nombre: el archivo queda en una ruta predecible
   * porque la URL se va a pegar a mano en otros lados (audios, por ejemplo).
   */
  storageSignUpload(body: { filename: string; contentType?: string; folder?: string }) {
    const carpeta = (body.folder ?? 'media').toLowerCase().replace(/[^a-z0-9/_-]+/g, '-')
    const nombre = body.filename.replace(/[^a-zA-Z0-9._-]+/g, '_')
    return this.storage.signUpload({
      filename: body.filename,
      contentType: body.contentType,
      // Clave exacta: sin uuid, para que la URL sea legible y estable. Si el
      // nombre se repite, se reemplaza el archivo (el admin ve el listado y
      // decide) — igual que reemplazar un asset del sitio.
      fixedKey: `${carpeta.replace(/^\/+|\/+$/g, '')}/${nombre}`,
    })
  }

  async storageRename(from: string, to: string) {
    return this.storage.rename(from, to)
  }

  async storageDelete(keys: string[]) {
    const eliminados = await this.storage.deleteMany(keys)
    return { ok: true, eliminados }
  }

  attachLessonFile(
    lessonId: string,
    body: { name: string; storageKey: string; url: string; contentType?: string; sizeBytes?: number },
  ) {
    return this.prisma.lessonAttachment.create({
      data: {
        lessonId,
        name: body.name,
        storageKey: body.storageKey,
        url: body.url,
        contentType: body.contentType,
        sizeBytes: body.sizeBytes,
      },
    })
  }

  async deleteAttachment(id: string) {
    const att = await this.prisma.lessonAttachment.findUnique({ where: { id } })
    if (!att) return { ok: true }
    await this.storage.delete(att.storageKey)
    await this.prisma.lessonAttachment.delete({ where: { id } })
    return { ok: true }
  }

  // ─── Cleanup / reset de datos de prueba (solo admin) ────────────────

  /** Conteos actuales para que el admin vea qué borraría. */
  async cleanupPreview() {
    const [students, teachers, subscriptions, classes, payments, notifications, boards, surveys, payrollRuns, slots] =
      await Promise.all([
        this.prisma.user.count({ where: { role: 'student' } }),
        this.prisma.user.count({ where: IS_TEACHER }),
        this.prisma.subscription.count(),
        this.prisma.class.count(),
        this.prisma.paymentIntent.count(),
        this.prisma.notification.count(),
        this.prisma.board.count(),
        this.prisma.satisfactionSurvey.count(),
        this.prisma.payrollRun.count(),
        this.prisma.scheduleSlot.count(),
      ])
    return { students, teachers, subscriptions, classes, payments, notifications, boards, surveys, payrollRuns, slots }
  }

  /**
   * Reset selectivo para pruebas en prod. `targets` define qué borrar.
   * Reglas duras: jamás borra usuarios admin (ni el que ejecuta), y borra
   * en orden de dependencias (FKs sin cascade: impersonation_logs).
   */
  async cleanup(adminId: string, targets: string[]) {
    const valid = new Set([
      'students', 'teachers', 'subscriptions', 'schedule', 'classes',
      'payments', 'notifications', 'boards', 'surveys', 'payroll',
    ])
    const chosen = (targets ?? []).filter((t) => valid.has(t))
    if (chosen.length === 0) throw new BadRequestException('Nada para borrar: targets vacío o inválido')
    this.log.warn(`[cleanup] admin=${adminId} targets=${chosen.join(',')}`)

    const deleted: Record<string, number> = {}

    const wipeUsers = async (role: 'student' | 'teacher') => {
      const users = await this.prisma.user.findMany({
        where: { role, id: { not: adminId } },
        select: { id: true },
      })
      const ids = users.map((u) => u.id)
      if (ids.length === 0) return 0
      // FKs sin cascade primero.
      await this.prisma.impersonationLog.deleteMany({
        where: { OR: [{ adminId: { in: ids } }, { targetId: { in: ids } }] },
      })
      // PaymentIntents quedan con userId=null (SetNull) — histórico contable.
      const r = await this.prisma.user.deleteMany({ where: { id: { in: ids } } })
      return r.count
    }

    // Orden: dependientes → usuarios.
    if (chosen.includes('notifications')) {
      deleted.notifications = (await this.prisma.notification.deleteMany()).count
    }
    if (chosen.includes('surveys')) {
      deleted.surveys = (await this.prisma.satisfactionSurvey.deleteMany()).count
    }
    if (chosen.includes('boards')) {
      deleted.boards = (await this.prisma.board.deleteMany()).count
    }
    if (chosen.includes('payroll')) {
      deleted.payrollRuns = (await this.prisma.payrollRun.deleteMany()).count
    }
    if (chosen.includes('classes')) {
      await this.prisma.classNote.deleteMany()
      deleted.classes = (await this.prisma.class.deleteMany()).count
    }
    if (chosen.includes('schedule')) {
      deleted.scheduleSlots = (await this.prisma.scheduleSlot.deleteMany()).count
      await this.prisma.user.updateMany({
        where: { role: 'student' },
        data: { schedulePreferences: Prisma.DbNull, scheduleAssignmentStatus: null, assignedTeacherId: null },
      })
    }
    if (chosen.includes('payments')) {
      await this.prisma.paymentEvent.deleteMany()
      deleted.payments = (await this.prisma.paymentIntent.deleteMany()).count
    }
    if (chosen.includes('subscriptions')) {
      deleted.subscriptions = (await this.prisma.subscription.deleteMany()).count
    }
    if (chosen.includes('students')) {
      deleted.students = await wipeUsers('student')
    }
    if (chosen.includes('teachers')) {
      deleted.teachers = await wipeUsers('teacher')
    }

    this.log.warn(`[cleanup] resultado: ${JSON.stringify(deleted)}`)
    return { ok: true, deleted }
  }

  // ─── Carritos abandonados / remarketing ─────────────────────────────

  /**
   * Dos poblaciones de venta perdida:
   *  1. `carts`: paymentIntents PENDING (checkout iniciado, pago sin aprobar)
   *     de emails que nunca han pagado.
   *  2. `registered`: usuarios student registrados sin suscripción y sin
   *     ningún pago aprobado (se registró y nunca compró).
   * Cada fila incluye si ya se le envió recordatorio (automático o manual).
   */
  async abandonedCarts() {
    const approvedEmails = new Set(
      (
        await this.prisma.paymentIntent.findMany({
          where: { status: 'APPROVED' },
          select: { customerEmail: true },
        })
      ).map((i) => i.customerEmail.toLowerCase()),
    )

    const intents = await this.prisma.paymentIntent.findMany({
      where: { status: 'PENDING', customerEmail: { not: '' } },
      include: { plan: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    })
    // Un carrito por email (el más reciente), excluyendo quien ya pagó.
    const seen = new Set<string>()
    const carts: any[] = []
    for (const i of intents) {
      const email = i.customerEmail.toLowerCase()
      if (approvedEmails.has(email) || seen.has(email)) continue
      seen.add(email)
      carts.push(i)
    }

    const registered = await this.prisma.user.findMany({
      where: {
        role: 'student',
        deletedAt: null,
        disabledAt: null,
        subscription: null,
        paymentIntents: { none: { status: 'APPROVED' } },
      },
      select: { id: true, email: true, fullName: true, phone: true, createdAt: true, lastLoginAt: true },
      orderBy: { createdAt: 'desc' },
      take: 300,
    })
    // Si además dejó un checkout PENDING ya está en `carts`; no duplicar.
    const registeredFiltered = registered.filter((u) => !seen.has(u.email.toLowerCase()))

    // Estado de recordatorios enviados (automático `cart:<id>` o manual).
    const reminders = await this.prisma.notification.findMany({
      where: { template: { in: ['abandoned_cart', 'signup_nudge'] } },
      select: { toEmail: true, status: true, sentAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    })
    const lastReminder = new Map<string, { status: string; at: Date }>()
    for (const r of reminders) {
      const k = r.toEmail.toLowerCase()
      if (!lastReminder.has(k)) lastReminder.set(k, { status: r.status, at: r.sentAt ?? r.createdAt })
    }

    return {
      carts: carts.map((c) => ({
        intentId: c.id,
        email: c.customerEmail,
        fullName: c.customerName,
        phone: c.customerPhone,
        planName: c.plan?.name ?? c.planId,
        amountInCents: c.amountInCents,
        currency: c.currency,
        createdAt: c.createdAt,
        userId: c.userId,
        reminder: lastReminder.get(c.customerEmail.toLowerCase()) ?? null,
      })),
      registered: registeredFiltered.map((u) => ({
        userId: u.id,
        email: u.email,
        fullName: u.fullName,
        phone: u.phone,
        createdAt: u.createdAt,
        lastLoginAt: u.lastLoginAt,
        reminder: lastReminder.get(u.email.toLowerCase()) ?? null,
      })),
    }
  }

  /** Envía (o reenvía) el recordatorio manualmente desde el admin. */
  async sendCartReminder(body: { intentId?: string; userId?: string }) {
    const stamp = new Date().toISOString().slice(0, 10)
    if (body.intentId) {
      const intent = await this.prisma.paymentIntent.findUnique({
        where: { id: body.intentId },
        include: { plan: { select: { name: true } } },
      })
      if (!intent) throw new NotFoundException('Intent no encontrado')
      return this.notificationsSvc.enqueue({
        userId: intent.userId ?? undefined,
        toEmail: intent.customerEmail,
        template: 'abandoned_cart',
        subject: 'Tu cupo sigue disponible 💛',
        dedupeKey: `cart:manual:${intent.id}:${stamp}`,
        vars: { planName: intent.plan?.name ?? 'tu plan', fullName: intent.customerName?.split(' ')[0] },
      })
    }
    if (body.userId) {
      const user = await this.prisma.user.findUnique({ where: { id: body.userId } })
      if (!user) throw new NotFoundException('Usuario no encontrado')
      return this.notificationsSvc.enqueue({
        userId: user.id,
        toEmail: user.email,
        template: 'signup_nudge',
        subject: 'Tu inglés te está esperando 💛',
        dedupeKey: `nudge:manual:${user.id}:${stamp}`,
        vars: { fullName: user.fullName?.split(' ')[0] },
      })
    }
    throw new BadRequestException('intentId o userId requerido')
  }
}

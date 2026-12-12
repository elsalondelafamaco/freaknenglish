import { Injectable, ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { NotificationsService } from '../notifications/notifications.service'
import { SlotsService, availabilityCovers } from '../scheduling/slots.service'
import { assertDentroDeLaVentana } from '../scheduling/class-window'
import { assertSinCruce } from '../scheduling/class-clash'
import { LearningService } from '../learning/learning.service'
import { StorageService } from '../storage/storage.service'
import { claseEnCongelamiento } from '../../common/congelamiento'

@Injectable()
export class TeachersService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private slots: SlotsService,
    private learning: LearningService,
    private storage: StorageService,
  ) {}

  /**
   * El profe solo opera sobre SUS estudiantes actuales; el admin sobre todos.
   *
   * Antes bastaba con tener UNA clase histórica con él, de cualquier tipo —valía
   * una cancelada— y no caducaba nunca. Como este guard gobierna trece endpoints,
   * muchos de escritura, un profesor que tuvo a un alumno hace meses conservaba
   * para siempre el poder de escribirle notas y reportes, mandarle material,
   * desbloquearle checkpoints, cambiarle el link de clase e incluso borrar el
   * material que hubiera subido su profesor nuevo.
   *
   * La pertenencia es ahora el profesor asignado. Validar la asistencia de una
   * clase pasada NO pasa por aquí —se autoriza por el profesor de la clase
   * (`classes.service.ts`)—, así que el anterior puede cerrar lo que dio y su
   * nómina no se toca.
   */
  private async assertOwnsStudent(teacherId: string, studentId: string, isAdmin = false) {
    if (isAdmin) return
    const rel = await this.prisma.user.findFirst({
      where: { id: studentId, assignedTeacherId: teacherId },
      select: { id: true },
    })
    if (!rel) throw new ForbiddenException('No autorizado sobre este estudiante')
  }

  /**
   * Franjas semanales ocupadas por estudiantes, con las horas que realmente
   * abarca cada clase: una de 75 min que empieza a las 8:00 devuelve [8, 9].
   * El editor de disponibilidad las usa para avisar antes de despintar una
   * hora con clase —quitarla no desasigna a nadie, así que el desajuste pasa
   * inadvertido hasta que alguien cruza el calendario con la grilla a mano.
   */
  async myOccupiedSlots(teacherId: string) {
    const slots = await this.prisma.scheduleSlot.findMany({
      where: {
        teacherId,
        status: { in: ['pending', 'active', 'held'] },
        studentId: { not: null },
      },
      select: {
        weekday: true,
        hour: true,
        student: {
          select: {
            id: true,
            fullName: true,
            classDurationMin: true,
            subscription: { select: { startedAt: true } },
          },
        },
      },
      orderBy: [{ weekday: 'asc' }, { hour: 'asc' }],
    })
    return slots.map((s) => {
      const durationMin = s.student?.classDurationMin ?? 50
      const span = Math.max(1, Math.ceil(durationMin / 60))
      return {
        weekday: s.weekday,
        hour: s.hour,
        durationMin,
        studentId: s.student?.id ?? null,
        studentName: s.student?.fullName ?? null,
        // Si el plan del alumno empieza más adelante (reactivación o pago antes
        // de empezar), la franja ya es suya pero todavía no tiene clases.
        startedAt: s.student?.subscription?.startedAt ?? null,
        hours: Array.from({ length: span }, (_, i) => s.hour + i),
      }
    })
  }

  /**
   * Los estudiantes que tiene AHORA. Antes incluía a cualquiera con una clase
   * histórica, así que un alumno reasignado seguía en la lista de su profesor
   * anterior para siempre. Sus clases pasadas siguen en la agenda del anterior
   * —las dio él y las cobra él—, pero el alumno ya no es suyo.
   */
  async students(teacherId: string) {
    return this.prisma.user.findMany({
      where: { deletedAt: null, role: 'student', assignedTeacherId: teacherId },
      include: {
        _count: { select: { classesAsStudent: true } },
        // Para mostrar "Empieza el 14-dic" al alumno que aún no arranca.
        subscription: { select: { status: true, startedAt: true } },
      },
      orderBy: { fullName: 'asc' },
    })
  }

  async studentDetail(teacherId: string, studentId: string, isAdmin = false) {
    if (!isAdmin) {
      const rel = await this.prisma.user.findFirst({
        // Su profesor ACTUAL, no cualquiera que le haya dado una clase alguna
        // vez (ver `assertOwnsStudent`).
        where: { id: studentId, assignedTeacherId: teacherId },
        select: { id: true },
      })
      if (!rel) throw new ForbiddenException('No autorizado sobre este estudiante')
    }
    const user = await this.prisma.user.findUnique({
      where: { id: studentId },
      include: {
        classesAsStudent: {
          where: isAdmin ? {} : { teacherId },
          orderBy: { startsAt: 'desc' },
          take: 50,
        },
      },
    })
    if (!user) return null
    const teacherNotes = await this.notesForStudent(teacherId, studentId, isAdmin)
    return { ...user, teacherNotes }
  }

  async addNote(teacherId: string, classId: string, notes: string, isAdmin = false) {
    if (!notes || !notes.trim()) throw new BadRequestException('notes requerido')
    const c = await this.prisma.class.findUnique({ where: { id: classId }, select: { teacherId: true } })
    if (!c) throw new NotFoundException('Clase no encontrada')
    if (!isAdmin && c.teacherId !== teacherId) throw new ForbiddenException('La clase no es tuya')
    return this.prisma.classNote.create({ data: { teacherId, classId, notes: notes.trim() } })
  }

  /** Nota privada a nivel ESTUDIANTE (no requiere clases existentes). */
  async addStudentNote(teacherId: string, studentId: string, notes: string, isAdmin = false) {
    if (!notes || !notes.trim()) throw new BadRequestException('notes requerido')
    if (!isAdmin) {
      const rel = await this.prisma.user.findFirst({
        // Su profesor ACTUAL, no cualquiera que le haya dado una clase alguna
        // vez (ver `assertOwnsStudent`).
        where: { id: studentId, assignedTeacherId: teacherId },
        select: { id: true },
      })
      if (!rel) throw new ForbiddenException('No autorizado sobre este estudiante')
    }
    return this.prisma.classNote.create({ data: { teacherId, studentId, notes: notes.trim() } })
  }

  /** Todas las notas del profe sobre el estudiante (nivel clase + estudiante). */
  async notesForStudent(teacherId: string, studentId: string, isAdmin = false) {
    return this.prisma.classNote.findMany({
      where: {
        OR: [{ studentId }, { class: { studentId } }],
        ...(isAdmin ? {} : { teacherId }),
      },
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    })
  }

  async togglePin(teacherId: string, noteId: string, pinned: boolean, isAdmin = false) {
    const n = await this.prisma.classNote.findUnique({ where: { id: noteId }, select: { teacherId: true } })
    if (!n) throw new NotFoundException('Nota no encontrada')
    if (!isAdmin && n.teacherId !== teacherId) throw new ForbiddenException('La nota no es tuya')
    return this.prisma.classNote.update({ where: { id: noteId }, data: { pinned } })
  }

  schedule(teacherId: string, status?: 'upcoming' | 'past' | 'pending' | 'frozen') {
    const now = new Date()
    const where: any = { teacherId }
    // `upcoming` incluye las congeladas: si no, una clase que el profe congeló
    // desaparecía de su agenda antes incluso de su hora original y se le
    // olvidaba ponerle fecha.
    //
    // Y `rescheduled`, que faltaba: desde que reprogramar "solo esta vez"
    // escribe ese estado, la clase movida se caía de TODOS los filtros —ni
    // próxima, ni pasada, ni pendiente, ni congelada— y el profe la daba por
    // perdida aunque siguiera en el calendario.
    const ACTIVAS = ['scheduled', 'rescheduled', 'pending_reschedule']
    if (status === 'upcoming') {
      Object.assign(where, { startsAt: { gte: now }, status: { in: ACTIVAS } })
    } else if (status === 'past') Object.assign(where, { startsAt: { lt: now } })
    // Pendientes de validar: ya pasó su hora y nadie las marcó. Una
    // reprogramada vencida está en el mismo caso que una programada.
    else if (status === 'pending') {
      Object.assign(where, { status: { in: ['scheduled', 'rescheduled'] }, startsAt: { lt: now } })
    }
    // Todas las congeladas, sin importar su hora original: son las que están
    // esperando fecha nueva.
    else if (status === 'frozen') Object.assign(where, { status: 'pending_reschedule' })
    return this.prisma.class.findMany({
      where,
      orderBy: { startsAt: status === 'past' ? 'desc' : 'asc' },
      include: { student: { select: { id: true, fullName: true, englishLevel: true, meetingUrl: true } } },
      take: 200,
    })
  }

  // ─── Ausencias (vacaciones / cita médica / enfermedad) ────────────────
  listAbsences(teacherId: string) {
    return this.prisma.teacherAbsence.findMany({ where: { teacherId }, orderBy: { startsAt: 'asc' } })
  }

  /**
   * Registra una ausencia y AVISA A LOS ADMINS (bandeja in-app) para que
   * gestionen reemplazos, listando las clases programadas afectadas.
   */
  async createAbsence(teacherId: string, startsAt: Date, endsAt: Date, reason?: string) {
    if (isNaN(startsAt.getTime()) || isNaN(endsAt.getTime()) || endsAt <= startsAt) {
      throw new BadRequestException('Rango de fechas inválido')
    }
    const absence = await this.prisma.teacherAbsence.create({
      data: { teacherId, startsAt, endsAt, reason },
    })
    const affected = await this.prisma.class.findMany({
      where: { teacherId, status: 'scheduled', startsAt: { gte: startsAt, lt: endsAt } },
      include: { student: { select: { id: true, fullName: true } } },
      orderBy: { startsAt: 'asc' },
    })
    const [teacher, admins] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: teacherId }, select: { fullName: true } }),
      this.prisma.user.findMany({ where: { role: 'admin', deletedAt: null }, select: { id: true, email: true } }),
    ])
    for (const a of admins) {
      await this.notifications.enqueue({
        userId: a.id,
        toEmail: a.email,
        template: 'welcome', // in-app only: no se renderiza email
        subject: 'Ausencia de profesor',
        dedupeKey: `absence:${absence.id}:${a.id}`,
        inAppOnly: true,
        type: 'teacher',
        title: 'Ausencia de profesor',
        body: `${teacher?.fullName ?? 'Un profesor'} bloqueó ${startsAt.toLocaleDateString('es-CO')}–${endsAt.toLocaleDateString('es-CO')}${reason ? ` (${reason})` : ''}. ${affected.length} clase(s) por reasignar.`,
        linkUrl: '/admin/schedule',
      })
    }
    return { absence, affected }
  }

  /**
   * Ausencia por CLASES (tachar clases concretas): cada clase seleccionada se
   * cancela, el estudiante es notificado y se registra una ausencia con el
   * horario exacto de esa clase. Las cancelaciones no auto-validan ni pagan.
   */
  async createAbsencesForClasses(teacherId: string, classIds: string[], reason?: string) {
    if (!Array.isArray(classIds) || classIds.length === 0) {
      throw new BadRequestException('Selecciona al menos una clase')
    }
    const classes = await this.prisma.class.findMany({
      where: { id: { in: classIds }, teacherId, status: 'scheduled', startsAt: { gt: new Date() } },
      include: { student: { select: { id: true, fullName: true, email: true } } },
      orderBy: { startsAt: 'asc' },
    })
    if (classes.length === 0) throw new BadRequestException('No hay clases futuras válidas en la selección')

    const fmt = (d: Date) =>
      new Date(d.getTime() - TeachersService.BOG_MS).toISOString().slice(0, 16).replace('T', ' ')
    const absences = [] as any[]
    for (const c of classes) {
      const abs = await this.prisma.teacherAbsence.create({
        data: { teacherId, startsAt: c.startsAt, endsAt: c.endsAt, reason },
      })
      absences.push(abs)
      await this.prisma.class.update({ where: { id: c.id }, data: { status: 'cancelled' } })
      await this.notifications.enqueue({
        userId: c.student.id,
        toEmail: c.student.email,
        template: 'class_cancelled',
        subject: 'Tu clase fue cancelada',
        dedupeKey: `absence-cancel:${c.id}`,
        vars: { reason: `Tu profesor no estará disponible el ${fmt(c.startsAt)}. Coordinaremos la reposición.` },
        type: 'class',
        title: 'Clase cancelada',
        body: `Tu clase del ${fmt(c.startsAt)} fue cancelada por ausencia del profesor.`,
        linkUrl: '/app/calendar',
      })
    }
    const [teacher, admins] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: teacherId }, select: { fullName: true } }),
      this.prisma.user.findMany({ where: { role: 'admin', deletedAt: null }, select: { id: true, email: true } }),
    ])
    for (const a of admins) {
      await this.notifications.enqueue({
        userId: a.id,
        toEmail: a.email,
        template: 'welcome',
        subject: 'Ausencia de profesor',
        dedupeKey: `absence-classes:${classes[0].id}:${a.id}`,
        inAppOnly: true,
        type: 'teacher',
        title: 'Ausencia de profesor',
        body: `${teacher?.fullName ?? 'Un profesor'} canceló ${classes.length} clase(s)${reason ? ` (${reason})` : ''}. Revisa reemplazos/reposiciones.`,
        linkUrl: '/admin/calendar',
      })
    }
    return { absences, cancelled: classes.length }
  }

  async deleteAbsence(teacherId: string, id: string) {
    const abs = await this.prisma.teacherAbsence.findUnique({ where: { id } })
    if (!abs || abs.teacherId !== teacherId) throw new ForbiddenException()
    await this.prisma.teacherAbsence.delete({ where: { id } })
    // Si la ausencia cubría una clase futura cancelada, se restaura.
    if (abs.startsAt.getTime() > Date.now()) {
      await this.prisma.class.updateMany({
        where: { teacherId, status: 'cancelled', startsAt: abs.startsAt },
        data: { status: 'scheduled' },
      })
    }
    return { ok: true }
  }

  /**
   * Resultados de actividades de aprendizaje del estudiante (bridge
   * FreaknActivity). Profesor: solo sus estudiantes; admin: cualquiera.
   */
  async studentActivityResults(teacherId: string, studentId: string, isAdmin = false) {
    if (!isAdmin) {
      const rel = await this.prisma.user.findFirst({
        // Su profesor ACTUAL, no cualquiera que le haya dado una clase alguna
        // vez (ver `assertOwnsStudent`).
        where: { id: studentId, assignedTeacherId: teacherId },
        select: { id: true },
      })
      if (!rel) throw new ForbiddenException('No autorizado sobre este estudiante')
    }
    return this.prisma.activityResult.findMany({
      where: { userId: studentId },
      orderBy: { updatedAt: 'desc' },
      include: {
        lesson: { select: { id: true, title: true, module: { select: { id: true, title: true, level: true } } } },
      },
    })
  }

  /** Estado de las compuertas de checkpoint de un estudiante. */
  async checkpointGates(teacherId: string, studentId: string, isAdmin = false) {
    await this.assertOwnsStudent(teacherId, studentId, isAdmin)
    return this.learning.checkpointsForStudent(studentId)
  }

  /** Habilita o revoca un checkpoint para el estudiante. */
  async setCheckpointGate(
    teacherId: string,
    studentId: string,
    lessonId: string,
    unlock: boolean,
    note: string | undefined,
    isAdmin = false,
  ) {
    await this.assertOwnsStudent(teacherId, studentId, isAdmin)
    return this.learning.setCheckpointUnlock(studentId, lessonId, teacherId, unlock, note)
  }

  /** Plan de contenido del estudiante: qué tiene habilitado y qué completó. */
  async lessonPlan(teacherId: string, studentId: string, isAdmin = false) {
    await this.assertOwnsStudent(teacherId, studentId, isAdmin)
    return this.learning.lessonPlanForStudent(studentId)
  }

  /** Habilita o revoca lecciones en lote para el estudiante. */
  async setLessonUnlocks(
    teacherId: string,
    studentId: string,
    lessonIds: string[],
    unlock: boolean,
    isAdmin = false,
  ) {
    await this.assertOwnsStudent(teacherId, studentId, isAdmin)
    return this.learning.setLessonUnlocks(studentId, lessonIds, teacherId, unlock)
  }

  /** Intentos de checkpoints del estudiante (con corrección detallada). */
  async studentCheckpointAttempts(teacherId: string, studentId: string, isAdmin = false) {
    if (!isAdmin) {
      const rel = await this.prisma.user.findFirst({
        // Su profesor ACTUAL, no cualquiera que le haya dado una clase alguna
        // vez (ver `assertOwnsStudent`).
        where: { id: studentId, assignedTeacherId: teacherId },
        select: { id: true },
      })
      if (!rel) throw new ForbiddenException('No autorizado sobre este estudiante')
    }
    return this.prisma.checkpointAttempt.findMany({
      where: { userId: studentId },
      orderBy: { createdAt: 'desc' },
      include: {
        checkpoint: {
          select: {
            id: true, fromLevel: true, toLevel: true, passingScore: true,
            module: { select: { id: true, title: true } },
          },
        },
      },
    })
  }

  /**
   * Link de Meet/Zoom del estudiante (lo fija su profesor). El estudiante lo
   * usa en "Entrar a clase" y el profe lo ve en sus próximas clases.
   */
  async setStudentMeetingUrl(teacherId: string, studentId: string, url: string | null, isAdmin = false) {
    if (!isAdmin) {
      const rel = await this.prisma.user.findFirst({
        // Su profesor ACTUAL, no cualquiera que le haya dado una clase alguna
        // vez (ver `assertOwnsStudent`).
        where: { id: studentId, assignedTeacherId: teacherId },
        select: { id: true },
      })
      if (!rel) throw new ForbiddenException('No autorizado sobre este estudiante')
    }
    // Tope defensivo: una invitación de correo cabe de sobra en 20k y evita
    // que un cuerpo de 5 MB haga trabajar al regex sobre todo el texto.
    const raw = (url ?? '').trim().slice(0, 20_000)
    let clean: string | null = null
    if (raw) {
      // Los profes pegan la invitación COMPLETA de Zoom/Meet ("X is inviting
      // you to a scheduled Zoom meeting… https://us05web.zoom.us/j/…"), no la
      // URL sola: se extrae el primer enlace https del texto en vez de
      // rechazar todo. Se limpia la puntuación final que arrastra el correo.
      // El cuantificador va acotado y el recorte se hace carácter a carácter:
      // con `[.,;:)\]>]+$` el backtracking era cuadrático sobre una cadena
      // larga de puntuación y bloqueaba el event loop de toda la API.
      let found = raw.match(/https:\/\/[^\s<>"']{1,2000}/i)?.[0]
      while (found && /[.,;:)\]>]/.test(found[found.length - 1]!)) {
        found = found.slice(0, -1)
      }
      if (!found) {
        throw new BadRequestException(
          'No encontramos ningún link https:// en lo que pegaste. Pega el enlace de la reunión (o el texto completo de la invitación, nosotros extraemos el link).',
        )
      }
      clean = found
    }
    return this.prisma.user.update({
      where: { id: studentId },
      data: { meetingUrl: clean },
      select: { id: true, meetingUrl: true },
    })
  }

  // ─── Calendario del profesor (SDD-scheduling-v2 §8) ──────────────────
  private static readonly BOG_MS = 5 * 60 * 60 * 1000

  private bogotaParts(d: Date): { weekday: number; hour: number } {
    const b = new Date(d.getTime() - TeachersService.BOG_MS)
    return { weekday: b.getUTCDay(), hour: b.getUTCHours() }
  }

  async calendar(teacherId: string, from: Date, to: Date) {
    const [classes, absences] = await Promise.all([
      this.prisma.class.findMany({
        where: { teacherId, startsAt: { gte: from, lt: to } },
        include: {
          student: {
            select: {
              id: true,
              fullName: true,
              meetingUrl: true,
              subscription: { select: { status: true, pausedAt: true, pausedFrom: true, pausedUntil: true } },
            },
          },
        },
        orderBy: { startsAt: 'asc' },
      }),
      this.prisma.teacherAbsence.findMany({
        where: { teacherId, endsAt: { gte: from }, startsAt: { lt: to } },
      }),
    ])
    return {
      classes: classes.map((c) => ({
        id: c.id,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        status: c.status,
        autoValidated: c.autoValidated,
        // meetingUrl de la clase = ruta del board (aula); el link externo de
        // Meet/Zoom vive en student.meetingUrl.
        meetingUrl: c.meetingUrl,
        student: {
          id: c.student.id,
          fullName: c.student.fullName,
          meetingUrl: c.student.meetingUrl,
          paymentActive: c.student.subscription?.status === 'active',
          // Plan congelado: la clase sigue ahí y la hora sigue siendo suya, pero
          // el estudiante no viene. Se marca aparte de `paymentActive` para que
          // el calendario no lo lea como una alerta de cobro: no debe nada.
          // Solo las clases que caen DENTRO del congelamiento: antes se pintaban
          // todas las del estudiante (las ya dadas de meses atrás y las de
          // después del regreso) y confundían al profe.
          planCongelado: claseEnCongelamiento(c.startsAt, c.student.subscription),
        },
      })),
      absences,
    }
  }

  /**
   * Reprogramación por el profesor (drag & drop). scope:
   *  - 'once'   → mueve SOLO esa clase; no toca el slot recurrente (AC-18).
   *  - 'forever'→ mueve el ScheduleSlot + todas las clases futuras (AC-19).
   */
  async rescheduleClass(
    teacherId: string,
    classId: string,
    newStartsAt: Date,
    scope: "once" | "forever",
    permitirCruce = false,
  ) {
    const c = await this.prisma.class.findUnique({ where: { id: classId } })
    if (!c) throw new NotFoundException('Clase no encontrada')
    if (c.teacherId !== teacherId) throw new ForbiddenException('La clase no es tuya')
    if (isNaN(newStartsAt.getTime())) throw new BadRequestException('Fecha inválida')
    if (c.status === 'cancelled') throw new BadRequestException('Esta clase está cancelada, no se puede mover')
    // Conserva la duración real de la clase (puede no ser 50 min).
    const durMs = c.endsAt.getTime() - c.startsAt.getTime()
    const newEndsAt = new Date(newStartsAt.getTime() + (durMs > 0 ? durMs : 50 * 60 * 1000))

    // Ventana operativa (días y horas). El scope `forever` ya la validaba más
    // abajo; `once` NO, y por ese hueco una clase se fue a un sábado: quedó
    // fuera de nómina y, como el calendario del profe oculta el fin de semana,
    // invisible e imposible de volver a mover desde su portal.
    assertDentroDeLaVentana(newStartsAt, newEndsAt, await this.slots.getConfig())

    // Cruce con otra clase del profe: ya no bloquea, avisa. Ver `class-clash.ts`.
    await assertSinCruce(this.prisma, {
      teacherId,
      classId,
      startsAt: newStartsAt,
      endsAt: newEndsAt,
      permitirCruce,
    })

    const student = await this.prisma.user.findUnique({
      where: { id: c.studentId },
      select: { id: true, email: true, fullName: true },
    })
    const fmt = (d: Date) =>
      new Date(d.getTime() - TeachersService.BOG_MS).toISOString().slice(0, 16).replace('T', ' ')

    if (scope === 'once') {
      const updated = await this.prisma.class.update({
        where: { id: classId },
        data: {
          startsAt: newStartsAt,
          endsAt: newEndsAt,
          status: 'rescheduled',
          // Queda apuntada la hora de su horario fijo —solo la primera vez que
          // se mueve—, para que la generación diaria sepa que esa hora ya está
          // cubierta y no cree otra clase ahí.
          originalStartsAt: c.originalStartsAt ?? c.startsAt,
          // Deja de estar congelada y deja de contar como tomada: se va a dar
          // en la fecha nueva. Sin esto, mover una clase que el job ya había
          // auto-validado la dejaba cobrada en nómina en su fecha vieja.
          frozenAt: null,
          freezeReason: null,
          validatedAt: null,
          autoValidated: false,
          teacherValidatedAt: null,
          studentConfirmedAt: null,
        },
      })
      if (student) {
        await this.notifications.enqueue({
          userId: student.id,
          toEmail: student.email,
          template: 'class_rescheduled',
          subject: 'Tu clase cambió de horario',
          dedupeKey: `teacher-reschedule-once:${classId}:${newStartsAt.toISOString()}`,
          vars: { fullName: student.fullName, newDate: fmt(newStartsAt) },
          type: 'class',
          title: 'Clase reprogramada',
          body: `Tu profesor movió la clase a ${fmt(newStartsAt)} (solo esta semana).`,
          linkUrl: '/app/calendar',
        })
      }
      return { scope, class: updated }
    }

    // scope === 'forever'
    const oldParts = this.bogotaParts(c.startsAt)
    const newParts = this.bogotaParts(newStartsAt)
    const cfg = await this.slots.getConfig()
    if (!cfg.days.includes(newParts.weekday)) throw new BadRequestException('Día fuera de la ventana permitida')
    if (newParts.hour < cfg.startHour || newParts.hour > cfg.endHour) {
      throw new BadRequestException('Hora fuera de la ventana permitida')
    }
    // Franja recurrente destino libre (puede ser del mismo estudiante). Una
    // clase de más de 60 min ocupa también la(s) franja(s) siguiente(s), así
    // que el chequeo cubre todas las horas que abarca la clase.
    const durMin = Math.max(1, Math.round(durMs > 0 ? durMs / 60_000 : 50))
    const span = Math.max(1, Math.ceil(durMin / 60))
    if (newParts.hour + span - 1 > cfg.endHour) {
      throw new BadRequestException(
        `Una clase de ${durMin} min que empieza a las ${newParts.hour}:00 se sale de la ventana de horario`,
      )
    }
    // Igual que en el alta admin: la disponibilidad pintada del profe debe
    // cubrir el intervalo completo de la clase en el destino. Aplica a
    // cualquier duración: antes solo corría con más de 60 min, y por ese hueco
    // se podía mover una clase de 50 a una hora sin pintar.
    const avail = await this.prisma.teacherAvailability.findMany({ where: { teacherId } })
    if (!availabilityCovers(avail, newParts.weekday, newParts.hour, durMin)) {
      const detalle =
        span > 1
          ? `pinta las horas seguidas (${newParts.hour}:00 y ${newParts.hour + span - 1}:00)`
          : `pinta esa hora`
      throw new BadRequestException(
        `No tienes disponibilidad para una clase de ${durMin} min en ese horario: ${detalle} en tu disponibilidad primero.`,
      )
    }
    // `hour: { in: spanHours }` solo casaba contra la hora de INICIO de las
    // franjas ajenas: mover una clase a las 7:00 no veía la de 75 min que
    // empieza a las 6:00 y se queda con esa hora. La ocupación expandida sí.
    const spanHours = Array.from({ length: span }, (_, i) => newParts.hour + i)
    const ocupadas =
      (await this.slots.celdasOcupadasPorProfe({
        teacherIds: [teacherId],
        excludeStudentId: c.studentId,
      })).get(teacherId) ?? new Map()
    const choque = spanHours
      .map((h) => ocupadas.get(`${newParts.weekday}:${h}`))
      .find((o) => !!o)
    if (choque) {
      throw new BadRequestException(
        choque.esInicio
          ? `Esa franja recurrente ya es de ${choque.quien}`
          : `Esa franja la ocupa la clase de ${choque.durationMin} min de ${choque.quien}, que empieza a las ${choque.horaInicio}:00`,
      )
    }

    // Mover (o crear, legacy) el slot recurrente.
    const slot = await this.prisma.scheduleSlot.findFirst({
      where: { teacherId, studentId: c.studentId, weekday: oldParts.weekday, hour: oldParts.hour },
    })
    if (slot) {
      await this.prisma.scheduleSlot.update({
        where: { id: slot.id },
        data: { weekday: newParts.weekday, hour: newParts.hour },
      })
    } else {
      await this.prisma.scheduleSlot.create({
        data: {
          teacherId,
          studentId: c.studentId,
          weekday: newParts.weekday,
          hour: newParts.hour,
          status: 'active',
        },
      })
    }
    // Espejo de lectura en el usuario.
    const u = await this.prisma.user.findUnique({ where: { id: c.studentId }, select: { schedulePreferences: true } })
    const prefs = ((u?.schedulePreferences as any as Array<{ weekday: number; hour: number }>) ?? []).map((b) =>
      b.weekday === oldParts.weekday && b.hour === oldParts.hour ? { weekday: newParts.weekday, hour: newParts.hour } : b,
    )
    await this.prisma.user.update({ where: { id: c.studentId }, data: { schedulePreferences: prefs as any } })

    // Reprogramar TODAS las clases futuras del patrón viejo.
    const future = await this.prisma.class.findMany({
      where: { teacherId, studentId: c.studentId, status: 'scheduled', startsAt: { gte: new Date() } },
    })
    const deltaDays = newParts.weekday - oldParts.weekday
    let moved = 0
    for (const f of future) {
      const parts = this.bogotaParts(f.startsAt)
      if (parts.weekday !== oldParts.weekday || parts.hour !== oldParts.hour) continue
      const wall = new Date(f.startsAt.getTime() - TeachersService.BOG_MS)
      const newWall = Date.UTC(
        wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + deltaDays, newParts.hour, 0, 0,
      )
      const ns = new Date(newWall + TeachersService.BOG_MS)
      if (ns.getTime() <= Date.now()) continue // no mover al pasado (ej. Vie→Lun misma semana)
      // Cada clase conserva su propia duración (puede no ser 50 min).
      const fDurMs = f.endsAt.getTime() - f.startsAt.getTime()
      const ne = new Date(ns.getTime() + (fDurMs > 0 ? fDurMs : 50 * 60 * 1000))
      // El clash del arrastre solo cubrió la instancia arrastrada: cada semana
      // se re-chequea contra las demás clases del profe (una clase larga puede
      // invadir la hora de otro estudiante solo en algunas semanas). Si choca,
      // esa semana se queda donde estaba en vez de crear una doble-reserva.
      const weekClash = await this.prisma.class.findFirst({
        where: {
          teacherId,
          id: { not: f.id },
          status: { in: ['scheduled', 'rescheduled'] },
          startsAt: { lt: ne },
          endsAt: { gt: ns },
        },
        select: { id: true },
      })
      if (weekClash) continue
      await this.prisma.class.update({
        where: { id: f.id },
        data: { startsAt: ns, endsAt: ne },
      })
      moved++
    }
    if (student) {
      await this.notifications.enqueue({
        userId: student.id,
        toEmail: student.email,
        template: 'class_rescheduled',
        subject: 'Tu horario de clases cambió',
        dedupeKey: `teacher-reschedule-forever:${classId}:${newStartsAt.toISOString()}`,
        vars: { fullName: student.fullName, newDate: fmt(newStartsAt) },
        type: 'class',
        title: 'Horario actualizado',
        body: `Tus clases pasan a los ${['domingos','lunes','martes','miércoles','jueves','viernes','sábados'][newParts.weekday]} a las ${newParts.hour}:00.`,
        linkUrl: '/app/calendar',
      })
    }
    return { scope, movedClasses: moved }
  }

  /**
   * Material extra: listado SIN `contentHtml`. El HTML de cada recurso pesa
   * como una lección entera; traerlos todos juntos volvería lentísimo el
   * listado y el profe solo necesita el del que abre.
   */
  async listResources(level?: string) {
    const nivel = ['beginner', 'intermediate', 'advanced'].includes(level ?? '')
      ? (level as 'beginner' | 'intermediate' | 'advanced')
      : undefined
    return this.prisma.teacherResource.findMany({
      where: {
        published: true,
        // Filtrar por un nivel trae también el material sin nivel: ese sirve
        // para los tres y no tendría sentido esconderlo.
        ...(nivel ? { OR: [{ level: nivel }, { level: null }] } : {}),
      },
      orderBy: [{ level: 'asc' }, { category: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, title: true, description: true, objective: true, category: true, level: true, updatedAt: true },
    })
  }

  async getResource(id: string) {
    const r = await this.prisma.teacherResource.findFirst({ where: { id, published: true } })
    if (!r) throw new NotFoundException('Material no encontrado')
    return r
  }

  // ──────────────────────────────────────────────────────────────────────
  // Material para un estudiante concreto (links y PDFs)
  // ──────────────────────────────────────────────────────────────────────

  /**
   * Firma la subida de un archivo para un estudiante. El objeto queda en el
   * bucket, que es de lectura pública: la clave lleva un UUID y por eso la URL
   * no se adivina, pero quien la tenga la abre sin sesión. Es material de
   * estudio, y es como ya se sirve el resto del producto.
   */
  async signStudentUpload(
    teacherId: string,
    studentId: string,
    filename: string,
    contentType: string,
    isAdmin = false,
  ) {
    await this.assertOwnsStudent(teacherId, studentId, isAdmin)
    if (!filename?.trim()) throw new BadRequestException('Falta el nombre del archivo')
    return this.storage.signUpload({
      filename,
      contentType: contentType || 'application/octet-stream',
      prefix: `students/${studentId}`,
    })
  }

  /** Material de un estudiante, para el profe (o el admin) que lo gestiona. */
  async listStudentResources(teacherId: string, studentId: string, isAdmin = false) {
    await this.assertOwnsStudent(teacherId, studentId, isAdmin)
    return this.prisma.studentResource.findMany({
      where: { studentId },
      orderBy: { createdAt: 'desc' },
      include: { teacher: { select: { id: true, fullName: true } } },
    })
  }

  /**
   * Crea el material para uno o varios estudiantes de golpe: es común que el
   * mismo PDF le sirva a media agenda. Se valida la pertenencia de CADA uno —
   * si no, un profe podría colar material en la cuenta de un alumno ajeno.
   */
  async createStudentResources(
    teacherId: string,
    input: {
      studentIds: string[]
      kind: 'link' | 'file'
      title: string
      description?: string | null
      url: string
      storageKey?: string | null
      contentType?: string | null
      sizeBytes?: number | null
    },
    isAdmin = false,
  ) {
    const ids = [...new Set(input.studentIds ?? [])].filter(Boolean)
    if (ids.length === 0) throw new BadRequestException('Elige al menos un estudiante')
    const title = input.title?.trim()
    if (!title) throw new BadRequestException('El título es obligatorio')
    const url = input.url?.trim()
    if (!url) throw new BadRequestException('Falta el enlace o el archivo')
    if (input.kind === 'link' && !/^https?:\/\//i.test(url)) {
      throw new BadRequestException('El enlace debe empezar por http:// o https://')
    }
    for (const sid of ids) await this.assertOwnsStudent(teacherId, sid, isAdmin)

    await this.prisma.studentResource.createMany({
      data: ids.map((studentId) => ({
        studentId,
        teacherId,
        kind: input.kind,
        title,
        description: input.description?.trim() || null,
        url,
        storageKey: input.storageKey ?? null,
        contentType: input.contentType ?? null,
        sizeBytes: input.sizeBytes ?? null,
      })),
    })
    return { ok: true, creados: ids.length }
  }

  /**
   * Borra el material. Primero el objeto del bucket y después la fila: al
   * revés quedaría un archivo huérfano ocupando espacio sin nada que lo
   * referencie.
   *
   * Ojo: el mismo archivo puede estar compartido con varios estudiantes (una
   * fila por cada uno). Sólo se borra del bucket cuando ya no queda ninguna
   * otra fila apuntando a esa clave.
   */
  async deleteStudentResource(teacherId: string, id: string, isAdmin = false) {
    const r = await this.prisma.studentResource.findUnique({ where: { id } })
    if (!r) throw new NotFoundException('Material no encontrado')
    await this.assertOwnsStudent(teacherId, r.studentId, isAdmin)

    if (r.storageKey) {
      const otras = await this.prisma.studentResource.count({
        where: { storageKey: r.storageKey, id: { not: id } },
      })
      if (otras === 0) await this.storage.delete(r.storageKey).catch(() => undefined)
    }
    await this.prisma.studentResource.delete({ where: { id } })
    return { ok: true }
  }

  // ──────────────────────────────────────────────────────────────────────
  // Reportes de progreso
  // ──────────────────────────────────────────────────────────────────────

  async listStudentReports(teacherId: string, studentId: string, isAdmin = false) {
    await this.assertOwnsStudent(teacherId, studentId, isAdmin)
    return this.prisma.studentReport.findMany({
      where: { studentId },
      orderBy: { createdAt: 'desc' },
      include: { teacher: { select: { id: true, fullName: true } } },
    })
  }

  /**
   * Datos con los que se precarga un reporte nuevo, para que el profe no tenga
   * que contar clases a mano: nivel del estudiante y clases tomadas contra
   * programadas en el periodo.
   */
  async reportDraft(teacherId: string, studentId: string, from: Date, to: Date, isAdmin = false) {
    await this.assertOwnsStudent(teacherId, studentId, isAdmin)
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: studentId },
      select: { englishLevel: true },
    })
    const rango = { startsAt: { gte: from, lte: to } }
    const [taken, total] = await Promise.all([
      this.prisma.class.count({ where: { studentId, status: 'validated', ...rango } }),
      this.prisma.class.count({
        where: { studentId, status: { notIn: ['cancelled'] }, ...rango },
      }),
    ])
    return { level: user.englishLevel, classesTaken: taken, classesTotal: total }
  }

  async saveStudentReport(
    teacherId: string,
    input: {
      id?: string
      studentId: string
      periodLabel: string
      level?: 'beginner' | 'intermediate' | 'advanced' | null
      classesTaken?: number | null
      classesTotal?: number | null
      strengths?: string | null
      improvements?: string | null
      recommendation?: string | null
      comment?: string | null
      publish?: boolean
    },
    isAdmin = false,
  ) {
    await this.assertOwnsStudent(teacherId, input.studentId, isAdmin)
    const periodLabel = input.periodLabel?.trim()
    if (!periodLabel) throw new BadRequestException('Indica el periodo del reporte')

    const existing = input.id
      ? await this.prisma.studentReport.findUnique({ where: { id: input.id } })
      : null
    if (input.id && !existing) throw new NotFoundException('Reporte no encontrado')
    if (existing && existing.studentId !== input.studentId) {
      throw new BadRequestException('El reporte no es de ese estudiante')
    }

    // Omitir un campo lo CONSERVA; para vaciarlo hay que mandarlo en null o en
    // blanco. Sin esto, publicar mandando sólo el id borraba el reporte entero.
    const texto = (nuevo: string | null | undefined, previo: string | null) =>
      nuevo === undefined ? previo : (nuevo?.trim() || null)
    const data = {
      periodLabel,
      level: input.level !== undefined ? input.level : (existing?.level ?? null),
      classesTaken: input.classesTaken !== undefined ? input.classesTaken : (existing?.classesTaken ?? null),
      classesTotal: input.classesTotal !== undefined ? input.classesTotal : (existing?.classesTotal ?? null),
      strengths: texto(input.strengths, existing?.strengths ?? null),
      improvements: texto(input.improvements, existing?.improvements ?? null),
      recommendation: texto(input.recommendation, existing?.recommendation ?? null),
      comment: texto(input.comment, existing?.comment ?? null),
    }

    // Publicar es de una sola vía: una vez que el estudiante lo leyó, quitarlo
    // de su lista sería peor que dejarlo. Editar un publicado sigue siendo
    // posible, y conserva la fecha original.
    const yaPublicado = !!existing?.publishedAt
    const publicaAhora = !!input.publish && !yaPublicado
    const publishedAt = yaPublicado ? existing!.publishedAt : publicaAhora ? new Date() : null

    const report = existing
      ? await this.prisma.studentReport.update({
          where: { id: existing.id },
          data: { ...data, publishedAt },
        })
      : await this.prisma.studentReport.create({
          data: { ...data, studentId: input.studentId, teacherId, publishedAt },
        })

    if (publicaAhora) await this.notifyReportPublished(report.id, input.studentId, teacherId, periodLabel)
    return report
  }

  /** Aviso al estudiante: campana + correo, con el enlace directo al reporte. */
  private async notifyReportPublished(
    reportId: string,
    studentId: string,
    teacherId: string,
    periodLabel: string,
  ) {
    const [student, teacher] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: studentId }, select: { email: true, fullName: true } }),
      this.prisma.user.findUnique({ where: { id: teacherId }, select: { fullName: true } }),
    ])
    if (!student) return
    await this.notifications.enqueue({
      userId: studentId,
      toEmail: student.email,
      template: 'student_report',
      subject: `Tu reporte de ${periodLabel} ya está listo`,
      dedupeKey: `student-report:${reportId}`,
      vars: {
        fullName: student.fullName?.split(' ')[0],
        teacherName: teacher?.fullName ?? 'Tu profesor',
        periodLabel,
      },
      type: 'teacher',
      title: 'Tienes un reporte nuevo',
      body: `${teacher?.fullName ?? 'Tu profesor'} escribió tu reporte de ${periodLabel}.`,
      linkUrl: `/app/reports/${reportId}`,
    })
  }
}

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SchedulePickerGrid } from "@/components/schedule/SchedulePickerGrid";
import { adminApi, scheduleApi, type SlotRef } from "@/lib/api/endpoints";
import { fechaLargaBogota } from "@/lib/domain/inicio-plan";
import { focusRing } from "@/components/app/AppUi";

const btnBase =
  "inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-11 px-4 text-[13px] border-2 border-brand-ink disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow";
const btnInk = `${btnBase} bg-brand-ink text-brand-cream hover:text-brand-cream dark:text-white`;
const btnLight = `${btnBase} bg-white text-brand-ink hover:bg-brand-cream-soft hover:text-brand-ink`;
const inputCls =
  "w-full bg-white px-3 py-2 text-sm min-h-11 border-2 border-brand-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow";

/** Hoy en Colombia como AAAA-MM-DD. */
function hoyBogota(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Un mes calendario después (31-ene → 28/29-feb), igual que el backend. */
function unMesDespues(fecha: string): string {
  const [y, m, d] = fecha.split("-").map(Number);
  const diasMesSiguiente = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, diasMesSiguiente))).toISOString().slice(0, 10);
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/**
 * "Reactivar alumno": para quien tiene el plan cancelado o vencido. El admin
 * elige profesor, horario (solo las horas libres de ESE profesor), inicio, fin
 * y si queda pendiente de pago, y todo se aplica en una sola llamada. Al
 * terminar muestra un resumen para confirmar sin recorrer las pestañas.
 */
export function ReactivarAlumnoDialog({
  open,
  onOpenChange,
  userId,
  nombre,
  teachers,
  profeActualId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  userId: string;
  nombre: string;
  teachers: Array<{ id: string; fullName: string }>;
  profeActualId?: string | null;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const cfgQ = useQuery({ queryKey: ["schedule", "config"], queryFn: () => scheduleApi.config(), enabled: open });
  const schQ = useQuery({
    queryKey: ["admin", "student-schedule", userId],
    queryFn: () => scheduleApi.adminStudentSchedule(userId),
    enabled: open,
  });
  // MISMA fuente que el calendario global del admin: lo declarado menos lo ya
  // ocupado (incluidas las horas que invade una clase larga). No se recalcula aquí.
  const libresQ = useQuery({
    queryKey: ["admin", "availability"],
    queryFn: () => scheduleApi.adminAllAvailability(),
    enabled: open,
    staleTime: 0,
  });

  const [teacherId, setTeacherId] = useState<string>(profeActualId ?? "");
  const [blocks, setBlocks] = useState<SlotRef[]>([]);
  const [inicio, setInicio] = useState<string>(hoyBogota());
  const [fin, setFin] = useState<string>(() => unMesDespues(hoyBogota()));
  const [finEditado, setFinEditado] = useState(false);
  const [pendiente, setPendiente] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resumen, setResumen] = useState<Awaited<ReturnType<typeof adminApi.reactivarAlumno>> | null>(null);

  const need = schQ.data?.daysPerWeek ?? 0;
  const durationMin = schQ.data?.durationMin ?? 50;
  const span = Math.max(1, Math.ceil(durationMin / 60));

  // Celdas elegibles: la hora de INICIO y las (span-1) siguientes deben estar libres.
  const disponibles = useMemo(() => {
    const libres = new Set<string>();
    if (!teacherId) return libres;
    for (const r of libresQ.data ?? []) {
      if (r.teacherId !== teacherId) continue;
      const desde = parseInt(r.startsAt.split(":")[0] ?? "0", 10);
      const hasta = parseInt(r.endsAt.split(":")[0] ?? "0", 10);
      for (let h = desde; h < hasta; h++) libres.add(`${r.weekday}:${h}`);
    }
    const ok = new Set<string>();
    for (const k of libres) {
      const [d, h] = k.split(":").map(Number);
      if (Array.from({ length: span }, (_, i) => `${d}:${h + i}`).every((c) => libres.has(c))) ok.add(k);
    }
    return ok;
  }, [libresQ.data, teacherId, span]);

  function cambiarInicio(v: string) {
    setInicio(v);
    if (v && !finEditado) setFin(unMesDespues(v));
    setError(null);
  }

  const m = useMutation({
    mutationFn: () =>
      adminApi.reactivarAlumno(userId, {
        teacherId,
        blocks,
        startedAt: inicio,
        currentPeriodEnd: fin || null,
        pendienteDePago: pendiente,
      }),
    onSuccess: (r) => {
      setResumen(r);
      setError(null);
      qc.invalidateQueries({ queryKey: ["admin"] });
      qc.invalidateQueries({ queryKey: ["schedule"] });
      for (const a of r.avisos ?? []) toast.warning(a, { duration: 8000 });
      onDone();
    },
    onError: (e: unknown) => setError(e instanceof Error ? e.message : "No se pudo reactivar al alumno"),
  });

  const finValido = !!fin && !!inicio && fin > inicio;
  const listo = !!teacherId && need > 0 && blocks.length === need && !!inicio && finValido && !m.isPending;

  function cerrar(o: boolean) {
    if (m.isPending) return;
    onOpenChange(o);
    if (!o) {
      // El resumen ya se vio: la próxima vez arranca limpio.
      setTimeout(() => {
        setResumen(null);
        setBlocks([]);
        setError(null);
      }, 200);
    }
  }

  return (
    <Dialog open={open} onOpenChange={cerrar}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        {resumen ? (
          <>
            <DialogHeader>
              <DialogTitle>{resumen.student.fullName} quedó reactivado</DialogTitle>
              <DialogDescription>Esto es lo que quedó guardado.</DialogDescription>
            </DialogHeader>
            <dl className="grid gap-2 text-sm text-brand-ink sm:grid-cols-[170px_1fr]">
              <dt className="font-bold">Profesor</dt>
              <dd>{resumen.teacher.fullName}</dd>
              <dt className="font-bold">Horario</dt>
              <dd><span className="capitalize">{resumen.horario}</span> ({resumen.durationMin} min)</dd>
              <dt className="font-bold">Primera clase</dt>
              <dd>
                {resumen.primeraClase
                  ? `${fechaLargaBogota(resumen.primeraClase)}, ${new Intl.DateTimeFormat("es-CO", {
                      timeZone: "America/Bogota",
                      hour: "numeric",
                      minute: "2-digit",
                      hour12: true,
                    }).format(new Date(resumen.primeraClase))}`
                  : "Aún no se genera ninguna (se crean desde la fecha de inicio)"}
              </dd>
              <dt className="font-bold">Empieza el</dt>
              <dd>{fechaLargaBogota(resumen.startedAt)}</dd>
              <dt className="font-bold">Activo hasta</dt>
              <dd>{resumen.currentPeriodEnd ? fechaLargaBogota(resumen.currentPeriodEnd) : "—"}</dd>
              <dt className="font-bold">Pendiente de pago</dt>
              <dd>{resumen.pendienteDePago ? "Sí" : "No"}</dd>
              <dt className="font-bold">Clases creadas</dt>
              <dd>{resumen.clasesCreadas}</dd>
            </dl>
            <DialogFooter>
              <button type="button" onClick={() => cerrar(false)} className={btnInk}>
                Listo
              </button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Reactivar a {nombre}</DialogTitle>
              <DialogDescription>
                Elige todo de una vez: profesor, horario, fechas y si queda pendiente de pago. Su franja
                queda reservada desde ya y las clases se crean solo a partir de la fecha de inicio.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 sm:grid-cols-3">
              <label className="block text-xs font-bold text-brand-ink sm:col-span-3">
                <span className="mb-1 block">Profesor</span>
                <select
                  value={teacherId}
                  onChange={(e) => {
                    setTeacherId(e.target.value);
                    // Lo elegido era libre para OTRO profesor: no se arrastra.
                    setBlocks([]);
                    setError(null);
                  }}
                  className={inputCls}
                >
                  <option value="">Selecciona…</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.fullName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold text-brand-ink">
                <span className="mb-1 block">Empieza el</span>
                <input type="date" value={inicio} onChange={(e) => cambiarInicio(e.target.value)} className={inputCls} />
              </label>
              <label className="block text-xs font-bold text-brand-ink">
                <span className="mb-1 block">Activo hasta</span>
                <input
                  type="date"
                  value={fin}
                  onChange={(e) => {
                    setFin(e.target.value);
                    setFinEditado(true);
                    setError(null);
                  }}
                  className={inputCls}
                />
              </label>
              <label className="flex min-h-11 cursor-pointer items-start gap-3 self-end border-2 border-brand-ink bg-white p-3">
                <input
                  type="checkbox"
                  checked={pendiente}
                  onChange={(e) => setPendiente(e.target.checked)}
                  className="mt-0.5 size-5 shrink-0 accent-brand-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink"
                />
                <span className="text-sm text-brand-ink">
                  <b>Pendiente de pago</b>
                  <span className="block text-xs text-brand-ink/70">Su pago cubrirá este mes.</span>
                </span>
              </label>
            </div>
            {!finValido && inicio && fin ? (
              <p className="text-xs font-semibold text-red-800">La fecha final debe ser posterior a la de inicio.</p>
            ) : null}

            <div>
              <p className="mb-2 text-xs font-bold text-brand-ink">
                Horario semanal
                {need ? ` · ${blocks.length}/${need} franja(s) de ${durationMin} min` : ""}
              </p>
              {!teacherId ? (
                <p className="border-2 border-dashed border-brand-ink/40 p-4 text-sm text-brand-ink/70">
                  Elige primero el profesor: solo se muestran las horas que tiene libres.
                </p>
              ) : cfgQ.isLoading || schQ.isLoading || libresQ.isLoading ? (
                <p className="text-sm text-brand-ink/70">Cargando horas libres…</p>
              ) : !cfgQ.data || !schQ.data ? (
                <p className="text-sm text-brand-ink/70">No se pudo cargar el horario.</p>
              ) : need === 0 ? (
                <p className="text-sm text-brand-ink/70">El alumno no tiene plan asignado.</p>
              ) : disponibles.size === 0 ? (
                <p className="border-2 border-brand-ink bg-brand-yellow-soft p-4 text-sm text-brand-ink">
                  Este profesor no tiene horas libres. Elige otro.
                </p>
              ) : (
                <SchedulePickerGrid
                  cfg={{ ...cfgQ.data, durationMin }}
                  need={need}
                  selected={blocks}
                  onChange={(next) => {
                    setBlocks(next);
                    setError(null);
                  }}
                  disponibles={disponibles}
                />
              )}
              {blocks.length > 0 ? (
                <p className="mt-2 text-xs capitalize text-brand-ink/80">
                  {[...blocks]
                    .sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.hour - b.hour)
                    .map((b) => `${DIAS[b.weekday]} ${b.hour}:00`)
                    .join(" · ")}
                </p>
              ) : null}
            </div>

            {error ? (
              <p role="alert" className="border-2 border-red-700 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
                {error}
              </p>
            ) : null}

            <DialogFooter>
              <button type="button" onClick={() => cerrar(false)} disabled={m.isPending} className={`${btnLight} ${focusRing}`}>
                Cancelar
              </button>
              <button type="button" onClick={() => m.mutate()} disabled={!listo} className={btnInk}>
                {m.isPending ? "Reactivando…" : "Reactivar alumno"}
              </button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

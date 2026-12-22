import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, X } from "lucide-react";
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
import { adminApi, scheduleApi, type ReservaCupo, type SlotRef } from "@/lib/api/endpoints";
import { focusRing } from "@/components/app/AppUi";
import { cn } from "@/lib/utils";

const btnBase =
  "inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-11 px-4 text-[13px] border-2 border-brand-ink disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow";
const btnInk = `${btnBase} bg-brand-ink text-brand-cream hover:text-brand-cream dark:text-white`;
const btnLight = `${btnBase} bg-white text-brand-ink hover:bg-brand-cream-soft hover:text-brand-ink`;
const inputCls =
  "w-full bg-white px-3 py-2 text-sm min-h-11 border-2 border-brand-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow";
const labelCls = "block text-xs font-bold text-brand-ink";

export const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/** Hoy en Colombia como AAAA-MM-DD. */
export function hoyBogota(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** "2027-01-05" → "5 ene 2027" sin que la zona horaria lo corra un día. */
export function fechaCorta(f: string): string {
  const [y, m, d] = f.split("-").map(Number);
  return new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, d)))
    .replace(/\./g, "");
}

/** "lunes 7:00 · miércoles 7:00", con lunes primero. */
export function horarioTexto(bloques: SlotRef[]): string {
  return [...bloques]
    .sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.hour - b.hour)
    .map((b) => `${DIAS[b.weekday]} ${b.hour}:00`)
    .join(" · ");
}

type FilaUsuario = {
  id: string;
  fullName: string;
  email: string;
  role?: string;
  extraRoles?: string[];
  deletedAt?: string | null;
  disabledAt?: string | null;
};
const esProfe = (u: FilaUsuario) => (u.role === "teacher" || !!u.extraRoles?.includes("teacher")) && !u.deletedAt && !u.disabledAt;

/** Busca una cuenta de estudiante por nombre o correo y deja elegir una. */
function BuscadorEstudiante({
  valor,
  onChange,
  etiqueta,
  ayuda,
}: {
  valor: { id: string; fullName: string; email: string } | null;
  onChange: (u: { id: string; fullName: string; email: string } | null) => void;
  etiqueta: string;
  ayuda?: string;
}) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const busca = debounced.length >= 2 && !valor;
  const resQ = useQuery({
    queryKey: ["admin", "users", "buscar", debounced],
    queryFn: () => adminApi.users(debounced) as unknown as Promise<FilaUsuario[]>,
    enabled: busca,
  });
  const alumnos = (resQ.data ?? []).filter((u) => u.role === "student" && !u.deletedAt).slice(0, 6);

  return (
    <div>
      <span className={labelCls}>{etiqueta}</span>
      {valor ? (
        <div className="mt-1 flex min-h-11 items-center justify-between gap-2 border-2 border-brand-ink bg-brand-cream-soft px-3 py-1.5 text-sm text-brand-ink">
          <span className="min-w-0 truncate">
            <b>{valor.fullName}</b> <span className="text-brand-ink/70">· {valor.email}</span>
          </span>
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label={`Quitar a ${valor.fullName}`}
            className={cn("inline-flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-white", focusRing)}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <>
          <div className="relative mt-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-brand-ink" aria-hidden="true" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Escribe el nombre o el correo"
              aria-label={etiqueta}
              className={cn(inputCls, "pl-9")}
            />
          </div>
          {busca ? (
            <ul className="mt-1 border-2 border-brand-ink bg-white" aria-label="Resultados">
              {resQ.isLoading ? (
                <li className="px-3 py-2 text-sm text-brand-ink/70">Buscando…</li>
              ) : resQ.isError ? (
                <li className="px-3 py-2 text-sm font-semibold text-red-800">No se pudo buscar. Intenta de nuevo.</li>
              ) : alumnos.length === 0 ? (
                <li className="px-3 py-2 text-sm text-brand-ink/70">Ninguna cuenta de estudiante coincide.</li>
              ) : (
                alumnos.map((u) => (
                  <li key={u.id} className="border-t border-brand-ink/15 first:border-t-0">
                    <button
                      type="button"
                      onClick={() => {
                        onChange({ id: u.id, fullName: u.fullName, email: u.email });
                        setQ("");
                      }}
                      className={cn("block min-h-11 w-full px-3 py-2 text-left text-sm text-brand-ink hover:bg-brand-cream-soft", focusRing)}
                    >
                      <b>{u.fullName}</b> <span className="text-brand-ink/70">· {u.email}</span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </>
      )}
      {ayuda ? <p className="mt-1 text-xs text-brand-ink/70">{ayuda}</p> : null}
    </div>
  );
}

const textoDescuento = (p: { discountType: string; discountValue: number }) =>
  p.discountType === "PERCENT" ? `${p.discountValue}%` : p.discountType === "USD" ? `${p.discountValue} USD` : `$${p.discountValue.toLocaleString("es-CO")}`;

/**
 * Crea una reserva de cupo: el admin aparta profesor y horario semanal para
 * alguien que todavía no paga. Solo se ofrecen las horas libres del profesor;
 * el servidor vuelve a validar todo (choques duros bloquean, la disponibilidad
 * sin pintar solo avisa).
 */
export function NuevaReservaDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const hoy = hoyBogota();
  const plansQ = useQuery({ queryKey: ["admin", "plans"], queryFn: () => adminApi.plans(), enabled: open });
  const promosQ = useQuery({ queryKey: ["admin", "promos"], queryFn: () => adminApi.promos(), enabled: open });
  const usersQ = useQuery({
    queryKey: ["admin", "users", "todos"],
    queryFn: () => adminApi.users() as unknown as Promise<FilaUsuario[]>,
    enabled: open,
    staleTime: 60_000,
  });
  const cfgQ = useQuery({ queryKey: ["schedule", "config"], queryFn: () => scheduleApi.config(), enabled: open });
  const libresQ = useQuery({
    queryKey: ["admin", "availability"],
    queryFn: () => scheduleApi.adminAllAvailability(),
    enabled: open,
    staleTime: 0,
  });

  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");
  const [cuenta, setCuenta] = useState<{ id: string; fullName: string; email: string } | null>(null);
  const [planId, setPlanId] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [blocks, setBlocks] = useState<SlotRef[]>([]);
  const [inicio, setInicio] = useState("");
  const [hasta, setHasta] = useState("");
  const [hastaEditado, setHastaEditado] = useState(false);
  const [promotionId, setPromotionId] = useState("");
  const [nota, setNota] = useState("");
  const [error, setError] = useState<string | null>(null);

  const planes = (plansQ.data ?? []).filter((p: any) => p.isActive !== false);
  const plan = planes.find((p: any) => p.id === planId);
  const need: number = plan?.daysPerWeek ?? 0;
  const profes = useMemo(
    () => (usersQ.data ?? []).filter(esProfe).sort((a, b) => a.fullName.localeCompare(b.fullName, "es")),
    [usersQ.data],
  );
  // Promos que aplican al plan elegido (una compra nueva).
  const promos = (promosQ.data ?? []).filter(
    (p) => p.isActive && (!planId || p.planIds.length === 0 || p.planIds.includes(planId)) && p.appliesToNew,
  );

  const durationMin = cfgQ.data?.durationMin ?? 50;
  const span = Math.max(1, Math.ceil(durationMin / 60));
  const disponibles = useMemo(() => {
    const libres = new Set<string>();
    if (!teacherId) return libres;
    for (const r of libresQ.data ?? []) {
      if (r.teacherId !== teacherId) continue;
      const desde = parseInt(r.startsAt.split(":")[0] ?? "0", 10);
      const fin = parseInt(r.endsAt.split(":")[0] ?? "0", 10);
      for (let h = desde; h < fin; h++) libres.add(`${r.weekday}:${h}`);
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
    // "Guardar hasta" acompaña al inicio mientras nadie lo toque a mano.
    if (!hastaEditado) setHasta(v);
    setError(null);
  }

  function reiniciar() {
    setNombre("");
    setTelefono("");
    setCuenta(null);
    setPlanId("");
    setTeacherId("");
    setBlocks([]);
    setInicio("");
    setHasta("");
    setHastaEditado(false);
    setPromotionId("");
    setNota("");
    setError(null);
  }

  const m = useMutation({
    mutationFn: () =>
      adminApi.crearReserva({
        nombre: nombre.trim(),
        telefono: telefono.trim() || undefined,
        userId: cuenta?.id,
        planId,
        teacherId,
        blocks,
        startsOn: inicio,
        holdUntil: hasta || inicio,
        promotionId: promotionId || undefined,
        nota: nota.trim() || undefined,
      }),
    onSuccess: ({ avisos }) => {
      qc.invalidateQueries({ queryKey: ["admin", "reservas"] });
      qc.invalidateQueries({ queryKey: ["admin", "availability"] });
      toast.success("Cupo reservado. Ya puedes copiar su link de pago.");
      for (const a of avisos ?? []) toast.warning(a, { duration: 9000 });
      reiniciar();
      onOpenChange(false);
    },
    onError: (e: unknown) => setError(e instanceof Error ? e.message : "No se pudo reservar el cupo"),
  });

  const holdValido = !!(hasta || inicio) && (hasta || inicio) >= hoy;
  const listo =
    nombre.trim().length >= 2 && !!planId && !!teacherId && need > 0 && blocks.length === need && !!inicio && holdValido && !m.isPending;

  function cerrar(o: boolean) {
    if (m.isPending) return;
    onOpenChange(o);
    if (!o) setError(null);
  }

  return (
    <Dialog open={open} onOpenChange={cerrar}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Reservar un cupo</DialogTitle>
          <DialogDescription>
            Aparta profesor y horario para alguien que todavía no paga. El cupo queda ocupado para todos hasta que pague, lo canceles o llegue la fecha de “Guardar hasta”.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className={labelCls}>
            <span className="mb-1 block">Nombre de la persona</span>
            <input value={nombre} onChange={(e) => setNombre(e.target.value)} maxLength={120} autoComplete="off" className={inputCls} />
          </label>
          <label className={labelCls}>
            <span className="mb-1 block">Celular (opcional, para WhatsApp)</span>
            <input value={telefono} onChange={(e) => setTelefono(e.target.value)} maxLength={30} inputMode="tel" autoComplete="off" className={inputCls} />
          </label>
          <div className="sm:col-span-2">
            <BuscadorEstudiante
              etiqueta="Cuenta de exalumno (opcional)"
              valor={cuenta}
              onChange={(u) => {
                setCuenta(u);
                if (u && !nombre.trim()) setNombre(u.fullName);
              }}
              ayuda="Si ya tiene cuenta, vincúlala. Si no, se crea sola cuando pague."
            />
          </div>
          <label className={labelCls}>
            <span className="mb-1 block">Plan</span>
            <select
              value={planId}
              onChange={(e) => {
                setPlanId(e.target.value);
                setBlocks([]);
                setPromotionId("");
                setError(null);
              }}
              className={inputCls}
            >
              <option value="">{plansQ.isLoading ? "Cargando…" : "Selecciona…"}</option>
              {planes.map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.daysPerWeek} días
                </option>
              ))}
            </select>
          </label>
          <label className={labelCls}>
            <span className="mb-1 block">Promoción (opcional)</span>
            <select value={promotionId} onChange={(e) => setPromotionId(e.target.value)} className={inputCls} disabled={!planId}>
              <option value="">Sin promoción fija</option>
              {promos.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {textoDescuento(p)}
                  {p.audience === "LINK" && p.code ? ` · código ${p.code}` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className={cn(labelCls, "sm:col-span-2")}>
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
              <option value="">{usersQ.isLoading ? "Cargando…" : "Selecciona…"}</option>
              {profes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.fullName}
                </option>
              ))}
            </select>
          </label>
          <label className={labelCls}>
            <span className="mb-1 block">Empieza el</span>
            <input type="date" value={inicio} min={hoy} onChange={(e) => cambiarInicio(e.target.value)} className={inputCls} />
          </label>
          <label className={labelCls}>
            <span className="mb-1 block">Guardar hasta</span>
            <input
              type="date"
              value={hasta}
              min={hoy}
              onChange={(e) => {
                setHasta(e.target.value);
                setHastaEditado(true);
                setError(null);
              }}
              className={inputCls}
            />
            <span className="mt-1 block text-xs font-normal text-brand-ink/70">El cupo se libera solo al terminar ese día.</span>
          </label>
        </div>

        <div>
          <p className="mb-2 text-xs font-bold text-brand-ink">
            Horario semanal{need ? ` · ${blocks.length}/${need} franja(s) de ${durationMin} min` : ""}
          </p>
          {!planId || !teacherId ? (
            <p className="border-2 border-dashed border-brand-ink/40 p-4 text-sm text-brand-ink/70">
              Elige primero el plan y el profesor: solo se muestran las horas que tiene libres.
            </p>
          ) : cfgQ.isLoading || libresQ.isLoading ? (
            <p className="text-sm text-brand-ink/70">Cargando horas libres…</p>
          ) : !cfgQ.data ? (
            <p className="text-sm font-semibold text-red-800">No se pudo cargar el horario.</p>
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
          {blocks.length > 0 ? <p className="mt-2 text-xs capitalize text-brand-ink/80">{horarioTexto(blocks)}</p> : null}
        </div>

        <label className={labelCls}>
          <span className="mb-1 block">Nota interna (opcional)</span>
          <input value={nota} onChange={(e) => setNota(e.target.value)} maxLength={500} className={inputCls} />
        </label>

        {!holdValido && (hasta || inicio) ? (
          <p className="text-xs font-semibold text-red-800">“Guardar hasta” no puede ser una fecha pasada.</p>
        ) : null}
        {error ? (
          <p role="alert" className="border-2 border-red-700 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <button type="button" onClick={() => cerrar(false)} disabled={m.isPending} className={btnLight}>
            Cancelar
          </button>
          <button type="button" onClick={() => m.mutate()} disabled={!listo} className={btnInk}>
            {m.isPending ? "Reservando…" : "Reservar cupo"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Ya pagó por otro lado": las franjas pasan a una cuenta de estudiante existente. */
export function YaPagoDialog({
  reserva,
  onOpenChange,
}: {
  reserva: ReservaCupo | null;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const [cuenta, setCuenta] = useState<{ id: string; fullName: string; email: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCuenta(reserva?.user ?? null);
    setError(null);
  }, [reserva?.id]);

  const m = useMutation({
    mutationFn: () => adminApi.reservaPagada(reserva!.id, cuenta!.id),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["admin"] });
      qc.invalidateQueries({ queryKey: ["schedule"] });
      toast.success(
        r.suscripcionActiva
          ? `Horario asignado y ${r.clasesCreadas} clase(s) creadas desde el inicio.`
          : "Horario asignado. Activa su plan desde la ficha del alumno para generar las clases.",
        { duration: 8000 },
      );
      onOpenChange(false);
    },
    onError: (e: unknown) => setError(e instanceof Error ? e.message : "No se pudo marcar como pagada"),
  });

  return (
    <Dialog open={!!reserva} onOpenChange={(o) => !m.isPending && onOpenChange(o)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Ya pagó por otro lado</DialogTitle>
          <DialogDescription>
            {reserva
              ? `El horario de ${reserva.nombre} (${horarioTexto(reserva.bloques)}) pasa a ser el de la cuenta que elijas, con ${reserva.teacher.fullName}. El plan lo activas tú como siempre.`
              : ""}
          </DialogDescription>
        </DialogHeader>
        <BuscadorEstudiante etiqueta="Cuenta del estudiante" valor={cuenta} onChange={setCuenta} />
        {error ? (
          <p role="alert" className="border-2 border-red-700 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <button type="button" onClick={() => onOpenChange(false)} disabled={m.isPending} className={btnLight}>
            Cancelar
          </button>
          <button type="button" onClick={() => m.mutate()} disabled={!cuenta || m.isPending} className={btnInk}>
            {m.isPending ? "Asignando…" : "Asignar horario a la cuenta"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Cambia "Guardar hasta" de una reserva vigente. */
export function ExtenderDialog({
  reserva,
  onOpenChange,
}: {
  reserva: ReservaCupo | null;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const hoy = hoyBogota();
  const [fecha, setFecha] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFecha(reserva?.holdUntil ?? "");
    setError(null);
  }, [reserva?.id]);

  const m = useMutation({
    mutationFn: () => adminApi.extenderReserva(reserva!.id, fecha),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "reservas"] });
      toast.success("Fecha actualizada");
      onOpenChange(false);
    },
    onError: (e: unknown) => setError(e instanceof Error ? e.message : "No se pudo extender la reserva"),
  });

  return (
    <Dialog open={!!reserva} onOpenChange={(o) => !m.isPending && onOpenChange(o)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Extender la reserva</DialogTitle>
          <DialogDescription>
            {reserva ? `El cupo de ${reserva.nombre} se guarda hasta el ${fechaCorta(reserva.holdUntil)}. Elige la nueva fecha.` : ""}
          </DialogDescription>
        </DialogHeader>
        <label className={labelCls}>
          <span className="mb-1 block">Guardar hasta</span>
          <input type="date" value={fecha} min={hoy} onChange={(e) => setFecha(e.target.value)} className={inputCls} />
        </label>
        {error ? (
          <p role="alert" className="border-2 border-red-700 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <button type="button" onClick={() => onOpenChange(false)} disabled={m.isPending} className={btnLight}>
            Cancelar
          </button>
          <button type="button" onClick={() => m.mutate()} disabled={!fecha || fecha < hoy || m.isPending} className={btnInk}>
            {m.isPending ? "Guardando…" : "Guardar fecha"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

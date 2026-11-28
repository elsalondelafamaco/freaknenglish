import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/lib/auth/AuthProvider";
import { labApi, type LabNivel } from "@/lib/api/endpoints";
import { cn } from "@/lib/utils";
import { Cargando, EstadoError, PageHeader, Vacio, cardPrimary, focusRing, tagNeutral } from "@/components/app/AppUi";
import { pillClass } from "@/components/teacher/TeacherUi";

/** Dónde vive el Lab: el alumno lo ve en /app y el profe en /teacher. */
export type LabBase = "/app/lab" | "/teacher/lab";

const NIVELES: { id: LabNivel; label: string }[] = [
  { id: "beginner", label: "Básico" },
  { id: "intermediate", label: "Intermedio" },
];

/**
 * Dentro de cada nivel hay dos secciones. La sección sale del tema del juego:
 * tema "Listening" → Listening; cualquier otro tema (o ninguno) → la general.
 */
type LabSeccion = "general" | "listening";

const SECCIONES: Record<LabNivel, { id: LabSeccion; label: string }[]> = {
  beginner: [
    { id: "general", label: "Vocabulario" },
    { id: "listening", label: "Listening" },
  ],
  intermediate: [
    { id: "general", label: "Vocabulary & Grammar" },
    { id: "listening", label: "Listening" },
  ],
};

function esListening(topic: string | null | undefined): boolean {
  return (topic ?? "").trim().toLowerCase() === "listening";
}

function seccionDe(topic: string | null | undefined): LabSeccion {
  return esListening(topic) ? "listening" : "general";
}

// Nivel y sección elegidos sobreviven a abrir un juego y volver (con decenas de
// juegos, volver siempre al inicio obligaba a buscar de nuevo).
const CLAVE_FILTRO = "freakn.lab.filtro";

function leerFiltro(): { nivel?: LabNivel; seccion?: LabSeccion } {
  try {
    const raw = window.sessionStorage.getItem(CLAVE_FILTRO);
    if (!raw) return {};
    const f = JSON.parse(raw);
    return {
      nivel: f?.nivel === "beginner" || f?.nivel === "intermediate" ? f.nivel : undefined,
      seccion: f?.seccion === "general" || f?.seccion === "listening" ? f.seccion : undefined,
    };
  } catch {
    return {};
  }
}

function guardarFiltro(nivel: LabNivel, seccion: LabSeccion) {
  try {
    window.sessionStorage.setItem(CLAVE_FILTRO, JSON.stringify({ nivel, seccion }));
  } catch {
    /* modo privado: no pasa nada */
  }
}

/**
 * Freakn Lab: juegos de vocabulario para practicar cuando quieras. No pide
 * habilitación del profe, no guarda puntajes y no cuenta como avance. Los dos
 * niveles se pueden abrir siempre (a diferencia de Aprender). El profe ve la
 * misma lista, solo para consultar o usarla en clase: editar es del admin.
 */
export function LabLista({ base, intro }: { base: LabBase; intro: ReactNode }) {
  const { user } = useAuth();
  const [nivel, setNivel] = useState<LabNivel>(
    () => leerFiltro().nivel ?? (user?.level === "intermediate" || user?.level === "advanced" ? "intermediate" : "beginner"),
  );
  const [seccion, setSeccion] = useState<LabSeccion>(() => leerFiltro().seccion ?? "general");
  const juegosQ = useQuery({ queryKey: ["lab", "juegos"], queryFn: () => labApi.juegos() });

  const elegir = (n: LabNivel, s: LabSeccion) => {
    setNivel(n);
    setSeccion(s);
    guardarFiltro(n, s);
  };

  const todos = juegosQ.data ?? [];
  const delNivel = todos.filter((j) => j.level === nivel);
  // El filtro conserva el orden que dejó el admin.
  const juegos = delNivel.filter((j) => seccionDe(j.topic) === seccion);
  const secciones = SECCIONES[nivel];
  const nombreNivel = NIVELES.find((n) => n.id === nivel)!.label;
  const nombreSeccion = secciones.find((s) => s.id === seccion)!.label;
  const cargado = !juegosQ.isLoading && !juegosQ.isError;

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader eyebrowText="Práctica libre" title="Freakn Lab" highlight="Lab">
        {intro}
      </PageHeader>

      <div className="flex flex-col gap-3">
        <div role="group" aria-label="Nivel" className="flex flex-wrap gap-2">
          {NIVELES.map((n) => (
            <button key={n.id} type="button" aria-pressed={nivel === n.id} onClick={() => elegir(n.id, seccion)} className={pillClass(nivel === n.id)}>
              {n.label}
              {cargado ? <span className="text-[11px] font-semibold opacity-80">({todos.filter((j) => j.level === n.id).length})</span> : null}
            </button>
          ))}
        </div>

        <div role="group" aria-label="Sección" className="flex flex-wrap items-center gap-2 border-t-2 border-dashed border-brand-ink/20 pt-3">
          {secciones.map((s) => (
            <button key={s.id} type="button" aria-pressed={seccion === s.id} onClick={() => elegir(nivel, s.id)} className={pillClass(seccion === s.id)}>
              {s.label}
              {cargado ? <span className="text-[11px] font-semibold opacity-80">({delNivel.filter((j) => seccionDe(j.topic) === s.id).length})</span> : null}
            </button>
          ))}
        </div>
      </div>

      {juegosQ.isLoading ? (
        <Cargando>Cargando juegos…</Cargando>
      ) : juegosQ.isError ? (
        <EstadoError onRetry={() => void juegosQ.refetch()}>
          No pudimos cargar los juegos. Revisa tu conexión e inténtalo de nuevo.
        </EstadoError>
      ) : juegos.length === 0 ? (
        <Vacio titulo="Pronto habrá juegos">
          {`Todavía no hay juegos de ${nombreSeccion} en nivel ${nombreNivel.toLowerCase()}. Mientras tanto, prueba otra sección.`}
        </Vacio>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {juegos.map((j) => (
            <li key={j.id}>
              <Link
                to={`${base}/$gameId`}
                params={{ gameId: j.id }}
                className={cn(cardPrimary, "flex min-h-32 flex-col justify-between gap-4 p-4 no-underline press-hard md:p-5", focusRing)}
              >
                <div>
                  {/* En Listening el tema sería "Listening" en todas: no aporta. */}
                  {j.topic && !esListening(j.topic) ? <span className={tagNeutral}>{j.topic}</span> : null}
                  <p className={cn("font-display text-[22px] font-extrabold uppercase leading-[1.05] tracking-[-0.01em] text-brand-ink", j.topic && !esListening(j.topic) ? "mt-2.5" : "")}>
                    {j.title}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 font-display text-[13px] font-extrabold uppercase tracking-[0.04em] text-brand-ink">
                  Jugar <ArrowRight className="size-4" aria-hidden="true" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

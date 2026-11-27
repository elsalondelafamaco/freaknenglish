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
 * Freakn Lab: juegos de vocabulario para practicar cuando quieras. No pide
 * habilitación del profe, no guarda puntajes y no cuenta como avance. Los dos
 * niveles se pueden abrir siempre (a diferencia de Aprender). El profe ve la
 * misma lista, solo para consultar o usarla en clase: editar es del admin.
 */
export function LabLista({ base, intro }: { base: LabBase; intro: ReactNode }) {
  const { user } = useAuth();
  const [nivel, setNivel] = useState<LabNivel>(user?.level === "intermediate" || user?.level === "advanced" ? "intermediate" : "beginner");
  const juegosQ = useQuery({ queryKey: ["lab", "juegos"], queryFn: () => labApi.juegos() });

  const todos = juegosQ.data ?? [];
  const juegos = todos.filter((j) => j.level === nivel);
  const nombreNivel = NIVELES.find((n) => n.id === nivel)!.label;

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader eyebrowText="Práctica libre" title="Freakn Lab" highlight="Lab">
        {intro}
      </PageHeader>

      <div role="group" aria-label="Nivel" className="flex flex-wrap gap-2">
        {NIVELES.map((n) => (
          <button key={n.id} type="button" aria-pressed={nivel === n.id} onClick={() => setNivel(n.id)} className={pillClass(nivel === n.id)}>
            {n.label}
            {!juegosQ.isLoading && !juegosQ.isError ? (
              <span className="text-[11px] font-semibold opacity-80">({todos.filter((j) => j.level === n.id).length})</span>
            ) : null}
          </button>
        ))}
      </div>

      {juegosQ.isLoading ? (
        <Cargando>Cargando juegos…</Cargando>
      ) : juegosQ.isError ? (
        <EstadoError onRetry={() => void juegosQ.refetch()}>
          No pudimos cargar los juegos. Revisa tu conexión e inténtalo de nuevo.
        </EstadoError>
      ) : juegos.length === 0 ? (
        <Vacio titulo="Pronto habrá juegos">
          {`Todavía no hay juegos de nivel ${nombreNivel.toLowerCase()}. Mientras tanto, prueba el otro nivel.`}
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
                  {j.topic ? <span className={tagNeutral}>{j.topic}</span> : null}
                  <p className={cn("font-display text-[22px] font-extrabold uppercase leading-[1.05] tracking-[-0.01em] text-brand-ink", j.topic ? "mt-2.5" : "")}>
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

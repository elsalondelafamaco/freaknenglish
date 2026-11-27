import { useEffect, useId, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { adminApi, type LabJuegoAdmin, type LabJuegoInput, type LabNivel } from "@/lib/api/endpoints";
import { prepararHtmlJuego, SANDBOX_JUEGO } from "@/lib/lab/labHtml";
import { cn } from "@/lib/utils";
import { Cargando, EstadoError, Interruptor, PageHeader, Vacio, btnChip, btnChipInk, cardPlain, focusRing } from "@/components/app/AppUi";
import { ChipEstado, Segmentado, ayudaCampo, labelCampo } from "@/components/admin/AdminUi";
import { btnRow, inputBase } from "@/components/teacher/TeacherUi";

export const Route = createFileRoute("/_authenticated/admin/lab")({
  head: () => ({ meta: [{ title: "Freakn Lab — Admin Freakn'" }] }),
  component: AdminLab,
});

const NIVELES: { valor: LabNivel; texto: string }[] = [
  { valor: "beginner", texto: "Básico" },
  { valor: "intermediate", texto: "Intermedio" },
];
const nombreNivel = (n: LabNivel) => NIVELES.find((x) => x.valor === n)!.texto;

/** Mismo tope que el backend (2 MB). */
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const bytesDe = (s: string) => new TextEncoder().encode(s).length;
const enMb = (b: number) => (b / (1024 * 1024)).toFixed(2).replace(/\.?0+$/, "");

// ─── Formulario ─────────────────────────────────────────────────────────────
function JuegoForm({ id, nivelInicial, onTerminar }: { id: string | null; nivelInicial: LabNivel; onTerminar: () => void }) {
  const qc = useQueryClient();
  // Al editar hay que traer el HTML: el listado no lo incluye.
  const juegoQ = useQuery({
    queryKey: ["admin", "lab", "juego", id],
    queryFn: () => adminApi.labJuego(id!),
    enabled: !!id,
    // El HTML pesa: no se reutiliza una copia vieja al reabrir.
    gcTime: 0,
    staleTime: 0,
  });

  if (id && juegoQ.isLoading) return <Cargando>Cargando el juego…</Cargando>;
  if (id && (juegoQ.isError || !juegoQ.data)) {
    return (
      <EstadoError onRetry={() => void juegoQ.refetch()}>
        No pudimos cargar el juego.
      </EstadoError>
    );
  }
  const j = juegoQ.data;
  return (
    <JuegoCampos
      key={id ?? "nuevo"}
      inicial={{
        title: j?.title ?? "",
        level: j?.level ?? nivelInicial,
        topic: j?.topic ?? "",
        html: j?.html ?? "",
      }}
      publicado={j?.isPublished ?? false}
      id={id}
      qc={qc}
      onTerminar={onTerminar}
    />
  );
}

function JuegoCampos({
  inicial,
  publicado,
  id,
  qc,
  onTerminar,
}: {
  inicial: { title: string; level: LabNivel; topic: string; html: string };
  publicado: boolean;
  id: string | null;
  qc: ReturnType<typeof useQueryClient>;
  onTerminar: () => void;
}) {
  const [title, setTitle] = useState(inicial.title);
  const [level, setLevel] = useState<LabNivel>(inicial.level);
  const [topic, setTopic] = useState(inicial.topic);
  const [html, setHtml] = useState(inicial.html);
  const [ancho, setAncho] = useState<"celular" | "ancho">("celular");
  const [vistaHtml, setVistaHtml] = useState(inicial.html);
  const idArchivo = useId();

  // La vista previa se actualiza al dejar de escribir: un HTML de cientos de KB
  // remontado en cada tecla congelaría el editor.
  useEffect(() => {
    const t = window.setTimeout(() => setVistaHtml(html), 500);
    return () => window.clearTimeout(t);
  }, [html]);

  const guardarM = useMutation({
    mutationFn: (body: LabJuegoInput) => (id ? adminApi.actualizarLabJuego(id, body) : adminApi.crearLabJuego(body)),
    onSuccess: (_r, body) => {
      toast.success(body.isPublished === true ? "Juego publicado" : body.isPublished === false ? "Juego guardado (oculto)" : "Juego guardado");
      void qc.invalidateQueries({ queryKey: ["admin", "lab"] });
      void qc.invalidateQueries({ queryKey: ["lab"] });
      onTerminar();
    },
    onError: (e: any) => toast.error(e?.message ?? "No se pudo guardar"),
  });

  const bytes = bytesDe(html);

  /** `publicar`: true = publicar, false = ocultar, undefined = no tocar el estado. */
  function enviar(publicar?: boolean) {
    const t = title.trim();
    if (t.length < 2 || t.length > 120) return void toast.error("El título debe tener entre 2 y 120 caracteres.");
    if (topic.trim().length > 80) return void toast.error("El tema admite hasta 80 caracteres.");
    if (!html.trim()) return void toast.error("Pega el HTML del juego o sube un archivo .html.");
    if (bytes > MAX_HTML_BYTES) return void toast.error(`El HTML pesa ${enMb(bytes)} MB y el máximo es 2 MB.`);
    guardarM.mutate({
      title: t,
      level,
      topic: topic.trim() || null,
      html,
      ...(publicar === undefined ? {} : { isPublished: publicar }),
    });
  }

  async function alElegirArchivo(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = ""; // permite volver a elegir el mismo archivo
    if (!f) return;
    if (f.size > MAX_HTML_BYTES) return void toast.error(`El archivo pesa ${enMb(f.size)} MB y el máximo es 2 MB.`);
    try {
      setHtml(await f.text());
      if (!title.trim()) setTitle(f.name.replace(/\.html?$/i, "").replace(/[-_]+/g, " ").slice(0, 120));
      toast.success("Archivo cargado");
    } catch {
      toast.error("No se pudo leer el archivo.");
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          enviar();
        }}
        className="flex flex-col gap-4"
      >
        <section className={cn(cardPlain, "flex flex-col gap-4 p-5")}>
          <label className={labelCampo}>
            Título
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Match the word" className={cn(inputBase, "mt-1")} />
          </label>
          <div>
            <div className={labelCampo}>Nivel</div>
            <Segmentado className="mt-1" etiqueta="Nivel" valor={level} onChange={setLevel} opciones={NIVELES} />
            {id && level !== inicial.level ? <p className={ayudaCampo}>Al cambiar de nivel, el juego pasa al final del nuevo nivel.</p> : null}
          </div>
          <label className={labelCampo}>
            Tema (opcional)
            <input value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={80} placeholder="Animals, Food, Verbs…" className={cn(inputBase, "mt-1")} />
          </label>
        </section>

        <section className={cn(cardPlain, "flex flex-col gap-3 p-5")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="lab-html" className={labelCampo}>
              HTML del juego
            </label>
            <input id={idArchivo} type="file" accept=".html,.htm,text/html" onChange={alElegirArchivo} className="sr-only" />
            <label htmlFor={idArchivo} className={cn(btnChip, "cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand-ink")}>
              <Upload className="size-3.5" aria-hidden="true" /> Subir archivo .html
            </label>
          </div>
          <textarea
            id="lab-html"
            value={html}
            onChange={(e) => setHtml(e.target.value)}
            spellCheck={false}
            rows={16}
            placeholder="<!doctype html>…"
            className={cn(inputBase, "min-h-64 resize-y py-2 font-mono text-xs leading-relaxed")}
          />
          <p className={cn(ayudaCampo, "mt-0", bytes > MAX_HTML_BYTES && "font-bold text-red-800")}>
            {enMb(bytes) || "0"} MB de 2 MB. El juego debe ser autocontenido (HTML, CSS y JS en un solo archivo). No guarda puntajes.
          </p>
        </section>

        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={guardarM.isPending} className={cn(btnChipInk, "min-w-32")}>
            {guardarM.isPending ? "Guardando…" : "Guardar"}
          </button>
          {publicado ? (
            <button type="button" disabled={guardarM.isPending} onClick={() => enviar(false)} className={btnChip}>
              Guardar y ocultar
            </button>
          ) : (
            <button type="button" disabled={guardarM.isPending} onClick={() => enviar(true)} className={btnChip}>
              Publicar
            </button>
          )}
          <button type="button" onClick={onTerminar} className={btnChip}>
            Cancelar
          </button>
        </div>
      </form>

      <section aria-label="Vista previa" className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className={labelCampo}>Vista previa</div>
          <Segmentado
            etiqueta="Ancho de la vista previa"
            valor={ancho}
            onChange={setAncho}
            opciones={[
              { valor: "celular", texto: "Celular" },
              { valor: "ancho", texto: "Ancho" },
            ]}
          />
        </div>
        <div className="border-2 border-brand-ink bg-brand-cream-soft p-3">
          {vistaHtml.trim() ? (
            <iframe
              // Remonta con el HTML: así un juego a medio jugar no se queda con el estado viejo.
              key={vistaHtml}
              title="Vista previa del juego"
              srcDoc={prepararHtmlJuego(vistaHtml)}
              sandbox={SANDBOX_JUEGO}
              className={cn("mx-auto block h-[640px] max-h-[75dvh] border-2 border-brand-ink bg-white", ancho === "celular" ? "w-[375px] max-w-full" : "w-full")}
            />
          ) : (
            <p className="py-16 text-center text-sm text-brand-ink/70">Pega el HTML o sube un archivo para verlo aquí.</p>
          )}
        </div>
      </section>
    </div>
  );
}

// ─── Pantalla ───────────────────────────────────────────────────────────────
function AdminLab() {
  const qc = useQueryClient();
  const juegosQ = useQuery({ queryKey: ["admin", "lab", "juegos"], queryFn: () => adminApi.labJuegos() });
  const [nivel, setNivel] = useState<LabNivel>("beginner");
  // null = lista; "nuevo" = formulario vacío; un id = editando.
  const [editando, setEditando] = useState<null | "nuevo" | string>(null);

  const refrescar = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "lab"] });
    void qc.invalidateQueries({ queryKey: ["lab"] });
  };
  const errorDe = (e: any) => toast.error(e?.message ?? "Error");

  const publicarM = useMutation({
    mutationFn: (v: { id: string; isPublished: boolean }) => adminApi.actualizarLabJuego(v.id, { isPublished: v.isPublished }),
    onSuccess: refrescar,
    onError: errorDe,
  });
  const borrarM = useMutation({
    mutationFn: (id: string) => adminApi.borrarLabJuego(id),
    onSuccess: () => {
      toast.success("Juego eliminado");
      refrescar();
    },
    onError: errorDe,
  });
  const ordenM = useMutation({
    mutationFn: (v: { level: LabNivel; ids: string[] }) => adminApi.reordenarLab(v.level, v.ids),
    onSuccess: refrescar,
    onError: errorDe,
  });

  const todos = juegosQ.data ?? [];
  const delNivel = todos.filter((j) => j.level === nivel);

  function mover(i: number, delta: -1 | 1) {
    const ids = delNivel.map((j) => j.id);
    const k = i + delta;
    if (k < 0 || k >= ids.length) return;
    [ids[i], ids[k]] = [ids[k], ids[i]];
    ordenM.mutate({ level: nivel, ids });
  }

  if (editando) {
    const nuevo = editando === "nuevo";
    const actual = nuevo ? null : todos.find((j) => j.id === editando);
    return (
      <div className="flex flex-col gap-8">
        <PageHeader
          eyebrowText={nuevo ? "Admin · Oferta · Freakn Lab" : `Admin · Oferta · ${actual?.title ?? "Freakn Lab"}`}
          title={nuevo ? "Nuevo juego" : "Editar juego"}
          highlight={nuevo ? "Nuevo" : "Editar"}
        />
        <JuegoForm id={nuevo ? null : editando} nivelInicial={nivel} onTerminar={() => setEditando(null)} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrowText="Admin · Oferta"
        title="Freakn Lab"
        highlight="Lab"
        aside={
          <button type="button" onClick={() => setEditando("nuevo")} className={btnChipInk}>
            <Plus className="size-3.5" aria-hidden="true" /> Nuevo juego
          </button>
        }
      >
        Juegos de vocabulario en HTML para práctica libre. Los alumnos con plan activo ven los publicados; no guardan puntajes ni cuentan como avance.
      </PageHeader>

      <Segmentado
        etiqueta="Nivel"
        valor={nivel}
        onChange={setNivel}
        opciones={NIVELES.map((n) => ({
          valor: n.valor,
          texto: `${n.texto} (${todos.filter((j) => j.level === n.valor).length})`,
        }))}
      />

      {juegosQ.isLoading ? (
        <Cargando>Cargando juegos…</Cargando>
      ) : juegosQ.isError ? (
        <EstadoError onRetry={() => void juegosQ.refetch()}>No pudimos cargar los juegos.</EstadoError>
      ) : delNivel.length === 0 ? (
        <Vacio
          titulo={`Sin juegos de nivel ${nombreNivel(nivel).toLowerCase()}`}
          accion={
            <button type="button" onClick={() => setEditando("nuevo")} className={btnChipInk}>
              <Plus className="size-3.5" aria-hidden="true" /> Subir el primero
            </button>
          }
        >
          Sube un HTML y publícalo cuando esté listo.
        </Vacio>
      ) : (
        <ul className="flex flex-col gap-3">
          {delNivel.map((j, i) => (
            <FilaJuego
              key={j.id}
              juego={j}
              esPrimero={i === 0}
              esUltimo={i === delNivel.length - 1}
              ocupado={ordenM.isPending}
              onMover={(d) => mover(i, d)}
              onPublicar={(v) => publicarM.mutate({ id: j.id, isPublished: v })}
              publicando={publicarM.isPending && publicarM.variables?.id === j.id}
              onEditar={() => setEditando(j.id)}
              onBorrar={() => {
                if (window.confirm(`¿Eliminar el juego “${j.title}”? No se puede deshacer.`)) borrarM.mutate(j.id);
              }}
              borrando={borrarM.isPending}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function FilaJuego({
  juego: j,
  esPrimero,
  esUltimo,
  ocupado,
  onMover,
  onPublicar,
  publicando,
  onEditar,
  onBorrar,
  borrando,
}: {
  juego: LabJuegoAdmin;
  esPrimero: boolean;
  esUltimo: boolean;
  ocupado: boolean;
  onMover: (delta: -1 | 1) => void;
  onPublicar: (v: boolean) => void;
  publicando: boolean;
  onEditar: () => void;
  onBorrar: () => void;
  borrando: boolean;
}) {
  const idEtiqueta = useId();
  return (
    <li className={cn(cardPlain, "flex flex-wrap items-center gap-x-3 gap-y-2 p-4")}>
      <div className="flex shrink-0 flex-col">
        <button
          type="button"
          onClick={() => onMover(-1)}
          disabled={esPrimero || ocupado}
          aria-label={`Subir ${j.title}`}
          className={cn("inline-flex size-11 items-center justify-center rounded-full text-brand-ink hover:bg-brand-cream disabled:opacity-30", focusRing)}
        >
          <ArrowUp className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onMover(1)}
          disabled={esUltimo || ocupado}
          aria-label={`Bajar ${j.title}`}
          className={cn("inline-flex size-11 items-center justify-center rounded-full text-brand-ink hover:bg-brand-cream disabled:opacity-30", focusRing)}
        >
          <ArrowDown className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="min-w-0 flex-1 basis-48">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-display text-[17px] font-extrabold uppercase text-brand-ink">{j.title}</span>
          {/* Amarillo = atención: lo oculto es lo que el alumno NO ve. */}
          <ChipEstado atencion={!j.isPublished}>{j.isPublished ? "Publicado" : "Oculto"}</ChipEstado>
        </div>
        {j.topic ? <p className="mt-1 text-xs text-brand-ink/80">Tema: {j.topic}</p> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <span id={idEtiqueta} className="text-xs font-bold text-brand-ink">
          {j.isPublished ? "Visible" : "Oculto"}
          <span className="sr-only">{` — ${j.title}`}</span>
        </span>
        <Interruptor checked={j.isPublished} onChange={onPublicar} labelledBy={idEtiqueta} disabled={publicando} />
        <button type="button" onClick={onEditar} aria-label={`Editar ${j.title}`} className={btnRow}>
          <Pencil className="size-3.5" aria-hidden="true" /> Editar
        </button>
        <button
          type="button"
          onClick={onBorrar}
          disabled={borrando}
          aria-label={`Eliminar ${j.title}`}
          className={`${btnRow} !border-red-700 !text-red-800 hover:!bg-red-50`}
        >
          <Trash2 className="size-3.5" aria-hidden="true" /> Eliminar
        </button>
      </div>
    </li>
  );
}

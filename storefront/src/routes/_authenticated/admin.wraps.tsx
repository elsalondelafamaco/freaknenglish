import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Check, Copy, Download, Ellipsis, ExternalLink, Pencil, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { adminApi, type GrupoWrap, type Wrap } from "@/lib/api/endpoints";
import { Cargando, EstadoError, PageHeader, Vacio, btnChip, focusRing } from "@/components/app/AppUi";
import { Segmentado } from "@/components/admin/AdminUi";
import { SubirWraps } from "@/components/admin/SubirWraps";
import { btnRow, btnRowInk, inputBase, td, th } from "@/components/teacher/TeacherUi";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { linkDe, listaCsv, listaParaPegar, nombreGrupo } from "@/lib/wrap/archivos";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/admin/wraps")({
  head: () => ({ meta: [{ title: "Freakn' Wrap — Admin Freakn'" }] }),
  component: AdminWraps,
});

const CLAVE = ["admin", "wraps"];
const POR_TANDA = 50;
const sinTildes = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const btnIcono = cn(
  "inline-flex size-9 shrink-0 items-center justify-center rounded-full text-brand-ink transition-colors hover:bg-brand-cream hover:text-brand-ink data-[state=open]:bg-brand-cream",
  focusRing,
);
const opcionMenu = "min-h-10 cursor-pointer gap-2.5 rounded-none px-3 font-semibold text-brand-ink focus:bg-brand-cream focus:text-brand-ink";

async function copiar(texto: string) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    toast.error("El navegador no dejó copiar. Inténtalo de nuevo.");
    return false;
  }
}

function AdminWraps() {
  const qc = useQueryClient();
  const wrapsQ = useQuery({ queryKey: CLAVE, queryFn: () => adminApi.wraps() });
  const [filtro, setFiltro] = useState<"todos" | GrupoWrap>("todos");
  const [busca, setBusca] = useState("");
  const [visibles, setVisibles] = useState(POR_TANDA);
  // Los ya copiados quedan marcados: al enviar 88 mensajes es fácil perder el hilo.
  const [copiados, setCopiados] = useState<ReadonlySet<string>>(new Set());
  const [renombrando, setRenombrando] = useState<string | null>(null);

  const guardarEnLista = (w: Wrap) =>
    qc.setQueryData<Wrap[]>(CLAVE, (xs) => (xs ? [...xs.filter((x) => x.id !== w.id), w] : [w]));
  const errorDe = (e: any) => toast.error(e?.message ?? "No se pudo guardar");

  const editarM = useMutation({
    mutationFn: (v: { id: string; nombre?: string; grupo?: GrupoWrap }) =>
      adminApi.actualizarWrap(v.id, { nombre: v.nombre, grupo: v.grupo }),
    onSuccess: (w) => {
      guardarEnLista(w);
      setRenombrando(null);
      toast.success("Cambio guardado");
    },
    onError: errorDe,
  });
  const borrarM = useMutation({
    mutationFn: (id: string) => adminApi.borrarWrap(id),
    onSuccess: (_r, id) => {
      qc.setQueryData<Wrap[]>(CLAVE, (xs) => xs?.filter((x) => x.id !== id));
      toast.success("Wrap eliminado");
    },
    onError: errorDe,
  });

  const todos = useMemo(
    () => [...(wrapsQ.data ?? [])].sort((a, b) => a.nombre.localeCompare(b.nombre, "es")),
    [wrapsQ.data],
  );
  const cuantos = (g: GrupoWrap) => todos.filter((w) => w.grupo === g).length;
  const delGrupo = filtro === "todos" ? todos : todos.filter((w) => w.grupo === filtro);
  const q = sinTildes(busca.trim());
  const encontrados = q ? delGrupo.filter((w) => sinTildes(w.nombre).includes(q) || w.codigo.includes(q)) : delGrupo;
  const mostrados = encontrados.slice(0, visibles);

  async function copiarUno(w: Wrap) {
    if (await copiar(linkDe(w))) setCopiados((s) => new Set(s).add(w.id));
  }
  async function copiarTodos() {
    if (await copiar(listaParaPegar(delGrupo))) {
      toast.success(`${delGrupo.length} ${delGrupo.length === 1 ? "link copiado" : "links copiados"}, con el nombre de cada alumno`);
    }
  }
  function descargar() {
    const url = URL.createObjectURL(new Blob([listaCsv(delGrupo)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `freakn-wrap-2026${filtro === "todos" ? "" : `-${nombreGrupo(filtro).toLowerCase()}`}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const deQuienes = filtro === "todos" ? "todos los links" : `links de ${nombreGrupo(filtro).toLowerCase()}`;

  return (
    <div className="flex flex-col gap-7">
      <PageHeader
        title="Freakn' Wrap"
        highlight="Wrap"
        aside={
          <div className="flex flex-wrap gap-2 lg:shrink-0 lg:flex-nowrap">
            <button type="button" onClick={() => void copiarTodos()} disabled={!delGrupo.length} className={btnChip}>
              <Copy className="size-3.5" aria-hidden="true" /> Copiar {deQuienes}
            </button>
            <button type="button" onClick={descargar} disabled={!delGrupo.length} className={btnChip}>
              <Download className="size-3.5" aria-hidden="true" /> Descargar lista en Excel
            </button>
          </div>
        }
      >
        Sube los archivos y cada alumno queda con su propio link. Se abre sin cuenta y no aparece en Google.
      </PageHeader>

      {wrapsQ.isLoading ? (
        <Cargando>Cargando los Wraps…</Cargando>
      ) : wrapsQ.isError ? (
        <EstadoError onRetry={() => void wrapsQ.refetch()}>No pudimos cargar los Wraps.</EstadoError>
      ) : (
        <>
          <SubirWraps existentes={todos} onSubido={guardarEnLista} />

          {todos.length === 0 ? (
            <Vacio titulo="Todavía no hay links">Cuando subas los archivos, aquí sale el link de cada alumno para enviarlo por WhatsApp.</Vacio>
          ) : (
            <section aria-label="Links de los alumnos" className="flex flex-col gap-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Segmentado
                  etiqueta="Grupo"
                  valor={filtro}
                  onChange={(v) => {
                    setFiltro(v);
                    setVisibles(POR_TANDA);
                  }}
                  opciones={[
                    { valor: "todos", texto: `Todos (${todos.length})` },
                    { valor: "activo", texto: `Activos (${cuantos("activo")})` },
                    { valor: "exalumno", texto: `Exalumnos (${cuantos("exalumno")})` },
                  ]}
                />
                <div className="relative w-full sm:w-[270px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-brand-ink" aria-hidden="true" />
                  <input
                    type="search"
                    value={busca}
                    onChange={(e) => {
                      setBusca(e.target.value);
                      setVisibles(POR_TANDA);
                    }}
                    aria-label="Buscar alumno"
                    placeholder="Buscar alumno"
                    className={cn(inputBase, "pl-9")}
                  />
                </div>
              </div>

              {mostrados.length === 0 ? (
                <Vacio>{q ? `Ningún alumno coincide con “${busca.trim()}”.` : "Todavía no hay Wraps en este grupo."}</Vacio>
              ) : (
                <div className="overflow-x-auto border-2 border-brand-ink bg-white">
                  <table className="w-full min-w-[820px] border-collapse">
                    <thead>
                      <tr>
                        <th scope="col" className={cn(th, "w-[24%]")}>Alumno</th>
                        <th scope="col" className={cn(th, "w-[13%]")}>Grupo</th>
                        <th scope="col" className={th}>Link</th>
                        <th scope="col" className={cn(th, "w-[230px] text-right")}>Acciones</th>
                      </tr>
                    </thead>
                    <tbody>
                      {mostrados.map((w, i) => (
                        <Fila
                          key={w.id}
                          wrap={w}
                          primera={i === 0}
                          copiado={copiados.has(w.id)}
                          onCopiar={() => void copiarUno(w)}
                          renombrando={renombrando === w.id}
                          guardando={editarM.isPending}
                          onRenombrar={() => setRenombrando(w.id)}
                          onCancelar={() => setRenombrando(null)}
                          onNombre={(nombre) => editarM.mutate({ id: w.id, nombre })}
                          onGrupo={() => editarM.mutate({ id: w.id, grupo: w.grupo === "activo" ? "exalumno" : "activo" })}
                          onBorrar={() => {
                            if (window.confirm(`¿Eliminar el Wrap de ${w.nombre}? Su link deja de abrir y no se puede deshacer.`)) {
                              borrarM.mutate(w.id);
                            }
                          }}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {mostrados.length ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[13px] text-brand-ink/80">
                    {mostrados.length} de {encontrados.length} {encontrados.length === 1 ? "Wrap" : "Wraps"}
                  </p>
                  {encontrados.length > mostrados.length ? (
                    <button type="button" onClick={() => setVisibles((n) => n + POR_TANDA)} className={btnChip}>
                      Ver más
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function Fila({
  wrap: w,
  primera,
  copiado,
  onCopiar,
  renombrando,
  guardando,
  onRenombrar,
  onCancelar,
  onNombre,
  onGrupo,
  onBorrar,
}: {
  wrap: Wrap;
  primera: boolean;
  copiado: boolean;
  onCopiar: () => void;
  renombrando: boolean;
  guardando: boolean;
  onRenombrar: () => void;
  onCancelar: () => void;
  onNombre: (nombre: string) => void;
  onGrupo: () => void;
  onBorrar: () => void;
}) {
  const celda = cn(td, "py-2", primera && "border-t-0");
  const link = linkDe(w);
  return (
    <tr>
      <th scope="row" className={cn(celda, "text-left font-bold")}>
        {renombrando ? (
          <form
            className="flex flex-wrap items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              const nombre = String(new FormData(e.currentTarget).get("nombre") ?? "").trim();
              if (nombre) onNombre(nombre);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") onCancelar();
            }}
          >
            <input name="nombre" defaultValue={w.nombre} maxLength={120} autoFocus aria-label={`Nuevo nombre de ${w.nombre}`} className={cn(inputBase, "font-normal")} />
            <button type="submit" disabled={guardando} className={btnRowInk}>Guardar</button>
            <button type="button" onClick={onCancelar} className={btnRow}>Cancelar</button>
          </form>
        ) : (
          w.nombre
        )}
      </th>
      <td className={cn(celda, "text-brand-ink/70")}>{nombreGrupo(w.grupo)}</td>
      {/* Sin ligaduras: la tipografía convierte "2x9" en "2×9" y el código se lee mal. */}
      <td className={cn(celda, "text-[13px] [font-feature-settings:'calt'_0,'liga'_0] [overflow-wrap:anywhere]")}>
        {link.replace(/^https?:\/\//, "").replace(/[^/]+$/, "")}
        <strong>{`${w.codigo}-${w.slug}`}</strong>
      </td>
      <td className={celda}>
        <div className="flex items-center justify-end gap-1">
          <button
            type="button"
            onClick={onCopiar}
            aria-label={copiado ? `Link de ${w.nombre} copiado. Copiar otra vez` : `Copiar el link de ${w.nombre}`}
            className={cn(copiado ? btnRowInk : btnRow, "min-w-[118px]")}
          >
            {copiado ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
            {copiado ? "Copiado" : "Copiar link"}
          </button>
          <a href={link} target="_blank" rel="noreferrer" aria-label={`Ver el Wrap de ${w.nombre}`} title="Ver" className={btnIcono}>
            <ExternalLink className="size-4" aria-hidden="true" />
          </a>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label={`Más opciones de ${w.nombre}`} title="Más opciones" className={btnIcono}>
              <Ellipsis className="size-4" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="rounded-none border-2 border-brand-ink bg-white p-1 shadow-none">
              <DropdownMenuItem onSelect={onRenombrar} className={opcionMenu}>
                <Pencil aria-hidden="true" /> Cambiar nombre
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onGrupo} className={opcionMenu}>
                <ArrowLeftRight aria-hidden="true" /> Pasar a {w.grupo === "activo" ? "exalumnos" : "activos"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onBorrar} className={cn(opcionMenu, "text-red-800 focus:bg-red-50 focus:text-red-800")}>
                <Trash2 aria-hidden="true" /> Eliminar
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </td>
    </tr>
  );
}

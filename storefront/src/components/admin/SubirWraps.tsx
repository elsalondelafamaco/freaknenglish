import { useEffect, useId, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { SeccionTitulo, btnChip, btnChipInk, cardPrimary } from "@/components/app/AppUi";
import { Segmentado } from "@/components/admin/AdminUi";
import { inputBase } from "@/components/teacher/TeacherUi";
import { adminApi, type GrupoWrap, type Wrap } from "@/lib/api/endpoints";
import {
  MAX_WRAP_BYTES,
  archivosSoltados,
  claveArchivo,
  esBasura,
  nombreDesdeArchivo,
  nombreGrupo,
} from "@/lib/wrap/archivos";
import { cn } from "@/lib/utils";

type Estado = "espera" | "listo" | "reemplazado" | "sin_nombre" | "error";
type Item = { id: number; file: File; grupo: GrupoWrap; nombre: string | null; estado: Estado; mensaje?: string; reintentable?: boolean };

/** De a 3: con 88 archivos, uno por uno es lento y todos juntos tumban la conexión. */
const A_LA_VEZ = 3;

const enMb = (b: number) => (b / (1024 * 1024)).toFixed(1).replace(/\.0$/, "").replace(".", ",");

export function SubirWraps({ existentes, onSubido }: { existentes: Wrap[]; onSubido: (w: Wrap) => void }) {
  const idArchivos = useId();
  const [grupo, setGrupo] = useState<GrupoWrap>("activo");
  const [items, setItems] = useState<Item[]>([]);
  const [encima, setEncima] = useState(false);
  const [enCurso, setEnCurso] = useState(0);
  const siguienteId = useRef(1);

  const subiendo = enCurso > 0;
  const pendientes = items.filter((i) => i.estado === "espera").length;
  const listos = items.filter((i) => i.estado === "listo" || i.estado === "reemplazado");
  const reemplazados = items.filter((i) => i.estado === "reemplazado");
  const conProblema = items.filter((i) => i.estado === "error" || i.estado === "sin_nombre");

  // Cerrar la pestaña a mitad de camino dejaría la lista incompleta.
  useEffect(() => {
    if (!subiendo) return;
    const avisar = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", avisar);
    return () => window.removeEventListener("beforeunload", avisar);
  }, [subiendo]);

  const cambiar = (id: number, c: Partial<Item>) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...c } : x)));

  /** Revisa el archivo antes de subirlo. `otros` = los demás de esta misma tanda. */
  function revisar(file: File, g: GrupoWrap, otros: Item[]): Pick<Item, "nombre" | "estado" | "mensaje"> {
    const nombre = nombreDesdeArchivo(file.name);
    const mal = (mensaje: string) => ({ nombre, estado: "error" as const, mensaje });
    if (!/\.html?$/i.test(file.name)) {
      return /\.(zip|rar|7z)$/i.test(file.name)
        ? mal("Es un archivo comprimido. Descomprímelo y sube los .html que trae adentro.")
        : mal("No es un archivo .html. Expórtalo otra vez como página web.");
    }
    if (file.size === 0) return mal("El archivo está vacío.");
    if (file.size > MAX_WRAP_BYTES) return mal(`Pesa ${enMb(file.size)} MB y el máximo es 5 MB. Baja el tamaño de las fotos.`);
    const clave = claveArchivo(file.name);
    if (otros.some((o) => o.grupo === g && o.estado !== "error" && claveArchivo(o.file.name) === clave)) {
      return mal("Hay dos archivos con este mismo nombre. Cámbiale el nombre a uno para no mezclar alumnos.");
    }
    const yaEsta = existentes.some((w) => w.grupo === g && w.archivo === clave);
    if (!nombre && !yaEsta) {
      return { nombre, estado: "sin_nombre", mensaje: "El nombre del archivo no dice de quién es. Escríbelo y queda listo." };
    }
    return { nombre, estado: "espera", mensaje: undefined };
  }

  async function subirUno(it: Item) {
    try {
      const html = await it.file.text();
      const r = await adminApi.subirWrap({ archivo: it.file.name, grupo: it.grupo, nombre: it.nombre ?? undefined, html });
      cambiar(it.id, { estado: r.reemplazado ? "reemplazado" : "listo", nombre: r.wrap.nombre, mensaje: undefined });
      onSubido(r.wrap);
    } catch (e: any) {
      // Sin `status` no hubo respuesta: se cortó la conexión.
      const mensaje = e?.status ? e.message || "No se pudo subir." : "Se cortó la conexión.";
      cambiar(it.id, { estado: "error", mensaje, reintentable: true });
    }
  }

  async function subir(cola: Item[]) {
    const porSubir = cola.filter((i) => i.estado === "espera");
    if (!porSubir.length) return;
    setEnCurso((n) => n + 1);
    try {
      const obrero = async () => {
        for (let it = porSubir.shift(); it; it = porSubir.shift()) await subirUno(it);
      };
      await Promise.all(Array.from({ length: Math.min(A_LA_VEZ, porSubir.length) }, obrero));
    } finally {
      setEnCurso((n) => n - 1);
    }
  }

  function agregar(files: File[]) {
    const utiles = files.filter((f) => !esBasura(f.name));
    if (!utiles.length) return;
    // Si ya terminó la tanda anterior, empieza una nueva; lo que falta por resolver se queda.
    // Si vuelven a soltar un archivo que había fallado, su aviso viejo se va.
    const claves = new Set(utiles.map((f) => claveArchivo(f.name)));
    const previos = (subiendo ? items : conProblema).filter(
      (i) => !(i.estado === "error" && claves.has(claveArchivo(i.file.name))),
    );
    const nuevos: Item[] = [];
    for (const file of utiles) {
      nuevos.push({ id: siguienteId.current++, file, grupo, ...revisar(file, grupo, [...(subiendo ? items : []), ...nuevos]) });
    }
    setItems([...previos, ...nuevos]);
    void subir(nuevos);
  }

  function reintentar(it: Item, c: Partial<Item> = {}) {
    const listo: Item = { ...it, ...c, estado: "espera", mensaje: undefined, reintentable: false };
    cambiar(it.id, listo);
    void subir([listo]);
  }

  function cambiarArchivo(it: Item, file: File) {
    const nuevo: Item = { ...it, file, reintentable: false, ...revisar(file, it.grupo, items.filter((x) => x.id !== it.id)) };
    cambiar(it.id, nuevo);
    void subir([nuevo]);
  }

  const total = items.length;
  const procesados = total - pendientes;
  const elegir = (texto: string, clase: string) => (
    <>
      <input
        id={idArchivos}
        type="file"
        multiple
        accept=".html,.htm,text/html"
        className="peer sr-only"
        onChange={(e) => {
          const fs = Array.from(e.target.files ?? []);
          e.target.value = ""; // permite volver a elegir los mismos
          agregar(fs);
        }}
      />
      <label
        htmlFor={idArchivos}
        className={cn(clase, "cursor-pointer peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-ink")}
      >
        <Upload className="size-3.5" aria-hidden="true" /> {texto}
      </label>
    </>
  );

  return (
    <section
      aria-label="Subir Wraps"
      className={cn(cardPrimary, "flex flex-col gap-4 p-5 md:p-6")}
      onDragOver={(e) => {
        e.preventDefault();
        setEncima(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEncima(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setEncima(false);
        void archivosSoltados(e.dataTransfer).then(agregar);
      }}
    >
      {subiendo ? (
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <SeccionTitulo>{`Subiendo ${procesados} de ${total}`}</SeccionTitulo>
            <span className="text-[13px] text-brand-ink/80">{nombreGrupo(items[items.length - 1].grupo)}. No cierres esta página.</span>
          </div>
          <div
            role="progressbar"
            aria-label="Archivos subidos"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={procesados}
            className="mt-3.5 h-[18px] border-2 border-brand-ink bg-white"
          >
            <div
              className="h-full origin-left bg-brand-ink transition-transform duration-200 ease-out motion-reduce:transition-none"
              style={{ transform: `scaleX(${total ? procesados / total : 0})` }}
            />
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SeccionTitulo>Subir Wraps</SeccionTitulo>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[13px] font-bold text-brand-ink">Estos archivos son de</span>
              <Segmentado
                etiqueta="Estos archivos son de"
                valor={grupo}
                onChange={setGrupo}
                opciones={[
                  { valor: "activo", texto: "Activos" },
                  { valor: "exalumno", texto: "Exalumnos" },
                ]}
              />
            </div>
          </div>

          {listos.length ? (
            <div role="status" className="border-2 border-brand-ink px-4 py-3 text-sm text-brand-ink">
              <p className="font-bold">
                {listos.length === 1 ? "1 Wrap listo." : `${listos.length} Wraps listos.`} Sus links ya están en la lista.
              </p>
              {reemplazados.length ? (
                <p className="mt-1 text-[13px] text-brand-ink/80">
                  {reemplazados.length === 1 ? "Este ya estaba y quedó con la versión nueva, con el mismo link: " : "Estos ya estaban y quedaron con la versión nueva, con el mismo link: "}
                  {reemplazados.map((i) => i.nombre).join(", ")}.
                </p>
              ) : null}
            </div>
          ) : null}

          <div
            className={cn(
              "flex flex-col items-center gap-3.5 border-2 border-dashed px-5 py-6 text-center transition-colors",
              encima ? "border-brand-ink bg-brand-yellow-soft" : "border-brand-ink/60 bg-brand-cream-soft",
            )}
          >
            <p className="text-[17px] font-bold text-brand-ink">
              {encima ? "Suéltalos aquí" : "Arrastra aquí todos los archivos .html, de una sola vez"}
            </p>
            {elegir(listos.length ? "Elegir más archivos" : "Elegir archivos", btnChipInk)}
          </div>
          <p className="max-w-[680px] text-[13px] leading-5 text-brand-ink/75">
            El nombre del alumno sale del nombre del archivo. Si corriges un Wrap, súbelo con el mismo nombre de archivo: se
            reemplaza y el link que ya enviaste sigue funcionando.
          </p>
        </>
      )}

      {conProblema.length ? (
        <div className="border-2 border-brand-ink bg-brand-yellow-soft px-4 pb-1.5 pt-4">
          <h3 className="font-sans text-[15px] font-extrabold text-brand-ink">
            {conProblema.length === 1 ? "1 archivo necesita tu ayuda" : `${conProblema.length} archivos necesitan tu ayuda`}
          </h3>
          <ul className="mt-1">
            {conProblema.map((it) => (
              <FilaProblema
                key={it.id}
                item={it}
                onNombre={(nombre) => reintentar(it, { nombre })}
                onReintentar={() => reintentar(it)}
                onArchivo={(f) => cambiarArchivo(it, f)}
                onQuitar={() => setItems((xs) => xs.filter((x) => x.id !== it.id))}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function FilaProblema({
  item: it,
  onNombre,
  onReintentar,
  onArchivo,
  onQuitar,
}: {
  item: Item;
  onNombre: (nombre: string) => void;
  onReintentar: () => void;
  onArchivo: (f: File) => void;
  onQuitar: () => void;
}) {
  const idArchivo = useId();
  const [nombre, setNombre] = useState("");
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-brand-ink/20 py-3 first:border-t-0">
      <div className="min-w-0 flex-[1_1_280px]">
        <p className="text-sm font-bold text-brand-ink [overflow-wrap:anywhere]">{it.file.name}</p>
        <p className="text-[13px] text-brand-ink/80">{it.mensaje}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {it.estado === "sin_nombre" ? (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (nombre.trim()) onNombre(nombre.trim());
            }}
          >
            <input
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              maxLength={120}
              aria-label={`Nombre del alumno de ${it.file.name}`}
              placeholder="Nombre del alumno"
              className={cn(inputBase, "w-48")}
            />
            <button type="submit" disabled={!nombre.trim()} className={btnChip}>
              Guardar
            </button>
          </form>
        ) : it.reintentable ? (
          <button type="button" onClick={onReintentar} className={btnChip}>
            Intentar de nuevo
          </button>
        ) : (
          <>
            <input
              id={idArchivo}
              type="file"
              accept=".html,.htm,text/html"
              className="peer sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) onArchivo(f);
              }}
            />
            <label
              htmlFor={idArchivo}
              className={cn(btnChip, "cursor-pointer peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-ink")}
            >
              Elegir otro archivo
            </label>
          </>
        )}
        <button type="button" onClick={onQuitar} aria-label={`Quitar ${it.file.name} de esta lista`} className={cn(btnChip, "border-transparent bg-transparent")}>
          Quitar
        </button>
      </div>
    </li>
  );
}

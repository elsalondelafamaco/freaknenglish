import type { Wrap } from "@/lib/api/endpoints";

/** Mismo tope que el backend. */
export const MAX_WRAP_BYTES = 5 * 1024 * 1024;

/** Archivos que el sistema mete solo en las carpetas: se ignoran sin avisar. */
export const esBasura = (nombre: string) => /^(\.|__MACOSX|thumbs\.db$|desktop\.ini$)/i.test(nombre);

/** Igual que el backend: con esto se reconoce que un archivo ya estaba subido. */
export const claveArchivo = (nombre: string) => nombre.normalize("NFC").trim().toLowerCase();

const RELLENO = new Set([
  "wrap", "wraps", "wrapped", "freakn", "freaknenglish", "english", "final", "copia", "copy", "version",
  "alumno", "alumna", "estudiante", "exalumno", "exalumna", "activo", "activa", "index", "html", "pagina",
]);
const MINUSCULAS = new Set(["de", "del", "la", "las", "los", "y"]);

/**
 * El nombre del alumno a partir del archivo: `Wrap-2026_sebastian-jimenez.html`
 * → "Sebastian Jimenez". Devuelve null si ahí no hay un nombre.
 */
export function nombreDesdeArchivo(archivo: string): string | null {
  const partes = archivo
    .normalize("NFC")
    .replace(/\.html?$/i, "")
    // "SebastianJimenez" también cuenta como dos palabras.
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((p) => p && !/\d/.test(p) && !RELLENO.has(p.toLowerCase()));
  while (partes.length && MINUSCULAS.has(partes[0].toLowerCase())) partes.shift();
  const nombre = partes
    .map((p) => {
      const m = p.toLocaleLowerCase("es");
      return MINUSCULAS.has(m) ? m : m.charAt(0).toLocaleUpperCase("es") + m.slice(1);
    })
    .join(" ");
  return nombre.replace(/[^\p{L}]/gu, "").length >= 2 ? nombre : null;
}

/** El link que se envía. En local apunta a la propia máquina, para poder probarlo. */
export function linkDe(w: Pick<Wrap, "codigo" | "slug">) {
  const base = import.meta.env.DEV ? window.location.origin : "https://freaknenglish.com";
  return `${base}/wrap/${w.codigo}-${w.slug}`;
}

export const nombreGrupo = (g: Wrap["grupo"]) => (g === "activo" ? "Activos" : "Exalumnos");

/**
 * CSV que Excel en español abre en columnas: separado por punto y coma y con
 * BOM (sin él, las tildes salen rotas).
 */
export function listaCsv(wraps: Wrap[]) {
  const celda = (v: string) => {
    // Un valor que empieza con = + - @ Excel lo ejecutaría como fórmula.
    const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const filas = [["Alumno", "Grupo", "Link"], ...wraps.map((w) => [w.nombre, nombreGrupo(w.grupo), linkDe(w)])];
  return `\uFEFF${filas.map((f) => f.map(celda).join(";")).join("\r\n")}\r\n`;
}

/** Para pegar en Excel o Sheets: nombre y link en columnas. */
export const listaParaPegar = (wraps: Wrap[]) => wraps.map((w) => `${w.nombre}\t${linkDe(w)}`).join("\n");

/** Archivos soltados, entrando a las carpetas: lo normal es arrastrar la carpeta completa. */
export async function archivosSoltados(dt: DataTransfer): Promise<File[]> {
  const entradas = Array.from(dt.items)
    .map((i) => i.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  if (!entradas.length) return Array.from(dt.files);

  const leer = async (e: FileSystemEntry): Promise<File[]> => {
    if (e.isFile) return [await new Promise<File>((ok, mal) => (e as FileSystemFileEntry).file(ok, mal))];
    const lector = (e as FileSystemDirectoryEntry).createReader();
    const hijos: FileSystemEntry[] = [];
    // readEntries entrega de a 100: hay que llamarlo hasta que devuelva vacío.
    for (;;) {
      const tanda = await new Promise<FileSystemEntry[]>((ok, mal) => lector.readEntries(ok, mal));
      if (!tanda.length) break;
      hijos.push(...tanda);
    }
    return (await Promise.all(hijos.map(leer))).flat();
  };
  return (await Promise.all(entradas.map(leer))).flat();
}

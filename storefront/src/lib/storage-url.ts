/**
 * URLs de archivos guardadas antes de migrar el storage.
 *
 * El 10-dic-2026 MinIO se reemplazó por un Railway Storage Bucket. La
 * migración copió todos los archivos (mismas claves) y reescribió las URLs en
 * las columnas de texto y JSON de la base, pero NO dentro de los boards: sus
 * páginas se guardan en binario (Yjs) y quedaron apuntando al dominio de MinIO,
 * que ya no existe (404). Por eso desaparecieron las imágenes de los tableros
 * anteriores a esa fecha.
 *
 * En vez de reescribir el binario de Yjs (arriesgado), la URL vieja se traduce
 * al pintar: misma clave, servida por `GET /api/v1/files/<clave>`, que redirige
 * a una URL firmada del bucket nuevo.
 */

const API_URL: string = (import.meta as any).env?.VITE_API_URL ?? "http://localhost:3000/api/v1";

/** Base pública de MinIO antes de la migración (ya no responde). */
const BASES_VIEJAS = ["https://minio-production-3d3d.up.railway.app/freakn-cms/"];

/** Devuelve la URL que sí funciona para un archivo nuestro; las demás, tal cual. */
export function urlDeArchivo(src: string | null | undefined): string {
  if (!src) return "";
  for (const base of BASES_VIEJAS) {
    if (src.startsWith(base)) return `${API_URL.replace(/\/+$/, "")}/files/${src.slice(base.length)}`;
  }
  return src;
}

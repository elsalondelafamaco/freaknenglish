/**
 * Fecha de inicio de un plan ("Empieza el…"), siempre en hora de Colombia.
 *
 * Un alumno que vuelve (o que pagó antes de empezar) tiene `startedAt` en el
 * futuro: hasta esa fecha no tiene clases. Lo ven el propio alumno, su profesor
 * y el admin, así que el formato vive en un solo sitio.
 */

const ZONA = "America/Bogota";

/** `startedAt` si todavía no llega (en hora Colombia), o `null` si ya empezó o no hay. */
export function inicioFuturo(startedAt?: string | Date | null): Date | null {
  if (!startedAt) return null;
  const d = new Date(startedAt);
  if (Number.isNaN(d.getTime())) return null;
  return d.getTime() > Date.now() ? d : null;
}

/** "lunes 14 de diciembre" */
export function fechaLargaBogota(d: string | Date): string {
  const parts = new Intl.DateTimeFormat("es-CO", {
    timeZone: ZONA,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).formatToParts(new Date(d));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} de ${get("month")}`;
}

/** "14-dic" */
export function fechaCortaBogota(d: string | Date): string {
  const parts = new Intl.DateTimeFormat("es-CO", {
    timeZone: ZONA,
    day: "numeric",
    month: "short",
  }).formatToParts(new Date(d));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}-${get("month").replace(/\./g, "")}`;
}

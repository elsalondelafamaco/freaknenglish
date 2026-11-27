import { prepararHtmlLeccion } from "@/lib/learning/lessonHtml";

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';

/**
 * Prepara el HTML de un juego del Lab antes de montarlo en el iframe.
 *
 * - Si el juego no declara `viewport`, el celular lo dibuja como página de
 *   escritorio (980 px) encogida. Se le inyecta el meta estándar.
 * - Reusa `prepararHtmlLeccion` para que el CDN de Tailwind salga de nuestro
 *   dominio, igual que en las lecciones (sin tocar el HTML guardado).
 *
 * No se inyecta nada de progreso ni de puntajes: el Lab no guarda nada.
 */
export function prepararHtmlJuego(html: string): string {
  const base = prepararHtmlLeccion(html);
  if (!base || /<meta[^>]+name\s*=\s*["']?viewport/i.test(base)) return base;
  if (/<head[^>]*>/i.test(base)) return base.replace(/<head[^>]*>/i, (m) => `${m}${VIEWPORT}`);
  if (/<html[^>]*>/i.test(base)) return base.replace(/<html[^>]*>/i, (m) => `${m}<head>${VIEWPORT}</head>`);
  return VIEWPORT + base;
}

/**
 * Permisos del iframe. Sin `allow-same-origin` a propósito: el juego corre en
 * un origen opaco y no puede leer la sesión ni el localStorage de la app.
 */
export const SANDBOX_JUEGO = "allow-scripts allow-forms allow-modals allow-popups";

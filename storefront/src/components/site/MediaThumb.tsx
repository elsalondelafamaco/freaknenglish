import { SiteImage } from "./SiteImage";

/**
 * Miniatura de una card que tiene foto y/o video.
 *
 * Siempre es una IMAGEN: la foto que el admin subió para el slot o, si no
 * hay, la del bundle. Nunca se usa el propio video como miniatura: en iPhone
 * y en el navegador de Instagram un `<video>` de miniatura descarga el
 * archivo completo aunque nadie le dé play, y eso era casi todo el tráfico
 * (y el costo) de Railway. Al subir un video desde el admin se genera sola
 * una miniatura WebP en el slot de imagen si todavía no tenía foto propia.
 *
 * `videoUrl` se mantiene en la firma por compatibilidad con los llamadores.
 */
export function MediaThumb({
  imageSlot,
  alt,
  className,
}: {
  imageSlot: string;
  videoUrl?: string;
  alt: string;
  className?: string;
}) {
  return <SiteImage slot={imageSlot} alt={alt} className={className} />;
}

/**
 * Utilidades del navegador para optimizar media ANTES de subirla al storage:
 * fotos a WebP redimensionadas y miniaturas WebP sacadas de un video. Todo
 * corre en el cliente con <canvas>; si algo falla se devuelve el original
 * (o null) para no bloquear la subida.
 */

const MAX_LADO = 1600;
const CALIDAD = 0.82;

/** WebP; donde el navegador no sabe codificar WebP (Safari viejo), JPEG. */
async function canvasAWebp(canvas: HTMLCanvasElement): Promise<Blob | null> {
  const a = (tipo: string) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), tipo, CALIDAD));
  const webp = await a("image/webp");
  if (webp?.type === "image/webp") return webp;
  return a("image/jpeg");
}

function dibujar(fuente: CanvasImageSource, ancho: number, alto: number): HTMLCanvasElement {
  const escala = Math.min(1, MAX_LADO / Math.max(ancho, alto));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(ancho * escala);
  canvas.height = Math.round(alto * escala);
  canvas.getContext("2d")!.drawImage(fuente, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function extDe(blob: Blob) {
  return blob.type === "image/webp" ? "webp" : "jpg";
}

function renombrar(nombre: string, ext: string) {
  return `${nombre.replace(/\.[^.]+$/, "") || "archivo"}.${ext}`;
}

/**
 * Convierte una foto a WebP (máx. 1600 px de lado). GIF y SVG se dejan tal
 * cual (animación / vector). Si el WebP sale más pesado, se usa el original.
 */
export async function imagenAWebp(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || /gif|svg/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file);
    const blob = await canvasAWebp(dibujar(bmp, bmp.width, bmp.height));
    bmp.close();
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], renombrar(file.name, extDe(blob)), { type: blob.type });
  } catch {
    return file;
  }
}

/**
 * Saca un cuadro del video (al segundo 1, o a la mitad si es más corto) como
 * WebP. Devuelve null si el navegador no puede decodificar el video.
 */
export function miniaturaDeVideo(file: File): Promise<File | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let listo = false;
    const fin = (f: File | null) => {
      if (listo) return;
      listo = true;
      URL.revokeObjectURL(url);
      resolve(f);
    };
    const timer = window.setTimeout(() => fin(null), 15000);
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onerror = () => {
      window.clearTimeout(timer);
      fin(null);
    };
    video.onloadedmetadata = () => {
      const d = Number.isFinite(video.duration) ? video.duration : 0;
      video.currentTime = Math.min(1, d / 2);
    };
    video.onseeked = async () => {
      window.clearTimeout(timer);
      try {
        if (!video.videoWidth) return fin(null);
        const blob = await canvasAWebp(dibujar(video, video.videoWidth, video.videoHeight));
        fin(blob ? new File([blob], renombrar(file.name, extDe(blob)), { type: blob.type }) : null);
      } catch {
        fin(null);
      }
    };
    video.src = url;
  });
}

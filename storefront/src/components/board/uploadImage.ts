import { boardsApi } from "@/lib/api/endpoints";

/**
 * Sube una imagen al storage del board y devuelve su URL pública.
 *
 * Es el único camino de subida: el botón de imagen, pegar (Ctrl+V) y arrastrar
 * un archivo desde el escritorio pasan por aquí. Se guarda la URL y no base64
 * para no inflar el documento colaborativo.
 */
export async function subirImagenDelBoard(boardId: string, file: File): Promise<string> {
  const tipo = file.type || "image/png";
  const sig = await boardsApi.signUpload(boardId, {
    filename: file.name || `imagen-${Date.now()}.png`,
    contentType: tipo,
  });
  const put = await fetch(sig.uploadUrl, { method: "PUT", headers: { "Content-Type": tipo }, body: file });
  if (!put.ok) throw new Error(`Subida falló (${put.status})`);
  return sig.publicUrl;
}

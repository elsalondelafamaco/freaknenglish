import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { API_URL } from "@/lib/api/client";
import { respuestaNoEncontrado, respuestaSinServicio, respuestaWrap } from "@/lib/wrap/wrapHtml";

/**
 * El Freakn' Wrap de un alumno: `/wrap/k8f2x9mq-sebastian`. Público y sin
 * cuenta. Solo el código abre; el nombre es para que el link se lea bien, así
 * que cambiarlo no lleva al Wrap de nadie más.
 */
export const Route = createFileRoute("/wrap/$link")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const codigo = /^([a-z0-9]{8})(?:-|$)/i.exec(params.link)?.[1]?.toLowerCase();
        if (!codigo) return respuestaNoEncontrado();
        try {
          const res = await fetch(`${API_URL}/public/wraps/${codigo}`, { signal: AbortSignal.timeout(15_000) });
          if (res.status === 404) return respuestaNoEncontrado();
          if (!res.ok) throw new Error(`La API respondió ${res.status}`);
          const w = (await res.json()) as { codigo: string; slug: string; html: string };
          return respuestaWrap(w.html, `${w.codigo}-${w.slug}`);
        } catch (e) {
          console.error("No se pudo servir un Wrap:", e);
          return respuestaSinServicio();
        }
      },
    },
  },
});

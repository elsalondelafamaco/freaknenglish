import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { respuestaNoEncontrado } from "@/lib/wrap/wrapHtml";

/** `/wrap` a secas (link cortado): no hay índice, nadie debe ver la lista. */
export const Route = createFileRoute("/wrap/")({
  server: { handlers: { GET: async () => respuestaNoEncontrado() } },
});

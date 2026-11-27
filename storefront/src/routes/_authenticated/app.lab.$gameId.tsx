import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { labApi } from "@/lib/api/endpoints";
import { prepararHtmlJuego, SANDBOX_JUEGO } from "@/lib/lab/labHtml";
import { cn } from "@/lib/utils";
import { Cargando, EstadoError, Vacio, btnChip, focusRing } from "@/components/app/AppUi";

export const Route = createFileRoute("/_authenticated/app/lab/$gameId")({
  head: () => ({ meta: [{ title: "Freakn Lab — FreaknEnglish" }] }),
  component: LabJuego,
});

/**
 * Reproductor de un juego del Lab. Llena la pantalla útil (con `dvh`, que en el
 * celular descuenta la barra del navegador) y NO manda nada al servidor: ni
 * puntajes, ni progreso, ni analítica. Es práctica libre.
 */
function LabJuego() {
  const { gameId } = Route.useParams();
  const juegoQ = useQuery({ queryKey: ["lab", "juego", gameId], queryFn: () => labApi.juego(gameId) });
  // Cambiar la `key` remonta el iframe y el juego arranca de cero.
  const [intento, setIntento] = useState(0);

  if (juegoQ.isLoading) {
    return (
      <div className="p-4 lg:p-0">
        <Cargando>Cargando el juego…</Cargando>
      </div>
    );
  }
  if (juegoQ.isError || !juegoQ.data) {
    return (
      <div className="flex flex-col gap-4 p-4 lg:p-0">
        <VolverAlLab />
        {juegoQ.isError ? (
          <EstadoError onRetry={() => void juegoQ.refetch()}>No pudimos abrir este juego. Revisa tu conexión e inténtalo de nuevo.</EstadoError>
        ) : (
          <Vacio titulo="Juego no encontrado">Puede que ya no esté disponible. Vuelve al Lab y elige otro.</Vacio>
        )}
      </div>
    );
  }

  const juego = juegoQ.data;
  return (
    <div className="flex h-[calc(100dvh-61px)] flex-col bg-white lg:h-[calc(100dvh-5rem)] lg:border-2 lg:border-brand-ink">
      <div className="flex min-h-12 shrink-0 items-center gap-2 border-b-2 border-brand-ink bg-brand-cream px-2 sm:px-3">
        <VolverAlLab corto />
        <h1 className="min-w-0 flex-1 truncate text-center font-display text-[15px] font-extrabold uppercase text-brand-ink sm:text-left">{juego.title}</h1>
        <button type="button" onClick={() => setIntento((n) => n + 1)} className={cn(btnChip, "shrink-0")}>
          <RotateCcw className="size-3.5" aria-hidden="true" /> Reiniciar
        </button>
      </div>
      <iframe
        key={intento}
        title={juego.title}
        srcDoc={prepararHtmlJuego(juego.html)}
        // Sin allow-same-origin: el juego no puede leer la sesión ni el almacenamiento de la app.
        sandbox={SANDBOX_JUEGO}
        className="min-h-0 w-full flex-1 bg-white"
      />
    </div>
  );
}

function VolverAlLab({ corto }: { corto?: boolean }) {
  return (
    <Link
      to="/app/lab"
      className={cn(
        "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-bold text-brand-ink no-underline hover:bg-white hover:text-brand-ink",
        focusRing,
      )}
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      {corto ? (
        <>
          <span className="hidden sm:inline">Volver al Lab</span>
          <span className="sr-only sm:hidden">Volver al Lab</span>
        </>
      ) : (
        "Volver al Lab"
      )}
    </Link>
  );
}

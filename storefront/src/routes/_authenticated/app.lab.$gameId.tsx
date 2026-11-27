import { createFileRoute } from "@tanstack/react-router";
import { LabJugador } from "@/components/lab/LabJugador";

export const Route = createFileRoute("/_authenticated/app/lab/$gameId")({
  head: () => ({ meta: [{ title: "Freakn Lab — FreaknEnglish" }] }),
  component: LabJuego,
});

function LabJuego() {
  const { gameId } = Route.useParams();
  return <LabJugador base="/app/lab" gameId={gameId} />;
}

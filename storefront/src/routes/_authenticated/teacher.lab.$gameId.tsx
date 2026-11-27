import { createFileRoute } from "@tanstack/react-router";
import { LabJugador } from "@/components/lab/LabJugador";

export const Route = createFileRoute("/_authenticated/teacher/lab/$gameId")({
  head: () => ({ meta: [{ title: "Freakn Lab — FreaknEnglish" }] }),
  component: TeacherLabJuego,
});

function TeacherLabJuego() {
  const { gameId } = Route.useParams();
  return <LabJugador base="/teacher/lab" gameId={gameId} />;
}

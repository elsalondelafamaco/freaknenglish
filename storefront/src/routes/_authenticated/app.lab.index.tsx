import { createFileRoute } from "@tanstack/react-router";
import { LabLista } from "@/components/lab/LabLista";

export const Route = createFileRoute("/_authenticated/app/lab/")({
  head: () => ({ meta: [{ title: "Freakn Lab — FreaknEnglish" }] }),
  component: LabIndex,
});

function LabIndex() {
  return (
    <LabLista base="/app/lab" intro="Juegos de vocabulario para practicar cuando quieras. No tienen nota ni cuentan como avance: juega, repite y diviértete." />
  );
}

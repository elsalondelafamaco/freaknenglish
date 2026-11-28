import { createFileRoute } from "@tanstack/react-router";
import { LabLista } from "@/components/lab/LabLista";

export const Route = createFileRoute("/_authenticated/teacher/lab/")({
  head: () => ({ meta: [{ title: "Freakn Lab — FreaknEnglish" }] }),
  component: TeacherLabIndex,
});

/** El profe ve los mismos juegos que sus estudiantes, sin editar nada. */
function TeacherLabIndex() {
  return (
    <LabLista
      base="/teacher/lab"
      intro="Los mismos juegos de vocabulario, gramática y listening que ven tus estudiantes. Ábrelos para resolver sus dudas o úsalos en clase cuando quieras."
    />
  );
}

import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, CalendarPlus, Check, Copy, Ellipsis, HandCoins, MessageCircle, Plus, Wallet, X } from "lucide-react";
import { toast } from "sonner";
import { adminApi, type EstadoReserva, type ReservaCupo } from "@/lib/api/endpoints";
import { Cargando, EstadoError, PageHeader, Vacio, btnChipInk, focusRing } from "@/components/app/AppUi";
import { ChipEstado, Segmentado } from "@/components/admin/AdminUi";
import { AbonoDialog, ExtenderDialog, NuevaReservaDialog, YaPagoDialog, fechaCorta, hoyBogota, horarioTexto } from "@/components/admin/ReservaDialogs";
import { btnRow, btnRowInk, td, th } from "@/components/teacher/TeacherUi";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { linkDeReserva, urlWhatsApp, whatsappDe } from "@/lib/reservas";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/admin/reservas")({
  head: () => ({ meta: [{ title: "Reservas de cupo — Admin Freakn'" }] }),
  component: AdminReservas,
});

type Filtro = "vigentes" | "todas" | EstadoReserva;

const TEXTO_ESTADO: Record<EstadoReserva, string> = {
  activa: "Vigente",
  pagada: "Pagada",
  vencida: "Vencida",
  cancelada: "Cancelada",
};

const btnIcono = cn(
  "inline-flex size-9 shrink-0 items-center justify-center rounded-full text-brand-ink transition-colors hover:bg-brand-cream hover:text-brand-ink data-[state=open]:bg-brand-cream",
  focusRing,
);
const opcionMenu = "min-h-10 cursor-pointer gap-2.5 rounded-none px-3 font-semibold text-brand-ink focus:bg-brand-cream focus:text-brand-ink";

/** Días que faltan para el fin de la reserva (0 = vence hoy). */
function diasRestantes(holdUntil: string): number {
  const [y, m, d] = holdUntil.split("-").map(Number);
  const [hy, hm, hd] = hoyBogota().split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(hy, hm - 1, hd)) / 86_400_000);
}

const copFmt = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });

async function copiar(texto: string) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    toast.error("El navegador no dejó copiar. Inténtalo de nuevo.");
    return false;
  }
}

function AdminReservas() {
  const qc = useQueryClient();
  const [filtro, setFiltro] = useState<Filtro>("vigentes");
  const reservasQ = useQuery({ queryKey: ["admin", "reservas", filtro], queryFn: () => adminApi.reservas(filtro) });
  const [nueva, setNueva] = useState(false);
  const [extendiendo, setExtendiendo] = useState<ReservaCupo | null>(null);
  const [pagando, setPagando] = useState<ReservaCupo | null>(null);
  const [abonando, setAbonando] = useState<ReservaCupo | null>(null);
  const [cancelando, setCancelando] = useState<ReservaCupo | null>(null);
  // Los links ya copiados quedan marcados: al enviar varios es fácil perder el hilo.
  const [copiados, setCopiados] = useState<ReadonlySet<string>>(new Set());

  const cancelarM = useMutation({
    mutationFn: (id: string) => adminApi.cancelarReserva(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin"] });
      qc.invalidateQueries({ queryKey: ["schedule"] });
      toast.success("Reserva cancelada. Las franjas ya están libres.");
      setCancelando(null);
    },
    onError: (e: any) => toast.error(e?.message ?? "No se pudo cancelar"),
  });

  const filas = useMemo(() => reservasQ.data ?? [], [reservasQ.data]);

  async function copiarLink(r: ReservaCupo) {
    if (await copiar(linkDeReserva(r.codigo))) {
      setCopiados((s) => new Set(s).add(r.id));
      toast.success(`Link de ${r.nombre} copiado`);
    }
  }

  return (
    <div className="flex flex-col gap-7">
      <PageHeader
        title="Reservas de cupo"
        highlight="cupo"
        aside={
          <button type="button" onClick={() => setNueva(true)} className={cn(btnChipInk, "lg:shrink-0")}>
            <Plus className="size-4" aria-hidden="true" /> Reservar un cupo
          </button>
        }
      >
        Aparta profesor y horario para quien todavía no paga. El cupo queda ocupado para todos y se libera solo al llegar la fecha de “Guardar hasta”.
      </PageHeader>

      <Segmentado<Filtro>
        etiqueta="Estado"
        valor={filtro}
        onChange={setFiltro}
        opciones={[
          { valor: "vigentes", texto: "Vigentes" },
          { valor: "todas", texto: "Todas" },
          { valor: "pagada", texto: "Pagadas" },
          { valor: "vencida", texto: "Vencidas" },
          { valor: "cancelada", texto: "Canceladas" },
        ]}
      />

      {reservasQ.isLoading ? (
        <Cargando>Cargando las reservas…</Cargando>
      ) : reservasQ.isError ? (
        <EstadoError onRetry={() => void reservasQ.refetch()}>No pudimos cargar las reservas.</EstadoError>
      ) : filas.length === 0 ? (
        <Vacio
          titulo={filtro === "vigentes" ? "No hay cupos reservados" : "Nada por aquí"}
          accion={
            filtro === "vigentes" ? (
              <button type="button" onClick={() => setNueva(true)} className={btnChipInk}>
                <CalendarPlus className="size-4" aria-hidden="true" /> Reservar un cupo
              </button>
            ) : undefined
          }
        >
          {filtro === "vigentes"
            ? "Cuando alguien quiera guardar su horario antes de pagar, resérvalo aquí y compártele su link de pago."
            : "No hay reservas con este estado en los últimos 90 días."}
        </Vacio>
      ) : (
        <div className="overflow-x-auto border-2 border-brand-ink bg-white">
          <table className="w-full min-w-[980px] border-collapse">
            <thead>
              <tr>
                <th scope="col" className={th}>Persona</th>
                <th scope="col" className={th}>Plan y profesor</th>
                <th scope="col" className={th}>Horario</th>
                <th scope="col" className={th}>Empieza</th>
                <th scope="col" className={th}>Guardar hasta</th>
                <th scope="col" className={th}>Estado</th>
                <th scope="col" className={cn(th, "w-[220px] text-right")}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((r, i) => (
                <Fila
                  key={r.id}
                  r={r}
                  primera={i === 0}
                  copiado={copiados.has(r.id)}
                  onCopiar={() => void copiarLink(r)}
                  onExtender={() => setExtendiendo(r)}
                  onPagada={() => setPagando(r)}
                  onAbono={() => setAbonando(r)}
                  onCancelar={() => setCancelando(r)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <NuevaReservaDialog open={nueva} onOpenChange={setNueva} />
      <ExtenderDialog reserva={extendiendo} onOpenChange={(o) => !o && setExtendiendo(null)} />
      <YaPagoDialog reserva={pagando} onOpenChange={(o) => !o && setPagando(null)} />
      <AbonoDialog reserva={abonando} onOpenChange={(o) => !o && setAbonando(null)} />

      <AlertDialog open={!!cancelando} onOpenChange={(o) => !o && !cancelarM.isPending && setCancelando(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Cancelar la reserva de {cancelando?.nombre}?</AlertDialogTitle>
            <AlertDialogDescription>
              Las franjas ({cancelando ? horarioTexto(cancelando.bloques) : ""}) quedan libres en el acto y el link de pago deja de funcionar. No se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelarM.isPending}>Mantener la reserva</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancelarM.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (cancelando) cancelarM.mutate(cancelando.id);
              }}
            >
              {cancelarM.isPending ? "Cancelando…" : "Cancelar reserva"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Fila({
  r,
  primera,
  copiado,
  onCopiar,
  onExtender,
  onPagada,
  onAbono,
  onCancelar,
}: {
  r: ReservaCupo;
  primera: boolean;
  copiado: boolean;
  onCopiar: () => void;
  onExtender: () => void;
  onPagada: () => void;
  onAbono: () => void;
  onCancelar: () => void;
}) {
  const celda = cn(td, "py-2.5", primera && "border-t-0");
  const vigente = r.status === "activa";
  const dias = vigente ? diasRestantes(r.holdUntil) : null;
  const wa = whatsappDe(r.telefono);
  const textoVence = dias === null ? null : dias <= 0 ? "Vence hoy" : dias === 1 ? "Vence mañana" : `Faltan ${dias} días`;

  return (
    <tr>
      <th scope="row" className={cn(celda, "text-left font-bold")}>
        {r.nombre}
        <span className="block text-[12px] font-normal text-brand-ink/70">
          {r.telefono ?? "Sin celular"}
          {r.user ? ` · cuenta de ${r.user.fullName}` : ""}
        </span>
      </th>
      <td className={celda}>
        {r.plan.name}
        <span className="block text-[12px] text-brand-ink/70">{r.teacher.fullName}</span>
        {r.promotion ? <span className="block text-[12px] text-brand-ink/70">Promo: {r.promotion.name}</span> : null}
        {r.abonoCop > 0 ? <span className="block text-[12px] font-bold text-brand-ink">Abonó {copFmt.format(r.abonoCop)}</span> : null}
      </td>
      <td className={cn(celda, "text-[13px] capitalize")}>
        {horarioTexto(r.bloques).split(" · ").map((t) => (
          <span key={t} className="block whitespace-nowrap">{t}</span>
        ))}
      </td>
      <td className={cn(celda, "whitespace-nowrap")}>{fechaCorta(r.startsOn)}</td>
      <td className={cn(celda, "whitespace-nowrap")}>
        {fechaCorta(r.holdUntil)}
        {textoVence ? <span className={cn("block text-[12px]", dias! <= 1 ? "font-bold text-brand-ink" : "text-brand-ink/70")}>{textoVence}</span> : null}
      </td>
      <td className={celda}>
        <ChipEstado atencion={vigente}>{TEXTO_ESTADO[r.status]}</ChipEstado>
      </td>
      <td className={celda}>
        {vigente ? (
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              onClick={onCopiar}
              aria-label={copiado ? `Link de ${r.nombre} copiado. Copiar otra vez` : `Copiar el link de pago de ${r.nombre}`}
              className={cn(copiado ? btnRowInk : btnRow, "min-w-[118px]")}
            >
              {copiado ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
              {copiado ? "Copiado" : "Copiar link"}
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger aria-label={`Más opciones de ${r.nombre}`} title="Más opciones" className={btnIcono}>
                <Ellipsis className="size-4" aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="rounded-none border-2 border-brand-ink bg-white p-1 shadow-none">
                {wa ? (
                  <DropdownMenuItem asChild className={opcionMenu}>
                    <a
                      href={urlWhatsApp(wa, `Hola ${r.nombre.split(/\s+/)[0]}, aquí está el link para confirmar tu cupo en Freaknenglish: ${linkDeReserva(r.codigo)}`)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <MessageCircle aria-hidden="true" /> Escribir por WhatsApp
                    </a>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={onAbono} className={opcionMenu}>
                  <HandCoins aria-hidden /> Registrar abono
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onPagada} className={opcionMenu}>
                  <Wallet aria-hidden="true" /> Ya pagó por otro lado
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onExtender} className={opcionMenu}>
                  <CalendarClock aria-hidden="true" /> Extender
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onCancelar} className={cn(opcionMenu, "text-red-800 focus:bg-red-50 focus:text-red-800")}>
                  <X aria-hidden="true" /> Cancelar reserva
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : (
          <p className="text-right text-[12px] text-brand-ink/70">
            {r.status === "pagada" ? (r.user ? `Pagó con ${r.user.fullName}` : "Pagada") : "—"}
          </p>
        )}
      </td>
    </tr>
  );
}

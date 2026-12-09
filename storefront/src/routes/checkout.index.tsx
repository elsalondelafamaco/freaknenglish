import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useRenovacion } from "@/lib/domain/renovacion";
import { copAcobrar } from "@/lib/domain/plans";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, Loader2 } from "lucide-react";
import { btnPrimary, focusRing } from "@/components/site/AuthShell";
import { Logo } from "@/components/site/Logo";
import { plansApi, subscriptionsApi } from "@/lib/api/endpoints";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useRastrearUnaVez } from "@/lib/meta-pixel";
import { usePromos } from "@/lib/domain/use-promos";
import { mejorPromo } from "@/lib/domain/promos";
import { PromoBadge, preciosParaMostrar } from "@/components/site/PromoBadge";
import { supportWhatsAppUrl } from "@/components/app/PlatformError";

export const Route = createFileRoute("/checkout/")({
  head: () => ({ meta: [{ title: "Elige tu plan — FreaknEnglish" }] }),
  component: CheckoutSelect,
});

const copFmt = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });

function CheckoutSelect() {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["plans"], queryFn: () => plansApi.list() });
  const subQ = useQuery({
    queryKey: ["me", "subscription"],
    queryFn: () => subscriptionsApi.mine(),
    enabled: !!user,
  });
  const sub = subQ.data as any;
  const end = sub?.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null;
  const { esRenovacion, cargando: cargandoRenovacion } = useRenovacion();
  const { promos } = usePromos();
  // Plan marcado (null = el de por defecto, ver abajo). Va con los demás hooks,
  // antes de los `return` tempranos.
  const [elegidoId, setElegidoId] = useState<string | null>(null);
  // Con el plan vigente se puede pagar cuando quiera (muchos pagan cuando cobran,
  // el 1–3 o el 15–18): el mes nuevo se suma al final del actual.
  const renovacionAnticipada = sub?.status === "active" && !!end && end.getTime() > Date.now();

  // Vio los planes. Va antes de los `return` tempranos: un hook no puede
  // depender de por cuál de ellos salga la página.
  useRastrearUnaVez(
    "ViewContent",
    () => ({
      content_type: "product",
      content_ids: (q.data?.plans ?? []).map((p: any) => p.id),
      content_category: "planes",
    }),
    !!q.data,
  );

  const trm = q.data?.trm?.valueCop ?? 0;
  const activos = (q.data?.plans ?? []).filter((p: any) => p.isActive !== false);
  // Quien renueva (ya tiene profe y horario) solo ve SU plan. Cambiar de plan al
  // pagar deja de ser renovación y el sistema le asigna otro profe al instante;
  // la gente lo hacía sin saberlo. El cambio se pide por WhatsApp. El servidor
  // también lo bloquea, esto es para no ofrecer lo que no se puede.
  const soloSuPlan = esRenovacion && !!sub?.planId;
  const plans = soloSuPlan ? activos.filter((p: any) => p.id === sub.planId) : activos;
  const cambioDePlanUrl = supportWhatsAppUrl("Hola, quiero cambiar mi plan de FreaknEnglish.");
  // Con tres o más planes arranca marcado el del medio (la intensidad que
  // suele elegirse); así "Elegir mi horario" nunca nace apagado.
  const elegido: any =
    plans.find((p: any) => p.id === elegidoId) ?? (plans.length >= 3 ? plans[1] : plans[0]) ?? null;

  // Precio visible de un plan. Dentro del checkout se muestra siempre el
  // descuento que se va a cobrar, también el de una promo "silenciosa" (de
  // enlace): silenciosa es no anunciarla en la home, no esconderle el precio a
  // quien está pagando.
  function precioDe(plan: any) {
    const conPromo = mejorPromo(promos, plan, trm, esRenovacion);
    return {
      conPromo,
      cop: conPromo ? conPromo.precio.finalCop : copAcobrar(plan, trm),
      mostrar: conPromo ? preciosParaMostrar(conPromo.precio) : null,
    };
  }

  return (
    <main className="min-h-screen bg-brand-cream px-5 py-6 md:py-12">
      <div className="mx-auto max-w-5xl">
        <Link to="/" aria-label="Inicio" className={`inline-flex min-h-11 items-center ${focusRing}`}>
          <Logo className="h-8 w-auto" />
        </Link>

        {renovacionAnticipada && sub?.pendienteDePago ? (
          // Mes fiado: este pago cubre el mes que ya está usando, no suma otro.
          <div className="mt-4 border-2 border-brand-ink bg-brand-yellow-soft px-4 py-3 text-sm text-brand-ink">
            <strong>Pago pendiente:</strong> este pago cubre el mes que ya estás usando (hasta el{" "}
            {end!.toLocaleDateString("es-CO", { day: "2-digit", month: "long" })}) — conservas tu horario y profesor.
          </div>
        ) : renovacionAnticipada ? (
          <div className="mt-4 border-2 border-brand-ink bg-brand-yellow-soft px-4 py-3 text-sm text-brand-ink">
            <strong>Renovación anticipada:</strong> tu nuevo mes empieza cuando termine el actual
            ({end!.toLocaleDateString("es-CO", { day: "2-digit", month: "long" })}) — conservas tu horario y profesor.
          </div>
        ) : null}

        {soloSuPlan ? (
          <header className="mt-5 max-w-2xl">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-brand-ink/70">Paso 1 de 3 · Tu plan</p>
            <h1 className="mt-2 font-display text-[32px] font-extrabold uppercase leading-[1.02] tracking-[-0.02em] text-brand-ink md:text-[52px]">
              Renueva tu <span className="marker-highlight">plan</span>
            </h1>
            <p className="mt-3 text-[15px] text-brand-ink/80">
              Sigues con tu mismo profe y tu mismo horario. ¿Quieres cambiar de plan?{" "}
              <a href={cambioDePlanUrl} target="_blank" rel="noreferrer" className={`font-bold text-brand-ink underline underline-offset-2 ${focusRing}`}>
                Escríbenos por WhatsApp
              </a>{" "}
              y te ayudamos sin que pierdas a tu profe.
            </p>
          </header>
        ) : (
          <header className="mt-5 max-w-2xl">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-brand-ink/70">Paso 1 de 3 · Elige tu plan</p>
            <h1 className="mt-2 font-display text-[32px] font-extrabold uppercase leading-[1.02] tracking-[-0.02em] text-brand-ink md:text-[52px]">
              Escoge tu <span className="marker-highlight">intensidad</span> y empieza ya
            </h1>
            <p className="mt-3 text-[15px] text-brand-ink/80">
              Puedes cambiar o cancelar cuando quieras.
            </p>
          </header>
        )}

        {/* Se espera también a saber si renueva (y cuál es su plan): si no, el
            botón nace apuntando al selector de horario, o con todos los planes,
            antes de que la respuesta corrija el destino. */}
        {q.isLoading || cargandoRenovacion || (!!user && subQ.isLoading) ? (
          <p role="status" className="mt-8 inline-flex items-center gap-2 text-sm font-semibold text-brand-ink/80">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Cargando planes…
          </p>
        ) : soloSuPlan && plans.length === 0 ? (
          // Su plan ya no se vende: no se le ofrece otro aquí (cambiaría de profe).
          <div className="mt-7 max-w-md border-2 border-brand-ink bg-white p-5 text-sm text-brand-ink">
            <p className="font-bold">Tu plan ya no está disponible para renovar en línea.</p>
            <p className="mt-1 text-brand-ink/80">Escríbenos y te ayudamos a pasarte a otro sin perder a tu profe ni tu horario.</p>
            <a href={cambioDePlanUrl} target="_blank" rel="noreferrer" className={`${btnPrimary} mt-4`}>
              Escribir por WhatsApp
            </a>
          </div>
        ) : (
          <>
            <div
              role="radiogroup"
              aria-label="Plan"
              className={`mt-7 grid gap-4 ${plans.length > 3 ? "sm:grid-cols-2 xl:grid-cols-4" : "md:grid-cols-3"}`}
            >
              {plans.map((plan: any) => {
                const activo = plan.id === elegido?.id;
                const { conPromo, cop, mostrar } = precioDe(plan);
                return (
                  <button
                    key={plan.id}
                    type="button"
                    role="radio"
                    aria-checked={activo}
                    onClick={() => setElegidoId(plan.id)}
                    className={`shadow-hard grid w-full grid-cols-[24px_1fr] gap-3 border-2 border-brand-ink p-4 text-left transition-colors md:p-5 ${focusRing} ${
                      activo
                        ? "bg-brand-ink text-brand-cream"
                        : "bg-white text-brand-ink hover:bg-brand-cream-soft"
                    }`}
                  >
                    {/* Marca de selección: el círculo siempre ocupa su sitio, así elegir no mueve nada. */}
                    <span
                      aria-hidden="true"
                      className={`relative mt-0.5 grid size-6 place-items-center rounded-full border-2 ${
                        activo ? "border-brand-cream bg-brand-cream text-brand-ink" : "border-brand-ink"
                      }`}
                    >
                      {activo ? <Check className="size-3.5" strokeWidth={3.4} /> : null}
                    </span>
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <span className="font-display text-[19px] font-extrabold uppercase leading-none md:text-[22px]">{plan.name}</span>
                        {conPromo ? <PromoBadge promo={conPromo.promo} /> : null}
                      </span>
                      <span className="mt-3 flex flex-wrap items-baseline gap-x-2">
                        {mostrar ? (
                          <span className={`text-sm font-bold line-through ${activo ? "text-brand-cream/80" : "text-brand-ink/70"}`}>
                            {mostrar.tachado}
                          </span>
                        ) : null}
                        <span className="font-display text-[30px] font-extrabold leading-none">
                          {mostrar ? mostrar.final : `$${plan.priceUsd ?? "—"}`}
                        </span>
                        <span className={`text-xs font-semibold uppercase tracking-[0.08em] ${activo ? "text-brand-cream/80" : "text-brand-ink/70"}`}>
                          {mostrar && !mostrar.enUsd ? "COP / mes" : "USD / mes"}
                        </span>
                      </span>
                      <span className={`mt-1.5 block text-xs ${activo ? "text-brand-cream/80" : "text-brand-ink/70"}`}>
                        Se cobra {copFmt.format(cop)} (TRM en vivo).
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            {elegido ? (
              <>
                {(elegido.features ?? []).length > 0 ? (
                  <ul className="mt-6 grid max-w-2xl gap-x-4 gap-y-2 text-sm text-brand-ink sm:grid-cols-2">
                    {(elegido.features ?? []).map((f: string) => (
                      <li key={f} className="flex items-start gap-2">
                        <span aria-hidden="true">✦</span>
                        {f}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-6 max-w-md">
                  <Link
                    // Renovar no vuelve a preguntar el horario: el banner de
                    // arriba lleva prometiendo "conservas tu horario y profesor"
                    // desde siempre, y hasta ahora nadie sostenía esa promesa.
                    to={esRenovacion ? "/checkout/$planId" : "/checkout/schedule/$planId"}
                    params={{ planId: elegido.id }}
                    className={btnPrimary}
                  >
                    {esRenovacion ? "Continuar al pago" : "Elegir mi horario"} <ArrowRight className="size-4" aria-hidden />
                  </Link>
                </div>
              </>
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}

import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, Check, Loader2, LogOut, MessageCircle, ShieldCheck, UserCog } from "lucide-react";
import { Logo } from "@/components/site/Logo";
import { Field, inputClass, ErrorBox, btnPrimary, focusRing, linkPlain } from "@/components/site/AuthShell";
import { LegalLinks } from "@/components/site/LegalLinks";
import { PhoneInput, validatePhone } from "@/components/app/PhoneInput";
import { checkoutApi, reservasPublicApi, type InfoDePago, type ReservaActiva } from "@/lib/api/endpoints";
import { ApiError } from "@/lib/api/client";
import { useZonaDelNavegador } from "@/lib/domain/zona-navegador";
import { cookiesDeMeta } from "@/lib/meta-pixel";
import { ZONA_BOGOTA, franjaEnZona, horaEn12, zonaDe } from "@/lib/domain/zona-horaria";
import { useAuth } from "@/lib/auth/AuthProvider";
import { PasoDePago } from "@/components/pago/PasoDePago";
import { borrarPago, guardarPago, leerPago, tomarLlaveDeLaUrl } from "@/lib/pago/pago-en-curso";
import { WHATSAPP_EQUIPO, urlWhatsApp } from "@/lib/reservas";

/**
 * Link de pago de una reserva de cupo. El plan, el profesor, el horario, la fecha
 * de inicio y el precio los dicta la reserva (el servidor), nunca esta página: aquí
 * solo se piden los datos de quien paga y se pasa al mismo paso de pago del checkout.
 */
export const Route = createFileRoute("/reserva/$codigo")({
  head: () => ({
    meta: [{ title: "Tu cupo reservado — FreaknEnglish" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  validateSearch: z.object({
    // Pago en curso: con esto la página lo retoma al recargar o al volver de Nequi o del banco.
    pago: z.string().optional().catch(undefined),
  }),
  component: ReservaPage,
});

type InfoDirecta = Extract<InfoDePago, { modo: "direct" }>;
const esDirecto = (i: InfoDePago | undefined | null): i is InfoDirecta => i?.modo === "direct";

const DAY_NAMES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const copFmt = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });

/** "2027-01-05" → "lunes 5 de enero", sin que la zona horaria lo corra un día. */
function fechaLarga(f: string): string {
  const [y, m, d] = f.split("-").map(Number);
  return new Intl.DateTimeFormat("es-CO", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

function Pantalla({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-screen bg-brand-cream px-5 py-6 md:py-12">
      <div className="mx-auto max-w-5xl">
        <Link to="/" aria-label="Inicio" className={`inline-flex min-h-11 items-center ${focusRing}`}>
          <Logo className="h-8 w-auto" />
        </Link>
        {children}
      </div>
    </main>
  );
}

/** El link ya no sirve para pagar: se dice por qué y se ofrece escribir al equipo. */
function Aviso({ titulo, texto, mensaje, cuenta }: { titulo: string; texto: string; mensaje: string; cuenta?: boolean }) {
  return (
    <Pantalla>
      <div className="shadow-hard mx-auto mt-10 max-w-md border-2 border-brand-ink bg-white p-7 text-center">
        <h1 className="font-display text-2xl font-extrabold uppercase leading-tight text-brand-ink">{titulo}</h1>
        <p className="mt-3 text-[15px] text-brand-ink/80">{texto}</p>
        <div className="mt-6 flex flex-col gap-3">
          <a href={urlWhatsApp(WHATSAPP_EQUIPO, mensaje)} target="_blank" rel="noreferrer" className={btnPrimary}>
            <MessageCircle className="size-4" aria-hidden /> Escribir por WhatsApp
          </a>
          {cuenta ? (
            <Link to="/login" className={`${linkPlain} justify-center`}>
              Entrar a mi cuenta
            </Link>
          ) : null}
        </div>
      </div>
    </Pantalla>
  );
}

function ReservaPage() {
  const { codigo } = Route.useParams();
  const { pago: pagoRaw } = Route.useSearch();
  const { user, signOut } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const zonaNavegador = useZonaDelNavegador();
  const zonaPropia = zonaDe(user?.timezone ?? zonaNavegador);
  // La llave del pago en curso se guarda con esta clave (no hay un planId en la URL).
  const clave = `reserva-${codigo}`;

  const resQ = useQuery({
    queryKey: ["reserva", codigo],
    queryFn: () => reservasPublicApi.porCodigo(codigo),
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
  });
  const infoQ = useQuery({ queryKey: ["checkout", "pago-info"], queryFn: () => checkoutApi.pagoInfo(), staleTime: 5 * 60_000 });
  const directo = esDirecto(infoQ.data) ? infoQ.data : null;

  const [pago, setPago] = useState<{ reference: string; llave: string } | null>(null);
  const [buscandoPago, setBuscandoPago] = useState(!!pagoRaw);
  useEffect(() => {
    let vigente = true;
    const p = tomarLlaveDeLaUrl(clave) ?? (pagoRaw ? leerPago(clave, pagoRaw) : null);
    if (p) {
      setPago({ reference: p.reference, llave: p.llave });
      setBuscandoPago(false);
    } else if (pagoRaw) {
      checkoutApi
        .status({ reference: pagoRaw })
        .then((r) => {
          if (!vigente) return;
          if (r.status === "APPROVED") nav({ to: "/checkout/return", search: { reference: pagoRaw }, replace: true });
          else setBuscandoPago(false);
        })
        .catch(() => vigente && setBuscandoPago(false));
    } else {
      setBuscandoPago(false);
    }
    return () => {
      vigente = false;
    };
  }, [clave, pagoRaw, nav]);

  const loggedIn = !!user;
  const [form, setForm] = useState({ fullName: "", email: "", document: "", phone: "" });
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (user) {
      setForm({
        fullName: user.fullName ?? "",
        email: user.email ?? "",
        document: (user as any).documentNumber ?? "",
        phone: user.phone ?? "",
      });
    }
  }, [user?.id]);

  const data = resQ.data;
  const horario = useMemo(
    () =>
      data && data.estado === "activa"
        ? [...data.bloques].sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.hour - b.hour)
        : [],
    [data],
  );

  if (resQ.isLoading) {
    return (
      <main role="status" className="flex min-h-screen items-center justify-center bg-brand-cream text-sm font-semibold text-brand-ink/80">
        <span className="inline-flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Cargando tu cupo…
        </span>
      </main>
    );
  }
  if (resQ.isError || !data) {
    const noExiste = resQ.error instanceof ApiError && resQ.error.status === 404;
    return (
      <Aviso
        titulo={noExiste ? "No encontramos este link" : "No pudimos abrir tu cupo"}
        texto={
          noExiste
            ? "Revisa que el link esté completo. Si lo copiaste de un mensaje, pídenos que te lo enviemos de nuevo."
            : "Hubo un problema de conexión. Recarga la página o escríbenos y te ayudamos."
        }
        mensaje="Hola, tengo un problema con mi link de reserva de cupo en Freaknenglish. ¿Me pueden ayudar?"
      />
    );
  }
  if (data.estado !== "activa") {
    const textos = {
      pagada: {
        titulo: "Este cupo ya está pagado",
        texto: `Gracias, ${data.nombre}. Si fuiste tú, entra a tu cuenta para ver tu horario. Si crees que es un error, escríbenos.`,
      },
      vencida: {
        titulo: "Este cupo ya venció",
        texto: `${data.nombre}, el tiempo para guardar tu horario terminó y la hora quedó libre. Escríbenos y revisamos si podemos reservarte uno nuevo.`,
      },
      cancelada: {
        titulo: "Este cupo ya no está disponible",
        texto: `${data.nombre}, esta reserva fue cancelada. Escríbenos y te ayudamos a encontrar un horario.`,
      },
    }[data.estado];
    return (
      <Aviso
        titulo={textos.titulo}
        texto={textos.texto}
        cuenta={data.estado === "pagada"}
        mensaje={`Hola, soy ${data.nombre}. Mi link de reserva de cupo en Freaknenglish aparece como ${data.estado === "pagada" ? "ya pagado" : data.estado === "vencida" ? "vencido" : "cancelado"}. ¿Me ayudan?`}
      />
    );
  }

  const r = data as ReservaActiva;
  const lockField = loggedIn;
  const pagando = !!pago && !!directo;

  async function submitForm(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!form.fullName.trim() || !form.email.trim() || !form.document.trim() || !form.phone.trim()) {
      setError("Nombre, email, documento y celular son obligatorios.");
      return;
    }
    const phoneError = validatePhone(form.phone);
    if (phoneError) {
      setError(phoneError);
      return;
    }
    if (!loggedIn) {
      if (password.length < 8) { setError("La contraseña debe tener al menos 8 caracteres."); return; }
      if (password !== password2) { setError("Las contraseñas no coinciden."); return; }
    }
    setLoading(true);
    try {
      const created = await checkoutApi.createIntent({
        planId: r.plan.id,
        // El servidor toma de la reserva el plan, el horario y el precio.
        reservaCodigo: codigo,
        customerEmail: form.email.trim().toLowerCase(),
        customerName: form.fullName.trim(),
        customerDocument: form.document.trim(),
        customerPhone: form.phone.trim(),
        userId: user?.id,
        password: loggedIn ? undefined : password,
        timezone: loggedIn ? undefined : zonaNavegador,
        ...cookiesDeMeta(),
        eventSourceUrl: window.location.href,
      });
      const info = created.modo === "direct" ? (directo ?? (await checkoutApi.pagoInfo().catch(() => null))) : null;
      if (info?.modo !== "direct") {
        window.location.href = created.checkoutUrl;
        return;
      }
      guardarPago({ reference: created.reference, llave: created.accessKey, planId: clave });
      setPago({ reference: created.reference, llave: created.accessKey });
      nav({ to: "/reserva/$codigo", params: { codigo }, search: { pago: created.reference }, replace: true });
      setLoading(false);
    } catch (err: any) {
      setError(err?.message ?? "No pudimos iniciar el pago. Intenta de nuevo.");
      setLoading(false);
      // Si el cupo cambió mientras tanto (se pagó, venció), se vuelve a leer.
      void qc.invalidateQueries({ queryKey: ["reserva", codigo] });
    }
  }

  function alAprobar() {
    if (!pago) return;
    borrarPago();
    qc.invalidateQueries({ queryKey: ["me"] });
    nav({ to: "/checkout/return", search: { reference: pago.reference }, replace: true });
  }

  const hayDescuento = r.precio.descuentoCop > 0;
  const abono = r.precio.abonoCop ?? 0;
  const hayAbono = abono > 0;
  // Lo que se cobra: el precio menos lo que ya abonó.
  const restante = r.precio.restanteCop ?? r.precio.finalCop;
  // Lo tachado junto al total: el precio con descuento si hay abono, si no la lista.
  const tachado = hayAbono ? r.precio.finalCop : hayDescuento ? r.precio.listaCop : null;

  return (
    <Pantalla>
      <header className="mt-6 max-w-2xl">
        <h1 className="font-display text-[32px] font-extrabold uppercase leading-[1.02] tracking-[-0.02em] text-brand-ink md:text-[44px]">
          {r.nombre}, tu <span className="marker-highlight">cupo</span> está guardado
        </h1>
        <p className="mt-3 text-[15px] text-brand-ink/80">
          {pagando
            ? "Elige cómo quieres pagar para confirmarlo."
            : `Lo guardamos hasta el ${fechaLarga(r.holdUntil)}. Paga antes de esa fecha para asegurar tu profesor y tu horario.`}
        </p>
      </header>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="shadow-hard border-2 border-brand-ink bg-white p-5 md:p-7">
          {pagando ? (
            <>
              <section
                aria-label="Resumen"
                className="mb-4 flex items-baseline justify-between gap-3 border-2 border-brand-ink bg-brand-cream-soft px-3 py-2 text-[13px] text-brand-ink lg:hidden"
              >
                <span>
                  <b>{r.plan.name}</b>
                  {r.precio.etiqueta ? <> · {r.precio.etiqueta}</> : null}
                </span>
                <span className="shrink-0">
                  {tachado !== null ? (
                    <span className="mr-1.5 text-xs text-brand-ink/70 line-through">{copFmt.format(tachado)}</span>
                  ) : null}
                  {hayAbono ? <span className="mr-1 text-xs">Te falta</span> : null}
                  <b className="font-display text-[17px] font-extrabold">{copFmt.format(restante)}</b>
                </span>
              </section>
              <PasoDePago
                info={directo!}
                pago={pago!}
                datos={{ telefono: form.phone, documento: form.document, nombre: form.fullName }}
                onAprobado={alAprobar}
              />
            </>
          ) : buscandoPago || (pago && infoQ.isLoading) ? (
            <p role="status" className="inline-flex items-center gap-2 py-10 text-sm font-semibold text-brand-ink/80">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Cargando…
            </p>
          ) : (
            <>
              {loggedIn ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-2 border-brand-ink bg-brand-cream-soft px-4 py-3 text-sm">
                  <span className="inline-flex items-center gap-1.5 text-brand-ink">
                    <UserCog className="size-4" /> Pagas con <strong>{user!.email}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={async () => { await signOut(); }}
                    className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border-2 border-brand-ink bg-white px-4 text-xs font-bold text-brand-ink hover:bg-brand-cream-soft ${focusRing}`}
                  >
                    <LogOut className="size-3.5" /> No soy yo · usar otra cuenta
                  </button>
                </div>
              ) : (
                <div className="border-2 border-brand-ink bg-brand-cream-soft px-4 py-3 text-sm text-brand-ink">
                  ¿Ya tienes cuenta?{" "}
                  <Link to="/login" search={{ redirect: `/reserva/${codigo}` }} className="font-bold underline">
                    Inicia sesión
                  </Link>{" "}
                  y volvemos aquí para autocompletar tus datos.
                </div>
              )}

              <form onSubmit={submitForm} className="mt-5 flex flex-col gap-4">
                <Field label="Nombre completo" htmlFor="fullName">
                  <input id="fullName" className={inputClass} value={form.fullName}
                    onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                    autoComplete="name" required readOnly={lockField} disabled={lockField} />
                </Field>
                <Field label="Correo" htmlFor="email" hint={loggedIn ? "El de tu cuenta." : "Aquí te enviaremos la confirmación."}>
                  <input id="email" type="email" className={inputClass} value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    autoComplete="email" required readOnly={lockField} disabled={lockField} />
                </Field>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <Field label="Documento" htmlFor="document" hint="Obligatorio para facturación.">
                    <input id="document" className={inputClass} value={form.document}
                      onChange={(e) => setForm({ ...form, document: e.target.value })}
                      inputMode="numeric" required readOnly={lockField} disabled={lockField} />
                  </Field>
                  <Field label="Celular" htmlFor="phone">
                    <PhoneInput id="phone" value={form.phone}
                      onChange={(phone) => setForm({ ...form, phone })}
                      required disabled={lockField} />
                  </Field>
                </div>
                {!loggedIn ? (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <Field label="Contraseña" htmlFor="password" hint="Mínimo 8 caracteres — con ella entrarás a tu portal.">
                      <input id="password" type="password" className={inputClass} value={password}
                        onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required minLength={8} />
                    </Field>
                    <Field label="Confirmar contraseña" htmlFor="password2">
                      <input id="password2" type="password" className={inputClass} value={password2}
                        onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" required minLength={8} />
                    </Field>
                  </div>
                ) : null}
                <ErrorBox>{error}</ErrorBox>
                <button type="submit" disabled={loading} className={`${btnPrimary} mt-1`}>
                  {loading ? (directo ? "Preparando el pago…" : "Redirigiendo al pago…") : "Continuar al pago"}
                </button>
                <LegalLinks />
              </form>
            </>
          )}
        </div>

        <aside
          aria-label="Tu cupo"
          className={`order-first border-2 border-brand-ink bg-brand-yellow-soft p-5 md:p-6 lg:order-none lg:sticky lg:top-6 lg:h-fit ${pagando ? "hidden lg:block" : ""}`}
        >
          <h2 className="font-display text-xl font-extrabold uppercase text-brand-ink">{r.plan.name}</h2>
          <p className="mt-1 text-sm text-brand-ink">Clases 1 a 1 con <b>{r.profesor}</b></p>

          <dl className="mt-3 space-y-1 border-2 border-brand-ink bg-white p-3 text-sm text-brand-ink">
            {hayDescuento ? (
              <>
                <div className="flex justify-between gap-3">
                  <dt>Precio</dt>
                  <dd className="text-brand-ink/70 line-through">{copFmt.format(r.precio.listaCop)}</dd>
                </div>
                <div className="flex justify-between gap-3 font-bold">
                  <dt>{r.precio.etiqueta ?? "Descuento"}</dt>
                  <dd>−{copFmt.format(r.precio.descuentoCop)}</dd>
                </div>
              </>
            ) : null}
            {hayAbono ? (
              <>
                {hayDescuento ? (
                  <div className="flex justify-between gap-3 border-t-2 border-brand-ink pt-1">
                    <dt>Total con descuento</dt>
                    <dd>{copFmt.format(r.precio.finalCop)}</dd>
                  </div>
                ) : (
                  <div className="flex justify-between gap-3">
                    <dt>Precio</dt>
                    <dd>{copFmt.format(r.precio.finalCop)}</dd>
                  </div>
                )}
                <div className="flex justify-between gap-3 font-bold">
                  <dt>Ya abonaste</dt>
                  <dd>−{copFmt.format(abono)}</dd>
                </div>
              </>
            ) : null}
            <div className={`flex justify-between gap-3 font-extrabold ${hayDescuento || hayAbono ? "border-t-2 border-brand-ink pt-1" : ""}`}>
              <dt>{hayAbono ? "Te falta" : "Se cobra"}</dt>
              <dd>{copFmt.format(restante)}</dd>
            </div>
            <p className="pt-0.5 text-xs font-normal text-brand-ink/70">{hayAbono ? "Pago del saldo de un mes. TRM en vivo." : "Pago de un mes. TRM en vivo."}</p>
          </dl>

          <div className="mt-4 border-2 border-brand-ink bg-white p-3">
            <p className="inline-flex items-center gap-1.5 text-sm font-bold text-brand-ink">
              <CalendarCheck className="size-4" aria-hidden /> Empiezas el {fechaLarga(r.startsOn)}
            </p>
            <ul className="mt-2 space-y-1 text-sm text-brand-ink">
              {horario.map((sl) => {
                // Las dos horas: la suya, que es como piensa, y la de Colombia, que es la que rige.
                const suya = franjaEnZona(sl.weekday, sl.hour, zonaPropia);
                const propia = zonaPropia !== ZONA_BOGOTA;
                return (
                  <li key={`${sl.weekday}-${sl.hour}`}>
                    <b>{DAY_NAMES[propia ? suya.weekday : sl.weekday]}</b> ·{" "}
                    {propia ? horaEn12(suya.hour, suya.minuto) : horaEn12(sl.hour)}
                    {propia ? (
                      <span className="text-brand-ink/70">
                        {" "}({DAY_NAMES[sl.weekday].toLowerCase()} {horaEn12(sl.hour)} en Colombia)
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-xs text-brand-ink/70">Cupo guardado hasta el {fechaLarga(r.holdUntil)}.</p>
          </div>

          <ul className="mt-4 space-y-2 text-sm text-brand-ink">
            <li className="flex items-start gap-2">
              <Check className="mt-0.5 size-4 shrink-0" strokeWidth={3} /> Al pagar, este profesor y este horario quedan a tu nombre.
            </li>
          </ul>
          <div className="mt-5 flex items-center gap-2 border-2 border-brand-ink bg-white p-3 text-xs text-brand-ink">
            <ShieldCheck className="size-4 shrink-0 text-brand-ink" />
            Pago seguro. Tus datos viajan cifrados.
          </div>
        </aside>
      </div>
    </Pantalla>
  );
}

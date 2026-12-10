import { useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ExternalLink, FileText, GripVertical, Plus, RotateCcw, Save, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { adminApi, type SiteFaq } from "@/lib/api/endpoints";
import { DEFAULT_FAQS, DEFAULT_SITE_CONTENT, MEDIA_SLOTS } from "@/lib/site-content";
import { Cargando, EstadoError, PageHeader, focusRing } from "@/components/app/AppUi";
import { inputBase } from "@/components/teacher/TeacherUi";
import { imagenAWebp, miniaturaDeVideo } from "@/lib/media-tools";

/** Arriba de esto un video de la home pesa demasiado para celulares (y para la factura). */
const VIDEO_PESADO_MB = 15;

export const Route = createFileRoute("/_authenticated/admin/site")({
  head: () => ({ meta: [{ title: "Contenido del sitio — Admin Freakn'" }] }),
  component: AdminSite,
});

const QK = ["admin", "site-content"] as const;

function AdminSite() {
  const q = useQuery({ queryKey: QK, queryFn: () => adminApi.siteContent() });

  if (q.isLoading) return <Cargando>Cargando el contenido del sitio…</Cargando>;
  if (q.isError) return <EstadoError onRetry={() => void q.refetch()}>No se pudo cargar el contenido del sitio.</EstadoError>;

  return (
    <div className="flex flex-col gap-8">
      <PageHeader eyebrowText="Admin · Oferta" title="Contenido de la home" highlight="home">
        Imágenes, videos, preguntas frecuentes, documentos legales y redes. La home tiene respaldos incluidos: si un
        recurso no está configurado (o la API se cae), se muestra el contenido por defecto y el sitio nunca se rompe.
      </PageHeader>
      <MediaCard overrides={q.data!.media} testimonials={q.data!.testimonials ?? {}} />
      <FaqCard current={q.data!.faqs} />
      <LegalCard legal={q.data!.legal} />
      <SocialCard social={q.data!.social} />
    </div>
  );
}

/** Sube el archivo al storage con clave estable `site/<slot>` y devuelve la URL pública versionada. */
async function uploadSiteAsset(slot: string, file: File): Promise<string> {
  const sig = await adminApi.signSiteUpload({ filename: file.name, contentType: file.type, siteSlot: slot });
  const put = await fetch(sig.uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
  if (!put.ok) throw new Error(`Error subiendo el archivo (${put.status})`);
  // `?v=` rompe cache del navegador: la clave (y la URL base) es siempre la misma.
  return `${sig.publicUrl}?v=${Date.now()}`;
}

// ─── Media (imágenes y videos de la home) ─────────────────────────────────
function MediaCard({
  overrides,
  testimonials,
}: {
  overrides: Record<string, string>;
  testimonials: Record<string, { name?: string; role?: string }>;
}) {
  return (
    <section className="bg-white p-5 border-2 border-brand-ink">
      <h3 className="font-display text-[18px] font-extrabold uppercase leading-tight tracking-[-0.01em] text-brand-ink">Imágenes y videos</h3>
      <p className="text-xs text-brand-ink/70">
        Cada recurso indica dónde aparece en la home. Reemplazar un archivo mantiene la misma URL
        (storage) — el cambio se ve de inmediato. Los slots de video sin archivo no muestran botón de
        play en la home.
      </p>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {MEDIA_SLOTS.map((slot) => (
          <MediaSlotRow
            key={slot.id}
            slot={slot}
            overrides={overrides}
            currentUrl={overrides[slot.id]}
            testimonial={testimonials[slot.id]}
          />
        ))}
      </div>
    </section>
  );
}

function MediaSlotRow({
  slot,
  overrides,
  currentUrl,
  testimonial,
}: {
  slot: (typeof MEDIA_SLOTS)[number];
  overrides: Record<string, string>;
  currentUrl?: string;
  testimonial?: { name?: string; role?: string };
}) {
  const esTestimonio = slot.kind === "image" && slot.id.startsWith("testimonial-");
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const defaultUrl = DEFAULT_SITE_CONTENT.media[slot.id];
  const effective = currentUrl ?? defaultUrl;

  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const optimizado = slot.kind === "image" ? await imagenAWebp(file) : file;
      const url = await uploadSiteAsset(slot.id, optimizado);
      const media: Record<string, string> = { [slot.id]: url };

      // Video nuevo sin foto propia en su slot de imagen: se genera sola una
      // miniatura WebP. Así la home nunca usa el video como miniatura (eso
      // descargaba el video entero en cada visita desde iPhone).
      const slotImagen = slot.kind === "video" ? slot.id.replace(/-video$/, "-image") : null;
      if (slotImagen && slotImagen !== slot.id && MEDIA_SLOTS.some((s) => s.id === slotImagen) && !overrides[slotImagen]) {
        const mini = await miniaturaDeVideo(file);
        if (mini) media[slotImagen] = await uploadSiteAsset(slotImagen, mini);
      }

      await adminApi.updateSiteContent({ media });
      toast.success(`${slot.label} actualizado`);
      if (slot.kind === "video" && file.size > VIDEO_PESADO_MB * 1024 * 1024) {
        toast.warning(
          `El video pesa ${Math.round(file.size / 1024 / 1024)} MB. Para la home conviene exportarlo en 720p y que pese menos de ${VIDEO_PESADO_MB} MB: carga más rápido en celular y cuesta menos.`,
        );
      }
      qc.invalidateQueries({ queryKey: [...QK] });
      qc.invalidateQueries({ queryKey: ["site-content"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Error subiendo el archivo");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function restoreDefault() {
    setBusy(true);
    try {
      await adminApi.updateSiteContent({ media: { [slot.id]: null } });
      toast.success("Se restauró el contenido por defecto");
      qc.invalidateQueries({ queryKey: [...QK] });
      qc.invalidateQueries({ queryKey: ["site-content"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex gap-3 p-3 border border-brand-ink/25">
      <div className="size-20 shrink-0 overflow-hidden border border-brand-ink/25 bg-brand-cream-soft">
        {effective ? (
          slot.kind === "video" ? (
            <video src={effective} muted playsInline preload="metadata" className="h-full w-full object-cover" />
          ) : (
            <img src={effective} alt={slot.label} className="h-full w-full object-cover" />
          )
        ) : (
          <div className="flex h-full items-center justify-center text-[11px] text-brand-ink/70">Sin archivo</div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-xs font-bold text-brand-ink">{slot.label}</span>
          {currentUrl ? (
            <span className="inline-flex items-center rounded-full border-[1.5px] border-brand-ink bg-brand-yellow-soft px-2.5 py-0.5 text-[11px] font-bold text-brand-ink">personalizado</span>
          ) : (
            <span className="inline-flex items-center rounded-full border-[1.5px] border-brand-ink bg-white px-2.5 py-0.5 text-[11px] font-bold text-brand-ink">default</span>
          )}
        </div>
        <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-brand-ink/70">{slot.where}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-9 px-3.5 text-[12px] border-2 border-brand-ink bg-brand-ink text-brand-cream hover:text-brand-cream dark:text-white disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
          >
            <Upload className="size-3" /> {busy ? "Subiendo…" : currentUrl ? "Reemplazar" : "Subir"}
          </button>
          {currentUrl ? (
            <button
              type="button"
              disabled={busy}
              onClick={restoreDefault}
              className="inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-9 px-3.5 text-[12px] border-2 border-brand-ink bg-white text-brand-ink hover:bg-brand-cream-soft hover:text-brand-ink disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
            >
              <RotateCcw className="size-3" /> Restaurar default
            </button>
          ) : null}
          <input
            ref={fileRef}
            type="file"
            accept={slot.kind === "video" ? "video/*" : "image/*"}
            className="hidden"
            onChange={(e) => onFile(e.target.files?.[0])}
          />
        </div>

        {/* En los testimonios, nombre y rol se editan aquí mismo: es donde el
            admin sube la foto de esa persona, así no hay que buscarlos en otra
            pantalla. */}
        {esTestimonio ? <TestimonioTextos slot={slot.id} actual={testimonial} /> : null}
      </div>
    </div>
  );
}

/** Nombre y subtítulo de un testimonio. Vacío = el texto por defecto de la home. */
function TestimonioTextos({
  slot,
  actual,
}: {
  slot: string;
  actual?: { name?: string; role?: string };
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(actual?.name ?? "");
  const [role, setRole] = useState(actual?.role ?? "");
  useEffect(() => {
    setName(actual?.name ?? "");
    setRole(actual?.role ?? "");
  }, [actual?.name, actual?.role]);

  const sucio = (actual?.name ?? "") !== name || (actual?.role ?? "") !== role;

  const guardar = useMutation({
    mutationFn: () => adminApi.updateSiteContent({ testimonials: { [slot]: { name, role } } }),
    onSuccess: () => {
      toast.success("Testimonio actualizado");
      qc.invalidateQueries({ queryKey: [...QK] });
      qc.invalidateQueries({ queryKey: ["site-content"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Error"),
  });

  const input = inputBase;

  return (
    <div className="mt-2 grid gap-1.5 border-t border-brand-ink/15 pt-2">
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Nombre (ej. Carlos M.)"
        className={input}
      />
      <input
        value={role}
        onChange={(e) => setRole(e.target.value)}
        placeholder="Subtítulo (ej. Profesional en Marketing)"
        className={input}
      />
      {sucio ? (
        <button
          type="button"
          onClick={() => guardar.mutate()}
          disabled={guardar.isPending}
          className="justify-self-start inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-9 px-3.5 text-[12px] border-2 border-brand-ink bg-brand-ink text-brand-cream hover:text-brand-cream dark:text-white disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
        >
          {guardar.isPending ? "Guardando…" : "Guardar textos"}
        </button>
      ) : null}
    </div>
  );
}

// ─── FAQs ─────────────────────────────────────────────────────────────────
function FaqCard({ current }: { current: SiteFaq[] | null }) {
  const qc = useQueryClient();
  const [faqs, setFaqs] = useState<SiteFaq[]>(current ?? DEFAULT_FAQS);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    setFaqs(current ?? DEFAULT_FAQS);
    setDirty(false);
  }, [current]);

  const saveM = useMutation({
    mutationFn: (next: SiteFaq[] | null) => adminApi.updateSiteContent({ faqs: next }),
    onSuccess: () => {
      toast.success("Preguntas frecuentes guardadas");
      qc.invalidateQueries({ queryKey: [...QK] });
      qc.invalidateQueries({ queryKey: ["site-content"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Error"),
  });

  const edit = (i: number, patch: Partial<SiteFaq>) => {
    setFaqs((prev) => prev.map((f, j) => (j === i ? { ...f, ...patch } : f)));
    setDirty(true);
  };
  const move = (i: number, dir: -1 | 1) => {
    setFaqs((prev) => {
      const next = [...prev];
      const j = i + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
    setDirty(true);
  };

  const valid = faqs.every((f) => f.q.trim() && f.a.trim());

  return (
    <section className="bg-white p-5 border-2 border-brand-ink">
      <h3 className="font-display text-[18px] font-extrabold uppercase leading-tight tracking-[-0.01em] text-brand-ink">Preguntas frecuentes</h3>
      <p className="text-xs text-brand-ink/70">
        Se muestran en la sección FAQ de la home. Si la API no responde, la home usa las preguntas
        por defecto quemadas en el sitio.
      </p>
      <div className="mt-3 flex flex-col gap-3">
        {faqs.map((f, i) => (
          <div key={i} className="p-3 border border-brand-ink/25">
            <div className="flex items-start gap-2">
              <div className="flex flex-col items-center gap-0.5 text-brand-ink/70">
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className={`inline-grid size-9 place-items-center rounded-full hover:bg-brand-cream-soft disabled:opacity-30 ${focusRing}`} aria-label={`Subir la pregunta ${i + 1}`}><ArrowUp className="size-4" aria-hidden="true" /></button>
                <GripVertical className="size-3.5" aria-hidden="true" />
                <button type="button" onClick={() => move(i, 1)} disabled={i === faqs.length - 1} className={`inline-grid size-9 place-items-center rounded-full hover:bg-brand-cream-soft disabled:opacity-30 ${focusRing}`} aria-label={`Bajar la pregunta ${i + 1}`}><ArrowDown className="size-4" aria-hidden="true" /></button>
              </div>
              <div className="flex-1">
                <input
                  value={f.q}
                  onChange={(e) => edit(i, { q: e.target.value })}
                  placeholder="Pregunta"
                  className="w-full px-3 py-2 text-sm font-semibold min-h-11 border-2 border-brand-ink bg-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
                />
                <textarea
                  value={f.a}
                  onChange={(e) => edit(i, { a: e.target.value })}
                  placeholder="Respuesta"
                  rows={3}
                  className="mt-2 w-full px-3 py-2 text-sm min-h-11 border-2 border-brand-ink bg-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setFaqs((prev) => prev.filter((_, j) => j !== i));
                  setDirty(true);
                }}
                className="inline-grid size-9 place-items-center rounded-full text-red-800 hover:bg-red-50 disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
                aria-label={`Eliminar la pregunta ${i + 1}`}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            setFaqs((prev) => [...prev, { q: "", a: "" }]);
            setDirty(true);
          }}
          className="inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-11 px-4 text-[13px] border-2 border-brand-ink bg-white text-brand-ink hover:bg-brand-cream-soft hover:text-brand-ink disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
        >
          <Plus className="size-3.5" /> Agregar pregunta
        </button>
        <button
          type="button"
          onClick={() => saveM.mutate(faqs)}
          disabled={saveM.isPending || !dirty || !valid}
          className="inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-11 px-4 text-[13px] border-2 border-brand-ink bg-brand-ink text-brand-cream hover:text-brand-cream dark:text-white disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
        >
          <Save className="size-3.5" /> {saveM.isPending ? "Guardando…" : "Guardar preguntas"}
        </button>
        <button
          type="button"
          onClick={() => saveM.mutate(null)}
          disabled={saveM.isPending}
          className="inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-11 px-4 text-[13px] border-2 border-brand-ink bg-white text-brand-ink hover:bg-brand-cream-soft hover:text-brand-ink disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
        >
          <RotateCcw className="size-3.5" /> Restaurar predeterminadas
        </button>
      </div>
      {!valid ? <p className="mt-2 text-xs font-semibold text-red-800">Hay preguntas o respuestas vacías.</p> : null}
    </section>
  );
}

// ─── Legal (PDFs) ─────────────────────────────────────────────────────────
const LEGAL_DOCS = [
  { key: "privacy", slot: "legal-privacy", label: "Política de privacidad" },
  { key: "terms", slot: "legal-terms", label: "Términos y condiciones" },
] as const;

function LegalCard({ legal }: { legal: Record<string, string> }) {
  const qc = useQueryClient();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  async function onFile(doc: (typeof LEGAL_DOCS)[number], file: File | undefined) {
    if (!file) return;
    if (file.type !== "application/pdf") {
      toast.error("Debe ser un PDF");
      return;
    }
    setBusyKey(doc.key);
    try {
      const url = await uploadSiteAsset(doc.slot, file);
      await adminApi.updateSiteContent({ legal: { [doc.key]: url } });
      toast.success(`${doc.label} actualizado`);
      qc.invalidateQueries({ queryKey: [...QK] });
      qc.invalidateQueries({ queryKey: ["site-content"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Error subiendo el PDF");
    } finally {
      setBusyKey(null);
    }
  }

  async function clearDoc(doc: (typeof LEGAL_DOCS)[number]) {
    setBusyKey(doc.key);
    try {
      await adminApi.updateSiteContent({ legal: { [doc.key]: null } });
      toast.success(`${doc.label} eliminado del footer`);
      qc.invalidateQueries({ queryKey: [...QK] });
      qc.invalidateQueries({ queryKey: ["site-content"] });
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section className="bg-white p-5 border-2 border-brand-ink">
      <h3 className="font-display text-[18px] font-extrabold uppercase leading-tight tracking-[-0.01em] text-brand-ink">Documentos legales (PDF)</h3>
      <p className="text-xs text-brand-ink/70">
        Aparecen en el footer de la home y en los checkboxes de aceptación del checkout/registro.
        Se abren en pestaña aparte (no se descargan). Sin documento, el link no se muestra.
      </p>
      <div className="mt-3 flex flex-col gap-2">
        {LEGAL_DOCS.map((doc) => {
          const url = legal[doc.key];
          const busy = busyKey === doc.key;
          return (
            <div key={doc.key} className="flex flex-wrap items-center gap-2 p-3 border border-brand-ink/25">
              <FileText className="size-4 shrink-0 text-brand-ink/70" />
              <span className="min-w-40 text-sm font-semibold text-brand-ink">{doc.label}</span>
              {url ? (
                <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1 text-xs font-bold text-brand-ink underline">
                  Ver PDF actual <ExternalLink className="size-3" />
                </a>
              ) : (
                <span className="text-xs text-brand-ink/70">Sin documento — no se muestra en el sitio</span>
              )}
              <div className="ml-auto flex items-center gap-2">
                <label className="inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-9 px-3.5 text-[12px] border-2 border-brand-ink bg-brand-ink text-brand-cream hover:text-brand-cream dark:text-white disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow">
                  <Upload className="size-3" /> {busy ? "Subiendo…" : url ? "Reemplazar" : "Subir PDF"}
                  <input
                    type="file"
                    accept="application/pdf"
                    className="hidden"
                    disabled={busy}
                    onChange={(e) => onFile(doc, e.target.files?.[0] ?? undefined)}
                  />
                </label>
                {url ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => clearDoc(doc)}
                    className="inline-grid size-9 place-items-center rounded-full text-red-800 hover:bg-red-50 disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
                    aria-label={`Quitar ${doc.label}`}
                  >
                    <Trash2 className="size-4" />
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ─── Redes sociales ──────────────────────────────────────────────────────
function SocialCard({ social }: { social: Record<string, string> }) {
  const qc = useQueryClient();
  const [instagram, setInstagram] = useState("");
  const [facebook, setFacebook] = useState("");
  useEffect(() => {
    setInstagram(social.instagram ?? DEFAULT_SITE_CONTENT.social.instagram ?? "");
    setFacebook(social.facebook ?? DEFAULT_SITE_CONTENT.social.facebook ?? "");
  }, [social]);

  const saveM = useMutation({
    mutationFn: () =>
      adminApi.updateSiteContent({
        social: { instagram: instagram.trim() || null, facebook: facebook.trim() || null },
      }),
    onSuccess: () => {
      toast.success("Redes actualizadas");
      qc.invalidateQueries({ queryKey: [...QK] });
      qc.invalidateQueries({ queryKey: ["site-content"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Error"),
  });

  return (
    <section className="bg-white p-5 border-2 border-brand-ink">
      <h3 className="font-display text-[18px] font-extrabold uppercase leading-tight tracking-[-0.01em] text-brand-ink">Redes sociales</h3>
      <p className="text-xs text-brand-ink/70">Links de la columna “Síguenos” del footer. Vacío = no se muestra.</p>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <label className="block text-xs font-bold text-brand-ink">
          Instagram
          <input
            value={instagram}
            onChange={(e) => setInstagram(e.target.value)}
            placeholder="https://www.instagram.com/freaknenglish/"
            className="mt-1 w-full px-3 py-2 text-sm min-h-11 border-2 border-brand-ink bg-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
          />
        </label>
        <label className="block text-xs font-bold text-brand-ink">
          Facebook
          <input
            value={facebook}
            onChange={(e) => setFacebook(e.target.value)}
            placeholder="https://www.facebook.com/freaknenglish"
            className="mt-1 w-full px-3 py-2 text-sm min-h-11 border-2 border-brand-ink bg-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
          />
        </label>
      </div>
      <button
        type="button"
        onClick={() => saveM.mutate()}
        disabled={saveM.isPending}
        className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-full font-bold min-h-11 px-4 text-[13px] border-2 border-brand-ink bg-brand-ink text-brand-cream hover:text-brand-cream dark:text-white disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-ink focus-visible:ring-[6px] focus-visible:ring-brand-yellow"
      >
        <Save className="size-3.5" /> {saveM.isPending ? "Guardando…" : "Guardar redes"}
      </button>
    </section>
  );
}

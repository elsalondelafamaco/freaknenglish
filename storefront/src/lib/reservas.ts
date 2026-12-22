/** WhatsApp del equipo (el mismo que usa la página del Wrap). */
export const WHATSAPP_EQUIPO = "573012646770";

/** El link de pago de una reserva. En local apunta a la propia máquina, para poder probarlo. */
export function linkDeReserva(codigo: string) {
  const base = import.meta.env.DEV ? window.location.origin : "https://freaknenglish.com";
  return `${base}/reserva/${codigo}`;
}

/** Celular colombiano → número de WhatsApp con prefijo de país. Null si no se reconoce. */
export function whatsappDe(telefono: string | null | undefined): string | null {
  const d = (telefono ?? "").replace(/\D/g, "");
  if (d.length === 10 && d.startsWith("3")) return `57${d}`;
  if (d.length === 12 && d.startsWith("57")) return d;
  return d.length >= 10 && d.length <= 15 ? d : null;
}

export const urlWhatsApp = (numero: string, mensaje: string) => `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}`;

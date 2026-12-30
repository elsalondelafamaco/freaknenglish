import { createHash } from 'node:crypto'
import * as dotenv from 'dotenv'
import { z } from 'zod'

// Carga backend/.env ANTES de validar. En Railway no existe el archivo (las
// vars vienen del entorno) y dotenv es no-op; además dotenv nunca sobreescribe
// variables ya presentes en process.env. Sin esto, `nest start` local explota
// con ZodError porque este módulo puede importarse antes que ConfigModule.
dotenv.config()

// La contraseña de ejemplo estuvo publicada en el repositorio. Se reconoce por su
// huella para no volver a escribirla aquí.
const EXAMPLE_PASSWORD_SHA256 = '3ac8772481faa3fa9531ef9ff0c5651fd60285402a12318dbc412760854b2c1b'

const isExamplePassword = (value: string) =>
  createHash('sha256').update(value.trim()).digest('hex') === EXAMPLE_PASSWORD_SHA256

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(16),
  JWT_REFRESH_SECRET: z.string().min(16),
  JWT_EXPIRES_IN: z.string().default('15m'),
  // ─── Bootstrap de producción ──────────────────────────────────────────
  // Si al arrancar no existe NINGÚN admin, se crea uno con estas credenciales
  // Sin las dos no se crea ninguno. Cambia la contraseña apenas entres.
  ADMIN_EMAIL: z.string().trim().default(''),
  ADMIN_PASSWORD: z.string().default(''),
  JWT_REFRESH_EXPIRES_IN: z.string().default('30d'),
  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
  GOOGLE_CALLBACK_URL: z.string().optional().default(''),
  RESEND_API_KEY: z.string().optional().default(''),
  RESEND_FROM: z.string().default('Freakn <hola@mail.freaknenglish.com>'),
  RESEND_REPLY_TO: z.string().optional().default(''),
  BRAND_NAME: z.string().default('FreaknEnglish'),
  BRAND_TAGLINE: z.string().default('1 a 1 en vivo'),
  BRAND_COLOR: z.string().default('#FEF6C7'),
  BRAND_INK: z.string().default('#0A0A0A'),
  BRAND_ACCENT: z.string().default('#0A0A0A'),
  BRAND_LOGO_URL: z.string().optional().default('https://freaknenglish.com/logo-email.png'),
  BRAND_SUPPORT_EMAIL: z.string().optional().default(''),
  WOMPI_PUBLIC_KEY: z.string().optional().default(''),
  WOMPI_PRIVATE_KEY: z.string().optional().default(''),
  WOMPI_INTEGRITY_SECRET: z.string().optional().default(''),
  WOMPI_EVENTS_SECRET: z.string().optional().default(''),
  WOMPI_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  // Wompi rechaza redirect-urls a localhost. Siempre apuntamos a producción,
  // independientemente de PUBLIC_SITE_URL (que en dev puede ser localhost).
  WOMPI_REDIRECT_URL: z.string().url().default('https://freaknenglish.com/checkout/return'),
  // Dispersión de nómina vía Wompi (Payouts). Deshabilitado por defecto:
  // el admin aprueba/gestiona cada pago manualmente hasta habilitarlo.
  WOMPI_PAYOUTS_ENABLED: z.enum(['true','false']).default('false').transform((v) => v === 'true'),
  PUBLIC_SITE_URL: z.string().url().default('https://freaknenglish.com'),
  CORS_ORIGINS: z.string().default('https://freaknenglish.com,http://localhost:5173'),
  TEACHER_PAYRATE_COP: z.coerce.number().default(15000),
  // Ventana (horas) para cancelar/reagendar de forma autónoma. Fallback si
  // no existe la clave `reschedule_lock_hours` en app_settings.
  RESCHEDULE_LOCK_HOURS: z.coerce.number().default(24),
  // ─── WhatsApp (andamiaje: listo pero deshabilitado) ───────────────────
  // Cuando WHATSAPP_ENABLED=true y hay credenciales, el WhatsAppTransport
  // enviará mensajes. Mientras esté en false, solo registra (no-op).
  WHATSAPP_ENABLED: z.enum(['true','false']).default('false').transform((v) => v === 'true'),
  WHATSAPP_PROVIDER: z.enum(['cloud', 'twilio']).default('cloud'),
  WHATSAPP_API_TOKEN: z.string().optional().default(''),
  WHATSAPP_PHONE_ID: z.string().optional().default(''),
  WHATSAPP_FROM: z.string().optional().default(''),

  // ─── Meta (API de Conversiones) ─────────────────────────────────────────
  // Manda las compras a Meta desde el servidor, además del píxel del
  // navegador. Sin las dos primeras queda apagado y no sale nada.
  META_PIXEL_ID: z.string().optional().default(''),
  // Secreto: se genera en Events Manager → el píxel → Settings → Conversions API.
  META_CAPI_TOKEN: z.string().optional().default(''),
  // Solo para probar: con esto los eventos aparecen en Events Manager → Test
  // Events y no cuentan para las campañas. Se quita al terminar la prueba.
  META_TEST_EVENT_CODE: z.string().optional().default(''),
}).superRefine((values, ctx) => {
  if (values.NODE_ENV === 'production' && isExamplePassword(values.ADMIN_PASSWORD)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ADMIN_PASSWORD'],
      message: 'Es la contraseña de ejemplo, que es pública. Pon una propia para arrancar en producción.',
    })
  }
})

export const env = schema.parse(process.env)
export type Env = z.infer<typeof schema>

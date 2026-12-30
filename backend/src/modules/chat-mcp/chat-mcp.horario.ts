import type { SlotRef } from '../scheduling/slots.service'

const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']
const NOMBRES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

/** 18 → «6:00 p. m.» */
export const horaEnTexto = (h: number) => `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? 'a. m.' : 'p. m.'}`
export const diaEnTexto = (weekday: number) => NOMBRES[weekday]
export const franjasEnTexto = (slots: SlotRef[]) =>
  slots.map((s) => `${diaEnTexto(s.weekday)} ${horaEnTexto(s.hour)}`).join(', ')

const HORA = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/

function leerHora(texto: string): number | string {
  const m = HORA.exec(texto)
  if (!m) return `No se entiende la hora «${texto}».`
  let h = Number(m[1])
  if (m[2] && m[2] !== '00') return 'Las clases empiezan en punto: usa una hora sin minutos.'
  if (m[3]) {
    if (h < 1 || h > 12) return `No se entiende la hora «${texto}».`
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0)
  } else if (!m[2] && h >= 1 && h <= 12) {
    // «a las 6» puede ser de la mañana o de la tarde: no se adivina.
    return `Falta saber si las ${h} son de la mañana o de la tarde.`
  }
  return h > 23 ? `No se entiende la hora «${texto}».` : h
}

/**
 * «lunes 18:00, miércoles 6 pm» → franjas en hora de Colombia. Una sola hora al
 * final vale para todos los días: «lunes, miércoles y viernes a las 18:00».
 * Devuelve un texto cuando algo no se entiende.
 */
export function leerFranjas(crudo: string): SlotRef[] | string {
  const texto = crudo
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/(\d)\s*([ap])\.?\s*m\b\.?/g, '$1$2m')
    .replace(/\b(?:a las|a la|los|el|y)\b/g, ' ')
    .replace(/[,;]/g, ' ')
  const franjas: SlotRef[] = []
  let sinHora: number[] = []
  for (const palabra of texto.split(/\s+/).filter(Boolean)) {
    const weekday = DIAS.indexOf(palabra)
    if (weekday >= 0) {
      sinHora.push(weekday)
      continue
    }
    if (!/^\d/.test(palabra)) return `No se entiende «${palabra.slice(0, 30)}». Usa días y horas, como «lunes 18:00, miércoles 18:00».`
    if (sinHora.length === 0) return 'Cada hora va después de su día.'
    const hour = leerHora(palabra)
    if (typeof hour === 'string') return hour
    for (const d of sinHora) franjas.push({ weekday: d, hour })
    sinHora = []
  }
  if (sinHora.length > 0) return `Falta la hora del ${NOMBRES[sinHora[0]]}.`
  if (franjas.length === 0) return 'Falta decir los días y las horas.'
  return franjas
}

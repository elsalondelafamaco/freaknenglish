import { createHash, timingSafeEqual } from 'crypto'

/** Un sistema de chat autorizado. Solo se conoce el hash de su clave. */
export interface ClienteChat {
  nombre: string
  hash: Buffer
}

const FORMATO = /^([a-z0-9-]{1,40}):([0-9a-f]{64})$/

/**
 * Lee `CHAT_MCP_KEYS`: `nombre:sha256` separados por comas. Una entrada mal
 * escrita se descarta y se avisa, sin tumbar el arranque ni repetir su contenido
 * en el registro (alguien pudo pegar ahí la clave en claro).
 */
export function leerClientes(crudo: string, avisar: (m: string) => void = () => {}): ClienteChat[] {
  const clientes: ClienteChat[] = []
  crudo.split(',').forEach((parte, i) => {
    const texto = parte.trim()
    if (!texto) return
    const m = FORMATO.exec(texto)
    if (!m) return avisar(`CHAT_MCP_KEYS: la entrada ${i + 1} no tiene la forma nombre:sha256 y se ignoró`)
    if (clientes.some((c) => c.nombre === m[1])) return avisar(`CHAT_MCP_KEYS: el nombre de la entrada ${i + 1} está repetido y se ignoró`)
    clientes.push({ nombre: m[1], hash: Buffer.from(m[2], 'hex') })
  })
  return clientes
}

/** El dueño de la clave que llega en `Authorization: Bearer …`, o null. */
export function clienteDe(clientes: ClienteChat[], authorization: unknown): ClienteChat | null {
  if (typeof authorization !== 'string') return null
  const m = /^Bearer ([\x21-\x7e]{32,200})$/i.exec(authorization)
  if (!m) return null
  const hash = createHash('sha256').update(m[1]).digest()
  let encontrado: ClienteChat | null = null
  // Se recorren todos: el tiempo no depende de cuál coincide.
  for (const c of clientes) if (timingSafeEqual(c.hash, hash)) encontrado = c
  return encontrado
}

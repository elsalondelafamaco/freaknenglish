import { All, Controller, Logger, Post, Req, Res } from '@nestjs/common'
import { ApiExcludeController } from '@nestjs/swagger'
import type { Request, Response } from 'express'
import { env } from '../../config/env'
import { clienteDe, leerClientes } from './chat-mcp.keys'
import { ChatMcpTools, HERRAMIENTAS } from './chat-mcp.tools'

const VERSIONES = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const VENTANA_MS = 60_000

/**
 * Conexión de solo lectura para plataformas de chat (MCP por HTTP, sin sesión).
 * Da lo mismo que ya muestra el sitio: planes, promoción vigente y horarios con
 * cupo. Nada de alumnos, profesores ni pagos. Ver docs/conexion-chat.md.
 */
@ApiExcludeController()
@Controller('mcp/chat')
export class ChatMcpController {
  private readonly log = new Logger(ChatMcpController.name)
  private readonly clientes = leerClientes(env.CHAT_MCP_KEYS, (m) => this.log.warn(m))
  /** Un contador por clave: hay tantos como clientes configurados. */
  private readonly ventanas = new Map<string, { hasta: number; usadas: number }>()

  constructor(private tools: ChatMcpTools) {}

  /** @endpoint POST /api/v1/mcp/chat */
  @Post()
  async recibir(@Req() req: Request, @Res() res: Response) {
    res.setHeader('Cache-Control', 'no-store')
    if (this.clientes.length === 0) return this.rechazar(res, 404, 'No existe.')
    // Es una conexión entre servidores: un navegador siempre manda `Origin`.
    if (req.headers.origin) return this.rechazar(res, 403, 'Origen no permitido.')
    const cliente = clienteDe(this.clientes, req.headers.authorization)
    if (!cliente) {
      res.setHeader('WWW-Authenticate', 'Bearer')
      return this.rechazar(res, 401, 'Clave no válida.')
    }
    const espera = this.sinCupo(cliente.nombre)
    if (espera) {
      res.setHeader('Retry-After', String(espera))
      return this.rechazar(res, 429, 'Demasiadas llamadas.')
    }

    const m = req.body as Record<string, any> | undefined
    // Un lote metería muchas llamadas en una sola cuenta del límite.
    if (!m || typeof m !== 'object' || Array.isArray(m) || m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
      return this.rechazar(res, 400, 'Se espera un solo mensaje JSON-RPC.')
    }
    if (m.id === undefined) return res.status(202).end()
    if (typeof m.id !== 'string' && typeof m.id !== 'number') return this.rechazar(res, 400, 'El id no es válido.')

    const responder = (cuerpo: object) => res.status(200).json({ jsonrpc: '2.0', id: m.id, ...cuerpo })
    const error = (code: number, message: string) => responder({ error: { code, message } })
    switch (m.method) {
      case 'initialize': {
        const pedida = m.params?.protocolVersion
        return responder({
          result: {
            protocolVersion: VERSIONES.includes(pedida) ? pedida : VERSIONES[0],
            capabilities: { tools: {} },
            serverInfo: { name: 'freaknenglish', version: '1.0.0' },
          },
        })
      }
      case 'ping':
        return responder({ result: {} })
      case 'tools/list':
        return responder({ result: { tools: HERRAMIENTAS } })
      case 'tools/call': {
        const nombre = m.params?.name
        if (!this.tools.existe(nombre)) return error(-32602, 'Esa herramienta no existe.')
        const inicio = Date.now()
        const r = await this.tools.llamar(nombre, m.params?.arguments).catch((e: Error) => {
          this.log.error(`${nombre} falló: ${e.name}`)
          return {
            ok: false as const,
            error: { code: 'unavailable', message: 'No se pudo consultar en este momento.', retryable: true, retry_after_s: null },
          }
        })
        // Quién, qué y cuánto tardó. Nunca los datos de la consulta.
        this.log.log(`cliente=${cliente.nombre} herramienta=${nombre} resultado=${r.ok ? 'ok' : r.error.code} ms=${Date.now() - inicio}`)
        return responder({
          result: { content: [{ type: 'text', text: JSON.stringify(r) }], structuredContent: r, isError: !r.ok },
        })
      }
      default:
        return error(-32601, 'Método no disponible.')
    }
  }

  @All()
  otroMetodo(@Res() res: Response) {
    if (this.clientes.length === 0) return this.rechazar(res, 404, 'No existe.')
    res.setHeader('Allow', 'POST')
    return this.rechazar(res, 405, 'Usa POST.')
  }

  /** Segundos que faltan si la clave ya gastó su minuto; 0 si puede seguir. */
  private sinCupo(nombre: string): number {
    const ahora = Date.now()
    const v = this.ventanas.get(nombre)
    if (!v || v.hasta <= ahora) {
      this.ventanas.set(nombre, { hasta: ahora + VENTANA_MS, usadas: 1 })
      return 0
    }
    v.usadas++
    return v.usadas > env.CHAT_MCP_PER_MINUTE ? Math.max(1, Math.ceil((v.hasta - ahora) / 1000)) : 0
  }

  private rechazar(res: Response, status: number, message: string) {
    return res.status(status).json({ jsonrpc: '2.0', id: null, error: { code: status === 429 ? -32029 : -32600, message } })
  }
}

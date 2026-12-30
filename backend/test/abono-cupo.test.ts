/**
 * Separar un cupo pagando la mitad por Wompi. Necesita una base de datos vacía y
 * local, porque lo que se prueba es que dos pagos a la vez no se pisen:
 *   PRUEBA_DATABASE_URL=postgresql://…localhost…/prueba pnpm test
 */
import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import { CheckoutService } from '../src/modules/checkout/checkout.service'
import { PromotionsService } from '../src/modules/promotions/promotions.service'
import { guardarHasta, mitadDe, motivoInicioInvalido, ventanaDeAbono } from '../src/modules/reservas/reserva-reglas'
import { ReservasService } from '../src/modules/reservas/reservas.service'
import { SlotsService } from '../src/modules/scheduling/slots.service'
import { AbonoCupoService } from '../src/modules/wompi/abono-cupo.service'
import { WompiService } from '../src/modules/wompi/wompi.service'

describe('las reglas', () => {
  const enero = new Date('2027-01-31T15:00:00Z')
  it('se empieza entre mañana y un mes, en días de Colombia', () => {
    expect(ventanaDeAbono(enero)).toEqual({ desde: '2027-02-01', hasta: '2027-02-28' })
    // 11 p. m. del 5 en Bogotá ya es 6 en UTC.
    expect(ventanaDeAbono(new Date('2027-01-06T04:00:00Z')).desde).toBe('2027-01-06')
    for (const f of ['2027-01-31', '2027-03-01', '2027-02-30', 'mañana', '', null]) expect(motivoInicioInvalido(f, enero)).not.toBeNull()
    expect(motivoInicioInvalido('2027-02-28', enero)).toBeNull()
  })
  it('el cupo se guarda hasta el final del día anterior', () => {
    expect(guardarHasta(new Date('2027-02-10T05:00:00Z'), enero).toISOString()).toBe('2027-02-10T04:59:59.999Z')
    expect(guardarHasta(new Date('2027-01-31T05:00:00Z'), enero).toISOString()).toBe('2027-02-01T04:59:59.999Z')
  })
  it('la mitad sale en pesos enteros', () => expect(mitadDe(350001)).toBe(175001))
})

const url = process.env.PRUEBA_DATABASE_URL
const local = !!url && ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
;(local ? describe : describe.skip)('separar el cupo', () => {
  const prisma = new PrismaClient({ datasources: { db: { url: url ?? 'postgresql://x@localhost/x' } } }) as any
  const correos: any[] = []
  const activados: string[] = []
  const nada = new Proxy({}, { get: () => async () => undefined }) as any
  const avisos = { enqueue: async (n: any) => void (correos.some((c) => c.dedupeKey === n.dedupeKey) || correos.push(n)) } as any
  const slots = new SlotsService(prisma)
  const promos = new PromotionsService(prisma)
  const cambio = { getCurrentTrm: async () => ({ valueCop: 4000 }) } as any
  const reservas = new ReservasService(prisma, slots, nada, promos, cambio, nada)
  const checkout = new CheckoutService(prisma, cambio, slots, promos, reservas)
  const abonos = new AbonoCupoService(prisma, slots, avisos)
  const subs = { activateForUser: async (id: string) => void activados.push(id) } as any
  const wompi = new WompiService(prisma, subs, avisos, nada, slots, { reportarCompra: async () => {} } as any, nada, nada, abonos)

  const HORARIO = [1, 3, 5].map((weekday) => ({ weekday, hour: 18 }))
  const pedir = (correo: string, cambios: object = {}) =>
    checkout.createIntent({
      planId: 'p3', customerEmail: correo, customerName: 'Ana <b>Ruiz', customerPhone: '3001112233', customerDocument: '1234567',
      slots: HORARIO, abonoEmpiezaEl: ventanaDeAbono().hasta, ...cambios,
    })
  const pagar = (i: { reference: string; amountInCents: number }, cambios: object = {}) =>
    wompi.finalizeTransaction({ id: `tx-${i.reference}`, reference: i.reference, status: 'APPROVED', amount_in_cents: i.amountInCents, currency: 'COP', customer_email: '', ...cambios } as any)
  const profe = (id: string) =>
    prisma.user.create({
      data: { id, email: `${id}@x.co`, fullName: id, role: 'teacher', availability: { create: [1, 3, 5].map((weekday) => ({ weekday, startsAt: '17:00', endsAt: '20:00' })) } },
    })

  beforeEach(async () => {
    correos.length = 0
    activados.length = 0
    for (const t of ['paymentEvent', 'scheduleSlot', 'paymentIntent', 'reservaCupo', 'promotion', 'teacherAvailability', 'subscription', 'user', 'plan']) await prisma[t].deleteMany()
    ;(promos as any).cache = null
    await prisma.plan.create({ data: { id: 'p3', name: '3 días', daysPerWeek: 3, priceCop: 1, priceUsd: 100 } })
    await profe('t1')
  })
  afterAll(() => prisma.$disconnect())

  it('cobra la mitad que pone el servidor y no separa nada hasta que Wompi confirma', async () => {
    const i = await pedir('ana@x.co', { amountInCents: 100 })
    expect(i.amountInCents).toBe(200000 * 100)
    expect((await reservas.cotizarAbono('p3')).abonoCop).toBe(200000)
    expect(await prisma.reservaCupo.count()).toBe(0)
    await pagar(i)
    const r = await prisma.reservaCupo.findFirst({ include: { slots: true } })
    expect(r).toMatchObject({ status: 'activa', abonoCop: 200000, correo: 'ana@x.co', teacherId: 't1' })
    expect(r.slots.map((s: any) => s.status)).toEqual(['reserved', 'reserved', 'reserved'])
    expect(activados).toEqual([])
    expect(await prisma.user.count({ where: { role: 'student' } })).toBe(0)
    expect(correos).toHaveLength(1)
    expect(correos[0].vars).toMatchObject({ fullName: 'Ana', link: expect.stringContaining(`/reserva/${r.codigo}`) })
  })
  it('el mismo aviso repetido, también a la vez, separa un solo cupo', async () => {
    const i = await pedir('ana@x.co')
    await Promise.all([pagar(i), pagar(i), pagar(i)])
    const intent = await prisma.paymentIntent.findFirst()
    expect(await Promise.all([1, 2, 3].map(() => abonos.confirmar({ ...intent, reservaId: null })))).toEqual([null, null, null])
    expect(await prisma.reservaCupo.count()).toBe(1)
    expect(await prisma.scheduleSlot.count()).toBe(3)
    expect(correos).toHaveLength(1)
  })
  it('dos personas no separan el mismo horario', async () => {
    const r = await Promise.allSettled([pedir('ana@x.co'), pedir('beto@x.co')])
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await prisma.paymentIntent.count()).toBe(1)
  })
  it('si pagó tarde y otro tomó la hora, busca otro profe; sin ninguno, lo revisa una persona', async () => {
    const [ana] = [await pedir('ana@x.co')]
    await prisma.scheduleSlot.deleteMany()
    const beto = await pedir('beto@x.co')
    await profe('t2')
    await pagar(ana)
    expect((await prisma.reservaCupo.findFirst()).teacherId).toBe('t2')
    await pagar(beto)
    expect(await prisma.reservaCupo.count()).toBe(2)

    await prisma.scheduleSlot.deleteMany()
    const caro = await pedir('caro@x.co')
    await prisma.scheduleSlot.updateMany({ where: { status: 'pending' }, data: { status: 'active', intentId: null } })
    await prisma.teacherAvailability.deleteMany()
    expect(await pagar(caro)).toMatchObject({ review: true })
    const i = await prisma.paymentIntent.findFirst({ where: { customerEmail: 'caro@x.co' } })
    expect(i).toMatchObject({ status: 'APPROVED', reservaId: null, reviewReason: expect.stringContaining('ya no tiene profesor') })
  })
  it('no separa con otro monto ni con un pago rechazado', async () => {
    const i = await pedir('ana@x.co')
    await pagar(i, { status: 'DECLINED', id: 'a' })
    expect(await pagar(i, { amount_in_cents: 100, id: 'b' })).toMatchObject({ review: true })
    expect(await prisma.reservaCupo.count()).toBe(0)
  })
  it('no deja separar sin horario, sin profesor, en otra fecha ni a quien ya es alumno', async () => {
    await expect(pedir('a@x.co', { slots: [] })).rejects.toThrow('horario')
    await expect(pedir('a@x.co', { abonoEmpiezaEl: '2020-01-01' })).rejects.toThrow('mañana')
    await expect(pedir('a@x.co', { slots: HORARIO.map((s) => ({ ...s, hour: 7 })) })).rejects.toThrow('ocuparse')
    await prisma.user.create({ data: { email: 'yo@x.co', fullName: 'Yo', role: 'student', subscription: { create: { planId: 'p3', status: 'active' } } } })
    await expect(pedir('yo@x.co')).rejects.toThrow('alumnos nuevos')
  })
  it('la promoción de hoy queda fijada aunque venza, y cuenta un solo uso', async () => {
    const promo = await prisma.promotion.create({ data: { name: 'x', discountType: 'PERCENT', discountValue: 35, maxRedemptions: 1 } })
    const i = await pedir('ana@x.co')
    expect(i.amountInCents).toBe(130000 * 100)
    await pagar(i)
    expect((await promos.listar())[0].redemptions).toBe(0)
    await prisma.promotion.update({ where: { id: promo.id }, data: { endsAt: new Date(Date.now() - 1000) } })
    const { codigo } = await prisma.reservaCupo.findFirst()
    expect((await reservas.resumenPublico(codigo) as any).precio).toMatchObject({ finalCop: 260000, abonoCop: 130000, restanteCop: 130000 })
    const resto = await checkout.createIntent({ planId: 'otro', customerEmail: 'ana@x.co', customerName: 'Ana', customerPhone: '3001112233', customerDocument: '1', reservaCodigo: codigo })
    expect(resto.amountInCents).toBe(130000 * 100)
    await pagar(resto)
    expect(activados).toHaveLength(1)
    expect((await promos.listar())[0].redemptions).toBe(1)
  })
  it('recuerda una vez antes de vencer y avisa al equipo cuando vence', async () => {
    await prisma.user.create({ data: { id: 'adm', email: 'adm@x.co', fullName: 'Adm', role: 'admin' } })
    await pagar(await pedir('ana@x.co'))
    correos.length = 0
    await abonos.avisar()
    expect(correos).toHaveLength(0)
    await prisma.reservaCupo.updateMany({ data: { createdAt: new Date(Date.now() - 5 * 864e5), holdUntil: new Date(Date.now() + 864e5) } })
    await abonos.avisar()
    await abonos.avisar()
    expect(correos.map((c) => c.template)).toEqual(['cupo_separado'])
    await prisma.reservaCupo.updateMany({ data: { holdUntil: new Date(Date.now() - 1000) } })
    await slots.expirarReservasVencidas()
    await abonos.avisar()
    await abonos.avisar()
    expect(correos).toHaveLength(2)
    expect(correos[1]).toMatchObject({ userId: 'adm', inAppOnly: true })
    expect(await prisma.scheduleSlot.count()).toBe(0)
  })
})

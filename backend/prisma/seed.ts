/**
 * Prisma seed — replicates storefront/src/lib/domain/seed.ts so anyone can
 * sign in with the demo users documented in docs/migration.md.
 *
 * La contraseña sale de SEED_PASSWORD. Si falta, se inventa una y se imprime.
 * Solo para bases locales: con NODE_ENV=production no corre.
 *
 * Run with:  bun run prisma:seed   (or)  npx tsx prisma/seed.ts
 */
import { PrismaClient, AppRole, EnglishLevel } from '@prisma/client'
import * as argon2 from 'argon2'
import { randomBytes } from 'node:crypto'

const prisma = new PrismaClient()

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('El seed crea usuarios de prueba: no se corre en producción.')
  }
  // Plans (must match storefront/src/lib/domain/plans.ts)
  const plans = [
    { id: '3-dias', name: '3 días / semana', daysPerWeek: 3, priceCop: 280000 },
    { id: '4-dias', name: '4 días / semana', daysPerWeek: 4, priceCop: 360000 },
    { id: '5-dias', name: '5 días / semana', daysPerWeek: 5, priceCop: 420000 },
  ]
  for (const p of plans) {
    await prisma.plan.upsert({
      where: { id: p.id },
      update: p,
      create: { ...p, features: [] },
    })
  }

  const password = process.env.SEED_PASSWORD || randomBytes(9).toString('base64url')
  const pw = await argon2.hash(password)
  const users = [
    { email: 'estudiante@freakn.dev', fullName: 'Estudiante Demo', role: AppRole.student, englishLevel: EnglishLevel.beginner },
    { email: 'profe@freakn.dev', fullName: 'Profe Demo', role: AppRole.teacher, englishLevel: null },
    { email: 'admin@freakn.dev', fullName: 'Admin Demo', role: AppRole.admin, englishLevel: null },
  ]
  for (const u of users) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: { passwordHash: pw },
      create: {
        email: u.email,
        passwordHash: pw,
        fullName: u.fullName,
        role: u.role,
        englishLevel: u.englishLevel,
        emailVerifiedAt: new Date(),
      },
    })
  }

  // El estudiante demo NO trae suscripción ni horario: así el flujo
  // onboarding → pago → horario queda visible al iniciar sesión.
  // Se limpia cualquier estado previo por si el seed ya se corrió antes.
  const student = await prisma.user.findUniqueOrThrow({ where: { email: 'estudiante@freakn.dev' } })
  await prisma.subscription.deleteMany({ where: { userId: student.id } })
  await prisma.user.update({
    where: { id: student.id },
    data: {
      phone: null,
      documentNumber: null,
      onboardedAt: null,
      schedulePreferences: undefined,
      scheduleAssignmentStatus: null,
    },
  })

  console.log(`✔ Seed completo. Contraseña de los tres usuarios: ${password}`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())

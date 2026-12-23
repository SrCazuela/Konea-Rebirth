// Este comando administrativo cambia el rol de una cuenta elegida explícitamente y valida
// primero sus argumentos.

import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { env } from '../config/env.js'
import { closeDatabaseConnection, db } from '../db/client.js'
import { users } from '../db/schema.js'

// El comando administrativo valida sus opciones antes de elegir la cuenta y el rol que
// modificará.
const argumentsSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(['student', 'professor', 'moderator', 'admin']),
})

// Leemos una opción concreta de la línea de comandos sin interpretar texto como instrucciones.
function readOption(name: string) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

// Validamos la selección de cuenta y rol antes de aplicar el cambio administrativo.
async function main() {
  if (
    env.NODE_ENV === 'production' &&
    !process.argv.includes('--confirm-production')
  ) {
    throw new Error(
      'En producción debes agregar --confirm-production de forma explícita.',
    )
  }

  const input = argumentsSchema.parse({
    email: readOption('email'),
    role: readOption('role'),
  })

  const [updatedUser] = await db
    .update(users)
    .set({ role: input.role, updatedAt: new Date() })
    .where(eq(users.email, input.email))
    .returning({ id: users.id })

  if (!updatedUser) {
    throw new Error('No existe una cuenta local con ese correo.')
  }

  console.log(`Rol actualizado a ${input.role}.`)
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await closeDatabaseConnection()
}

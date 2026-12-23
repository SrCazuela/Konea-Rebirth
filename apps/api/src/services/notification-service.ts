// La creación de avisos se concentra aquí para respetar los límites de las columnas y evitar
// notificarse a uno mismo.

import { db } from '../db/client.js'
import { notifications } from '../db/schema.js'

// El texto del aviso se recorta por caracteres para respetar el límite real de la columna.
function truncateForColumn(value: string, maximumLength: number) {
  const characters = Array.from(value)
  if (characters.length <= maximumLength) return value
  return `${characters.slice(0, maximumLength - 3).join('')}...`
}

// Evitamos avisos a la misma persona que hizo la acción y guardamos un contenido acotado.
export async function createNotification(input: {
  userId: string
  actorId?: string
  type: typeof notifications.$inferInsert.type
  title: string
  body: string
  href?: string
  resourceId?: string
}) {
  if (input.actorId && input.actorId === input.userId) return
  await db.insert(notifications).values({
    ...input,
    title: truncateForColumn(input.title, 160),
    body: truncateForColumn(input.body, 500),
    href: input.href ? truncateForColumn(input.href, 500) : undefined,
  })
}

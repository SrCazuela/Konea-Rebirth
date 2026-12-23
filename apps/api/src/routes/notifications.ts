// Cada cuenta consulta y marca sus propios avisos, con datos públicos del actor cuando sigue
// disponible.

import { and, count, desc, eq, isNull, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { Router } from 'express'
import { db } from '../db/client.js'
import { notifications, profiles } from '../db/schema.js'
import { ApiError } from '../errors/api-error.js'
import { parseId } from '../http/validation.js'
import {
  getAuthenticatedUser,
  requireAuthentication,
} from '../middleware/authentication.js'

const actorProfiles = alias(profiles, 'notification_actor_profiles')

// Los avisos exponen lo necesario para la bandeja, junto al perfil público del actor si sigue
// presente.
const notificationSelection = {
  id: notifications.id,
  type: notifications.type,
  title: notifications.title,
  body: notifications.body,
  href: notifications.href,
  resourceId: notifications.resourceId,
  readAt: notifications.readAt,
  createdAt: notifications.createdAt,
  actor: {
    id: notifications.actorId,
    username: actorProfiles.username,
    displayName: actorProfiles.displayName,
    avatarUrl: actorProfiles.avatarUrl,
  },
}

// Consultamos los avisos de esta cuenta junto a los datos públicos del actor cuando existen.
async function loadNotifications(userId: string, condition?: SQL) {
  const rows = await db
    .select(notificationSelection)
    .from(notifications)
    .leftJoin(actorProfiles, eq(notifications.actorId, actorProfiles.userId))
    .where(and(eq(notifications.userId, userId), condition))
    .orderBy(desc(notifications.createdAt))
    .limit(50)

  return rows.map((notification) => ({
    ...notification,
    actor: notification.actor.id ? notification.actor : null,
  }))
}

// Contamos solo los avisos pendientes de leer de la persona autenticada.
async function getUnreadCount(userId: string) {
  const [result] = await db
    .select({ total: count() })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))

  return Number(result?.total ?? 0)
}

export const notificationsRouter = Router()

notificationsRouter.use(requireAuthentication)

// La bandeja devuelve los avisos de esta cuenta con información pública del actor.
notificationsRouter.get('/', async (_request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const [userNotifications, unreadCount] = await Promise.all([
    loadNotifications(currentUser.id),
    getUnreadCount(currentUser.id),
  ])

  response.json({ notifications: userNotifications, unreadCount })
})

// El indicador cuenta solo notificaciones propias todavía no leídas.
notificationsRouter.get('/unread-count', async (_request, response) => {
  const currentUser = getAuthenticatedUser(response)
  response.json({ unreadCount: await getUnreadCount(currentUser.id) })
})

// Marcamos la bandeja del usuario actual, sin afectar avisos de otras cuentas.
notificationsRouter.post('/read-all', async (_request, response) => {
  const currentUser = getAuthenticatedUser(response)

  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.userId, currentUser.id),
        isNull(notifications.readAt),
      ),
    )

  response.json({ updated: true, unreadCount: 0 })
})

// La marca individual exige que el aviso pertenezca al usuario autenticado.
notificationsRouter.patch(
  '/:notificationId/read',
  async (request, response) => {
    const currentUser = getAuthenticatedUser(response)
    const notificationId = parseId(
      request.params.notificationId,
      'Se requiere una notificación válida.',
    )
    const [updated] = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.id, notificationId),
          eq(notifications.userId, currentUser.id),
        ),
      )
      .returning({ id: notifications.id })

    if (!updated) {
      throw new ApiError(
        404,
        'NOTIFICATION_NOT_FOUND',
        'La notificación no existe.',
      )
    }

    const [notification] = await loadNotifications(
      currentUser.id,
      eq(notifications.id, updated.id),
    )

    response.json({
      notification,
      unreadCount: await getUnreadCount(currentUser.id),
    })
  },
)

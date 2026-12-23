// La bandeja y la campana comparten los estados de lectura que confirma el servidor.

import { apiRequest } from './base'

export type NotificationType =
  | 'connection'
  | 'like'
  | 'comment'
  | 'reply'
  | 'message'
  | 'task'
  | 'moderation'
  | 'support_request'

export type KoneaNotification = {
  id: string
  type: NotificationType
  title: string
  body: string
  href: string | null
  resourceId: string | null
  readAt: string | null
  createdAt: string
  actor?: {
    id: string
    username: string
    displayName: string
    avatarUrl: string | null
  } | null
}

// La lista y su contador llegan juntos para que la campana coincida con el panel.
export async function getNotifications() {
  return apiRequest<{
    notifications: KoneaNotification[]
    unreadCount: number
  }>('/notifications')
}

// El sondeo de la campana descarga sólo el contador que necesita.
export async function getUnreadNotificationCount() {
  const response = await apiRequest<{ unreadCount: number }>(
    '/notifications/unread-count',
  )
  return response.unreadCount
}

// Marcar una notificación devuelve el nuevo contador autorizado por el servidor.
export async function markNotificationRead(notificationId: string) {
  return apiRequest<{
    notification?: KoneaNotification
    unreadCount: number
  }>(`/notifications/${encodeURIComponent(notificationId)}/read`, {
    method: 'PATCH',
  })
}

// La lectura masiva es explícita y no depende de recorrer botones uno por uno.
export async function markAllNotificationsRead() {
  return apiRequest<{ updated: boolean; unreadCount: number }>(
    '/notifications/read-all',
    {
      method: 'POST',
    },
  )
}

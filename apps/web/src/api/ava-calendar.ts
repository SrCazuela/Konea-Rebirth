// El calendario ICS se consulta y sincroniza a través de la API de Konea.

import { apiRequest } from './base'

export type AvaCalendarEvent = {
  id: string
  title: string
  description: string | null
  location: string | null
  courseName: string | null
  startsAt: string
  endsAt: string | null
  allDay: boolean
}

export type AvaCalendarOverview = {
  sync: {
    lastSyncedAt: string
    lastEventCount: number
  } | null
  upcomingCount: number
  events: AvaCalendarEvent[]
}

// Consultamos la última sincronización guardada, sin volver a descargar el calendario AVA.
export function getAvaCalendar() {
  return apiRequest<AvaCalendarOverview>('/ava-calendar')
}

// La API recibe el enlace ICS y se encarga de leerlo y validar los eventos.
export function syncAvaCalendar(calendarUrl: string) {
  return apiRequest<AvaCalendarOverview & { importedCount: number }>(
    '/ava-calendar/sync',
    {
      method: 'POST',
      body: JSON.stringify({ calendarUrl }),
    },
  )
}

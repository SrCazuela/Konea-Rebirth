// Contratos y peticiones para materias, pendientes y agenda académica.

import type { AvaCalendarEvent } from './ava-calendar'
import { apiRequest } from './base'

export type AcademicCourse = {
  id: string
  name: string
  normalizedName: string
  code: string | null
  section: string | null
  term: string | null
  source: 'manual' | 'ava' | 'ava_extension'
  active: boolean
  createdAt: string
  updatedAt: string
}

export type AcademicTask = {
  id: string
  courseId: string | null
  title: string
  description: string | null
  dueAt: string | null
  priority: 'low' | 'medium' | 'high'
  status: 'pending' | 'in_progress' | 'completed'
  createdAt: string
  updatedAt: string
}

export type AcademicDashboard = {
  courses: AcademicCourse[]
  archivedCourses: AcademicCourse[]
  tasks: AcademicTask[]
  events: AvaCalendarEvent[]
  sync: { lastSyncedAt: string; lastEventCount: number } | null
}

// Concentramos aquí el prefijo académico para no repetirlo en cada operación.
const academicRequest = <T>(path = '', init?: RequestInit) =>
  apiRequest<T>(`/academic${path}`, init)

// Cargamos materias, pendientes y calendario en la misma fotografía del panel académico.
export function getAcademicDashboard() {
  return academicRequest<AcademicDashboard>()
}

// La materia manual se guarda en la cuenta que identifica la sesión.
export async function createAcademicCourse(input: {
  name: string
  code?: string
  section?: string
  term?: string
}) {
  const result = await academicRequest<{ course: AcademicCourse }>('/courses', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return result.course
}

// Enviamos únicamente los campos editados de la materia seleccionada.
export async function updateAcademicCourse(
  courseId: string,
  input: {
    name?: string
    code?: string
    section?: string
    term?: string
  },
) {
  const result = await academicRequest<{ course: AcademicCourse }>(
    `/courses/${encodeURIComponent(courseId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
  )
  return result.course
}

// Desactivar conserva el historial de la materia y sus tareas anteriores.
export function deactivateAcademicCourse(courseId: string) {
  return academicRequest<void>(`/courses/${encodeURIComponent(courseId)}`, {
    method: 'DELETE',
  })
}

// La fecha y la materia pueden quedar vacías cuando el pendiente no las necesita.
export async function createAcademicTask(input: {
  courseId: string | null
  title: string
  description?: string
  dueAt: string | null
  priority: AcademicTask['priority']
}) {
  const result = await academicRequest<{ task: AcademicTask }>('/tasks', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return result.task
}

// El mismo contrato permite editar el contenido o cambiar el estado del pendiente.
export async function updateAcademicTask(
  taskId: string,
  input: Partial<
    Pick<
      AcademicTask,
      'courseId' | 'title' | 'description' | 'dueAt' | 'priority' | 'status'
    >
  >,
) {
  const result = await academicRequest<{ task: AcademicTask }>(
    `/tasks/${encodeURIComponent(taskId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
  )
  return result.task
}

// La eliminación se dirige a una tarea concreta y vuelve a comprobarse en el servidor.
export function deleteAcademicTask(taskId: string) {
  return academicRequest<void>(`/tasks/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
  })
}

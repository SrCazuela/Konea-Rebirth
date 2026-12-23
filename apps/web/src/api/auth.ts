// La cuenta se obtiene y modifica mediante la sesión que conserva el navegador.

import type {
  ProfileAchievement,
  ProfileEducation,
  ProfileProject,
} from './network'
import { ApiClientError, apiRequest } from './base'
import {
  waitForServerReady,
  type ServerReadinessOptions,
} from './server-readiness'

export type KoneaUser = {
  id: string
  email: string
  username: string
  displayName: string
  role: 'student' | 'professor' | 'moderator' | 'admin'
  status: 'active' | 'suspended' | 'deleted'
  bio: string | null
  institution: string | null
  career: string | null
  avatarUrl: string | null
  coverUrl: string | null
  campus: string | null
  website: string | null
  education: ProfileEducation[]
  projects: ProfileProject[]
  achievements: ProfileAchievement[]
  createdAt: string
}

export { ApiClientError }

// La comprobación de salud no requiere iniciar sesión.
export async function checkApiHealth() {
  await apiRequest('/health')
}

// Restauramos la cuenta desde su cookie; un 401 significa que no hay sesión vigente.
export async function getCurrentUser() {
  try {
    const response = await apiRequest<{ user: KoneaUser }>('/auth/me')
    return response.user
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 401) return null
    throw error
  }
}

export type AuthRequestOptions = ServerReadinessOptions & {
  onReady?: () => void
}

// Esperamos al servidor antes de enviar credenciales, sin repetir el formulario automáticamente.
async function prepareAuthentication(options: AuthRequestOptions) {
  await waitForServerReady(options)
  options.signal?.throwIfAborted()
  options.onReady?.()
}

// El registro se envía una sola vez después de comprobar que la API está disponible.
export async function register(
  input: {
    email: string
    password: string
    username: string
    displayName: string
  },
  options: AuthRequestOptions = {},
) {
  await prepareAuthentication(options)
  const response = await apiRequest<{ user: KoneaUser }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
    signal: options.signal,
  })
  return response.user
}

// El servidor valida las credenciales y entrega la sesión mediante su cookie.
export async function login(
  input: { identifier: string; password: string },
  options: AuthRequestOptions = {},
) {
  await prepareAuthentication(options)
  const response = await apiRequest<{ user: KoneaUser }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
    signal: options.signal,
  })
  return response.user
}

// Primero cerramos la sesión en el servidor; la pantalla se limpia después de esa confirmación.
export async function logout() {
  await apiRequest<void>('/auth/logout', { method: 'POST' })
}

export type AccountUpdate = {
  email: string
  username: string
  displayName: string
  currentPassword: string
}

// Guardamos los datos de la cuenta autenticada, sin aceptar un identificador de usuario externo.
export async function updateAccount(input: AccountUpdate) {
  const response = await apiRequest<{ user: KoneaUser }>('/auth/account', {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
  return response.user
}

// La contraseña actual acompaña al cambio; la confirmación visual no forma parte del contrato HTTP.
export async function changePassword(input: {
  currentPassword: string
  newPassword: string
}) {
  return apiRequest<{ message: string }>('/auth/password', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

// El feed, la edición del perfil y la moderación comparten sus contratos HTTP.

import { type KoneaUser } from './auth'
import { apiRequest as portalRequest } from './base'

export type PostVisibility = 'campus' | 'connections' | 'public'
export type PostContentType = 'announcement' | 'community'
export type ModerationStatus = 'pending' | 'approved' | 'rejected'

export type PostAuthor = {
  id: string
  username: string
  displayName: string
  avatarUrl: string | null
}

export type Post = {
  id: string
  content: string
  imageUrl: string | null
  contentType: PostContentType
  visibility: PostVisibility
  moderationStatus: ModerationStatus
  moderationReason: string | null
  createdAt: string
  updatedAt: string
  author: PostAuthor
  likeCount: number
  commentCount: number
  shareCount: number
  likedByMe: boolean
  canDelete: boolean
}

export type Comment = {
  id: string
  content: string
  parentCommentId: string | null
  createdAt: string
  updatedAt: string
  author: PostAuthor
  canEdit: boolean
  canDelete: boolean
}

export type ProfileUpdate = {
  username: string
  displayName: string
  bio: string | null
  institution: string | null
  career: string | null
  avatarUrl: string | null
  coverUrl: string | null
  campus: string | null
  website: string | null
  education: import('./network').ProfileEducation[]
  projects: import('./network').ProfileProject[]
  achievements: import('./network').ProfileAchievement[]
}

export type ProfileCatalog = {
  institutions: string[]
  campuses: string[]
  careers: string[]
  verifiedAt: string
  sources: { campuses: string; careers: string }
}

// El servidor entrega el feed que la cuenta puede ver.
export async function getPosts() {
  const response = await portalRequest<{ posts: Post[] }>('/posts')
  return response.posts
}

// Abrimos una publicación concreta usando el mismo control de visibilidad del feed.
export async function getPost(postId: string) {
  const response = await portalRequest<{ post: Post }>(
    `/posts/${encodeURIComponent(postId)}`,
  )
  return response.post
}

// La publicación conserva separados su contenido, su categoría y su alcance.
export async function createPost(input: {
  content: string
  contentType: PostContentType
  visibility: PostVisibility
  imageUrl?: string
}) {
  const response = await portalRequest<{ post: Post }>('/posts', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return response.post
}

// Esperamos la eliminación autorizada antes de retirar la publicación de las listas locales.
export async function deletePost(postId: string) {
  await portalRequest<void>(`/posts/${encodeURIComponent(postId)}`, {
    method: 'DELETE',
  })
}

// La respuesta trae el estado y el contador reales del Me gusta.
export async function likePost(postId: string) {
  return portalRequest<{ liked: boolean; likeCount: number }>(
    `/posts/${encodeURIComponent(postId)}/likes`,
    { method: 'POST' },
  )
}

// Retirar un Me gusta utiliza su propia operación y devuelve el contador actualizado.
export async function unlikePost(postId: string) {
  return portalRequest<{ liked: boolean; likeCount: number }>(
    `/posts/${encodeURIComponent(postId)}/likes`,
    { method: 'DELETE' },
  )
}

// Las respuestas conservan su relación con el comentario padre para formar el hilo.
export async function getPostComments(postId: string) {
  const response = await portalRequest<{ comments: Comment[] }>(
    `/posts/${encodeURIComponent(postId)}/comments`,
  )
  return response.comments
}

// La misma ruta admite comentarios nuevos y respuestas mediante el identificador del padre.
export async function createComment(
  postId: string,
  content: string,
  parentCommentId?: string,
) {
  const response = await portalRequest<{ comment: Comment }>(
    `/posts/${encodeURIComponent(postId)}/comments`,
    {
      method: 'POST',
      body: JSON.stringify({ content, parentCommentId }),
    },
  )
  return response.comment
}

// La edición conserva el comentario original y sólo envía su nuevo contenido.
export async function updateComment(
  postId: string,
  commentId: string,
  content: string,
) {
  const response = await portalRequest<{ comment: Comment }>(
    `/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ content }),
    },
  )
  return response.comment
}

// La API resuelve también qué ocurre con las respuestas del comentario eliminado.
export async function deleteComment(postId: string, commentId: string) {
  await portalRequest<void>(
    `/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
    { method: 'DELETE' },
  )
}

// Registramos el uso de compartir y recibimos el contador actualizado.
export async function sharePost(postId: string) {
  return portalRequest<{ shareCount: number }>(
    `/posts/${encodeURIComponent(postId)}/shares`,
    { method: 'POST' },
  )
}

// La actividad del perfil se obtiene desde una ruta sujeta a las reglas de visibilidad.
export async function getLikedPostsByUser(userId: string) {
  const response = await portalRequest<{ posts: Post[] }>(
    `/users/${encodeURIComponent(userId)}/likes`,
  )
  return response.posts
}

// El perfil y el portafolio se guardan juntos para devolver una cuenta coherente.
export async function updateProfile(input: ProfileUpdate) {
  const response = await portalRequest<{ user: KoneaUser }>('/profile', {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
  return response.user
}

// Institución, sede y carrera se eligen a partir del catálogo disponible.
export async function getProfileCatalog() {
  const response = await portalRequest<{ catalog: ProfileCatalog }>(
    '/profile/catalog',
  )
  return response.catalog
}

// Sin filtro concreto, reunimos los estados para construir el panel de moderación.
export async function getModerationPosts(
  status?: ModerationStatus,
): Promise<Post[]> {
  if (!status) {
    const statuses: ModerationStatus[] = ['pending', 'approved', 'rejected']
    return (await Promise.all(statuses.map(getModerationPosts))).flat()
  }
  const response = await portalRequest<{ posts: Post[] }>(
    `/moderation/posts?status=${encodeURIComponent(status)}`,
  )
  return response.posts
}

// La decisión y su motivo se validan en la API con los permisos del moderador.
export async function moderatePost(
  postId: string,
  input: { status: 'approved' | 'rejected'; reason?: string },
) {
  const response = await portalRequest<{ post: Post }>(
    `/moderation/posts/${encodeURIComponent(postId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  )
  return response.post
}

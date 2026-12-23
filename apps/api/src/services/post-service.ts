// Las consultas del feed comparten selección, visibilidad y contadores para devolver
// publicaciones coherentes entre pantallas.

import { and, count, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm'
import { db } from '../db/client.js'
import {
  comments,
  connections,
  postLikes,
  posts,
  profiles,
} from '../db/schema.js'
import type { AuthenticatedUser } from '../middleware/authentication.js'

type RawPost = {
  id: string
  authorId: string
  content: string
  imageUrl: string | null
  contentType: typeof posts.$inferSelect.contentType
  visibility: typeof posts.$inferSelect.visibility
  moderationStatus: typeof posts.$inferSelect.moderationStatus
  moderationReason: string | null
  shareCount: number
  createdAt: Date
  updatedAt: Date
  author: {
    id: string
    username: string
    displayName: string
    avatarUrl: string | null
  }
}

// Usamos la misma selección de publicación y autor en los listados y en el detalle.
const postSelection = {
  id: posts.id,
  authorId: posts.authorId,
  content: posts.content,
  imageUrl: posts.imageUrl,
  contentType: posts.contentType,
  visibility: posts.visibility,
  moderationStatus: posts.moderationStatus,
  moderationReason: posts.moderationReason,
  shareCount: posts.shareCount,
  createdAt: posts.createdAt,
  updatedAt: posts.updatedAt,
  author: {
    id: profiles.userId,
    username: profiles.username,
    displayName: profiles.displayName,
    avatarUrl: profiles.avatarUrl,
  },
}

// La consulta base reúne publicación y autor con los filtros de acceso que le pasan sus
// consumidores.
async function loadPostRows(condition: SQL | undefined, limit = 50) {
  return db
    .select(postSelection)
    .from(posts)
    .innerJoin(profiles, eq(posts.authorId, profiles.userId))
    .where(condition)
    .orderBy(desc(posts.createdAt))
    .limit(limit)
}

// Añadimos reacciones y comentarios al lote para que la interfaz no tenga que pedir cada
// contador por separado.
async function enrichPosts(rows: RawPost[], currentUser: AuthenticatedUser) {
  if (rows.length === 0) return []

  const postIds = rows.map((post) => post.id)
  const [likeCountRows, commentCountRows, currentUserLikes] = await Promise.all(
    [
      db
        .select({ postId: postLikes.postId, total: count() })
        .from(postLikes)
        .where(inArray(postLikes.postId, postIds))
        .groupBy(postLikes.postId),
      db
        .select({ postId: comments.postId, total: count() })
        .from(comments)
        .where(inArray(comments.postId, postIds))
        .groupBy(comments.postId),
      db
        .select({ postId: postLikes.postId })
        .from(postLikes)
        .where(
          and(
            inArray(postLikes.postId, postIds),
            eq(postLikes.userId, currentUser.id),
          ),
        ),
    ],
  )

  const likesByPost = new Map(
    likeCountRows.map((row) => [row.postId, Number(row.total)]),
  )
  const commentsByPost = new Map(
    commentCountRows.map((row) => [row.postId, Number(row.total)]),
  )
  const likedPostIds = new Set(currentUserLikes.map((row) => row.postId))

  return rows.map(({ authorId, ...post }) => ({
    ...post,
    likeCount: likesByPost.get(post.id) ?? 0,
    commentCount: commentsByPost.get(post.id) ?? 0,
    likedByMe: likedPostIds.has(post.id),
    canDelete: authorId === currentUser.id || currentUser.role === 'admin',
  }))
}

// El feed combina los criterios de visibilidad con el cursor y el límite solicitado.
export async function getFeedPosts(currentUser: AuthenticatedUser) {
  const condition =
    currentUser.role === 'moderator' || currentUser.role === 'admin'
      ? or(
          eq(posts.moderationStatus, 'approved'),
          eq(posts.authorId, currentUser.id),
        )
      : postAccessCondition(currentUser)
  const rows = await loadPostRows(condition)
  return enrichPosts(rows, currentUser)
}

// Las publicaciones de un perfil siguen respetando quién está mirando, incluso al filtrar por
// autor.
export async function getPostsByAuthor(
  authorId: string,
  currentUser: AuthenticatedUser,
) {
  const rows = await loadPostRows(
    and(eq(posts.authorId, authorId), postAccessCondition(currentUser)),
  )
  return enrichPosts(rows, currentUser)
}

// Mostramos las publicaciones marcadas por la cuenta solo cuando el visitante puede acceder a
// ellas.
export async function getLikedPostsByUser(
  userId: string,
  currentUser: AuthenticatedUser,
) {
  const likedPostIds = db
    .select({ id: postLikes.postId })
    .from(postLikes)
    .where(eq(postLikes.userId, userId))
  const rows = await loadPostRows(
    and(inArray(posts.id, likedPostIds), postAccessCondition(currentUser)),
  )
  return enrichPosts(rows, currentUser)
}

// La bandeja filtra por estado de revisión usando la misma presentación del resto de
// publicaciones.
export async function getModerationPosts(
  currentUser: AuthenticatedUser,
  status?: typeof posts.$inferSelect.moderationStatus,
) {
  const rows = await loadPostRows(
    status ? eq(posts.moderationStatus, status) : undefined,
    100,
  )
  return enrichPosts(rows, currentUser)
}

// Aplicamos el permiso de lectura antes de devolver una publicación concreta.
export async function getPostForUser(
  postId: string,
  currentUser: AuthenticatedUser,
) {
  const rows = await loadPostRows(
    and(eq(posts.id, postId), postAccessCondition(currentUser)),
    1,
  )
  const [row] = rows

  if (!row) return undefined

  const [post] = await enrichPosts([row], currentUser)
  return post
}

// Centralizamos las condiciones de visibilidad para que listado y detalle no tengan reglas
// distintas.
function postAccessCondition(currentUser: AuthenticatedUser) {
  if (currentUser.role === 'moderator' || currentUser.role === 'admin') {
    return undefined
  }

  return or(
    eq(posts.authorId, currentUser.id),
    and(
      eq(posts.moderationStatus, 'approved'),
      or(
        eq(posts.visibility, 'campus'),
        eq(posts.visibility, 'public'),
        and(
          eq(posts.visibility, 'connections'),
          sql`exists (
            select 1 from ${connections}
            where (${connections.userOneId} = ${currentUser.id} and ${connections.userTwoId} = ${posts.authorId})
               or (${connections.userTwoId} = ${currentUser.id} and ${connections.userOneId} = ${posts.authorId})
          )`,
        ),
      ),
    ),
  )
}

// El contador se obtiene del estado guardado, no de una suma enviada por el navegador.
export async function getLikeCount(postId: string) {
  const [result] = await db
    .select({ total: count() })
    .from(postLikes)
    .where(eq(postLikes.postId, postId))

  return Number(result?.total ?? 0)
}

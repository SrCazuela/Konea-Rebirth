// Los reportes conservan quién informó y qué recurso podía ver; su revisión requiere un rol
// autorizado.

import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { Router } from 'express'
import { z } from 'zod'
import { db } from '../db/client.js'
import {
  chatParticipants,
  chats,
  comments,
  messages,
  posts,
  profiles,
  reports,
  users,
} from '../db/schema.js'
import { ApiError } from '../errors/api-error.js'
import { parseBody } from '../http/validation.js'
import {
  getAuthenticatedUser,
  requireAuthentication,
  requireModerator,
  type AuthenticatedUser,
} from '../middleware/authentication.js'
import { createNotification } from '../services/notification-service.js'
import { getPostForUser } from '../services/post-service.js'

const resourceTypeSchema = z.enum([
  'post',
  'comment',
  'chat',
  'message',
  'user',
])
const reportStatusSchema = z.enum([
  'pending',
  'reviewing',
  'resolved',
  'dismissed',
])
const uuidSchema = z.string().uuid()

// El reporte identifica un tipo de recurso conocido y una explicación con límites de texto.
const createReportSchema = z.strictObject({
  resourceType: resourceTypeSchema,
  resourceId: uuidSchema,
  reason: z.string().trim().min(3).max(160),
  details: z
    .union([z.string().trim().max(1_000), z.null()])
    .transform((value) => value || null)
    .optional(),
})

// La revisión recibe un estado permitido; la asignación se decide en el servidor.
const updateReportSchema = z.strictObject({ status: reportStatusSchema })

type ReportStatus = z.infer<typeof reportStatusSchema>

// Acotamos los cambios de estado del reporte en lugar de aceptar cualquier salto desde el
// cliente.
const validReportTransitions: Record<ReportStatus, readonly ReportStatus[]> = {
  pending: ['reviewing', 'resolved', 'dismissed'],
  reviewing: ['pending', 'resolved', 'dismissed'],
  resolved: ['reviewing'],
  dismissed: ['reviewing'],
}

const reporterProfiles = alias(profiles, 'reporter_profiles')
const assigneeProfiles = alias(profiles, 'report_assignee_profiles')

// La bandeja comparte una selección coherente de reporte, informante y responsable.
const reportSelection = {
  id: reports.id,
  resourceType: reports.resourceType,
  resourceId: reports.resourceId,
  reason: reports.reason,
  details: reports.details,
  status: reports.status,
  createdAt: reports.createdAt,
  updatedAt: reports.updatedAt,
  reporter: {
    id: reports.reporterId,
    username: reporterProfiles.username,
    displayName: reporterProfiles.displayName,
    avatarUrl: reporterProfiles.avatarUrl,
  },
  assignedTo: {
    id: reports.assignedToId,
    username: assigneeProfiles.username,
    displayName: assigneeProfiles.displayName,
    avatarUrl: assigneeProfiles.avatarUrl,
  },
}

// Rechazamos identificadores de reporte mal formados antes de consultar su contenido.
function parseReportId(value: string | undefined) {
  const result = uuidSchema.safeParse(value)

  if (!result.success) {
    throw new ApiError(
      400,
      'INVALID_IDENTIFIER',
      'Se requiere un reporte válido.',
    )
  }

  return result.data
}

// Solo admitimos estados de revisión conocidos al filtrar la bandeja de reportes.
function parseStatusFilter(value: unknown) {
  const result = reportStatusSchema.optional().safeParse(value)

  if (!result.success) {
    throw new ApiError(
      400,
      'INVALID_REPORT_STATUS',
      'El estado del reporte no es válido.',
    )
  }

  return result.data
}

// Enriquecemos la bandeja de revisión con informante y responsable, sin depender de que ambos
// perfiles sigan presentes.
async function loadReports(condition?: SQL) {
  const rows = await db
    .select(reportSelection)
    .from(reports)
    .innerJoin(
      reporterProfiles,
      eq(reports.reporterId, reporterProfiles.userId),
    )
    .leftJoin(
      assigneeProfiles,
      eq(reports.assignedToId, assigneeProfiles.userId),
    )
    .where(condition)
    .orderBy(desc(reports.createdAt))
    .limit(100)

  const resourceIds = {
    post: rows
      .filter((report) => report.resourceType === 'post')
      .map((report) => report.resourceId),
    comment: rows
      .filter((report) => report.resourceType === 'comment')
      .map((report) => report.resourceId),
    chat: rows
      .filter((report) => report.resourceType === 'chat')
      .map((report) => report.resourceId),
    message: rows
      .filter((report) => report.resourceType === 'message')
      .map((report) => report.resourceId),
    user: rows
      .filter((report) => report.resourceType === 'user')
      .map((report) => report.resourceId),
  }

  const [
    postResources,
    commentResources,
    chatResources,
    messageResources,
    userResources,
  ] = await Promise.all([
    resourceIds.post.length
      ? db
          .select({
            id: posts.id,
            content: posts.content,
            imageUrl: posts.imageUrl,
            author: {
              id: profiles.userId,
              username: profiles.username,
              displayName: profiles.displayName,
              avatarUrl: profiles.avatarUrl,
            },
          })
          .from(posts)
          .innerJoin(profiles, eq(posts.authorId, profiles.userId))
          .where(inArray(posts.id, resourceIds.post))
      : Promise.resolve([]),
    resourceIds.comment.length
      ? db
          .select({
            id: comments.id,
            content: comments.content,
            postId: comments.postId,
            author: {
              id: profiles.userId,
              username: profiles.username,
              displayName: profiles.displayName,
              avatarUrl: profiles.avatarUrl,
            },
          })
          .from(comments)
          .innerJoin(profiles, eq(comments.authorId, profiles.userId))
          .where(inArray(comments.id, resourceIds.comment))
      : Promise.resolve([]),
    resourceIds.chat.length
      ? db
          .select({
            id: chats.id,
            name: chats.name,
            type: chats.type,
            avatarUrl: chats.avatarUrl,
          })
          .from(chats)
          .where(inArray(chats.id, resourceIds.chat))
      : Promise.resolve([]),
    resourceIds.message.length
      ? db
          .select({
            id: messages.id,
            chatId: messages.chatId,
            content: messages.content,
            type: messages.type,
            fileUrl: messages.fileUrl,
            fileName: messages.fileName,
            fileSize: messages.fileSize,
            sender: {
              id: profiles.userId,
              username: profiles.username,
              displayName: profiles.displayName,
              avatarUrl: profiles.avatarUrl,
            },
          })
          .from(messages)
          .innerJoin(profiles, eq(messages.senderId, profiles.userId))
          .where(inArray(messages.id, resourceIds.message))
      : Promise.resolve([]),
    resourceIds.user.length
      ? db
          .select({
            id: profiles.userId,
            username: profiles.username,
            displayName: profiles.displayName,
            avatarUrl: profiles.avatarUrl,
          })
          .from(profiles)
          .where(inArray(profiles.userId, resourceIds.user))
      : Promise.resolve([]),
  ])

  const resources = new Map<string, object>()
  for (const resource of postResources)
    resources.set(`post:${resource.id}`, resource)
  for (const resource of commentResources)
    resources.set(`comment:${resource.id}`, resource)
  for (const resource of chatResources)
    resources.set(`chat:${resource.id}`, resource)
  for (const resource of messageResources)
    resources.set(`message:${resource.id}`, resource)
  for (const resource of userResources)
    resources.set(`user:${resource.id}`, resource)

  return rows.map((report) => ({
    ...report,
    assignedTo: report.assignedTo.id ? report.assignedTo : null,
    resource:
      resources.get(`${report.resourceType}:${report.resourceId}`) ?? null,
  }))
}

// Antes de admitir el reporte comprobamos que esta persona pueda ver el recurso al que se
// refiere.
async function resourceIsVisible(
  resourceType: z.infer<typeof resourceTypeSchema>,
  resourceId: string,
  currentUser: AuthenticatedUser,
) {
  switch (resourceType) {
    case 'post': {
      const post = await getPostForUser(resourceId, currentUser)
      if (post?.author.id === currentUser.id) {
        throw new ApiError(
          400,
          'CANNOT_REPORT_OWN_CONTENT',
          'No puedes reportar tu propio contenido.',
        )
      }
      return Boolean(post)
    }

    case 'comment': {
      const [comment] = await db
        .select({ authorId: comments.authorId, postId: comments.postId })
        .from(comments)
        .where(eq(comments.id, resourceId))
        .limit(1)
      if (comment?.authorId === currentUser.id) {
        throw new ApiError(
          400,
          'CANNOT_REPORT_OWN_CONTENT',
          'No puedes reportar tu propio contenido.',
        )
      }
      return Boolean(
        comment && (await getPostForUser(comment.postId, currentUser)),
      )
    }

    case 'chat': {
      const [participant] = await db
        .select({ chatId: chatParticipants.chatId })
        .from(chatParticipants)
        .where(
          and(
            eq(chatParticipants.chatId, resourceId),
            eq(chatParticipants.userId, currentUser.id),
            isNull(chatParticipants.archivedAt),
          ),
        )
        .limit(1)
      return Boolean(participant)
    }

    case 'message': {
      const [message] = await db
        .select({ id: messages.id, senderId: messages.senderId })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .innerJoin(
          chatParticipants,
          eq(messages.chatId, chatParticipants.chatId),
        )
        .where(
          and(
            eq(messages.id, resourceId),
            eq(chatParticipants.userId, currentUser.id),
            isNull(chatParticipants.archivedAt),
            or(
              eq(chats.type, 'direct'),
              eq(chatParticipants.role, 'owner'),
              gte(messages.createdAt, chatParticipants.joinedAt),
            ),
          ),
        )
        .limit(1)
      if (message?.senderId === currentUser.id) {
        throw new ApiError(
          400,
          'CANNOT_REPORT_OWN_CONTENT',
          'No puedes reportar tu propio contenido.',
        )
      }
      return Boolean(message)
    }

    case 'user': {
      if (resourceId === currentUser.id) {
        throw new ApiError(
          400,
          'CANNOT_REPORT_SELF',
          'No puedes reportar tu propia cuenta.',
        )
      }

      const [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, resourceId), eq(users.status, 'active')))
        .limit(1)
      return Boolean(user)
    }
  }
}

export const reportsRouter = Router()

reportsRouter.use(requireAuthentication)

// Un reporte debe referirse a un recurso visible y queda asociado a quien lo envía.
reportsRouter.post('/', async (request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const input = parseBody(createReportSchema, request.body)

  if (
    !(await resourceIsVisible(
      input.resourceType,
      input.resourceId,
      currentUser,
    ))
  ) {
    throw new ApiError(
      404,
      'REPORT_RESOURCE_NOT_FOUND',
      'El recurso que intentas reportar no existe o no está disponible.',
    )
  }

  const created = await db.transaction(async (transaction) => {
    // El bloqueo por informante y recurso evita crear dos reportes abiertos iguales
    // cuando llegan peticiones simultáneas.
    const reportKey = `${currentUser.id}:${input.resourceType}:${input.resourceId}`
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtext(${reportKey}))`,
    )
    const [existing] = await transaction
      .select({ id: reports.id })
      .from(reports)
      .where(
        and(
          eq(reports.reporterId, currentUser.id),
          eq(reports.resourceType, input.resourceType),
          eq(reports.resourceId, input.resourceId),
          inArray(reports.status, ['pending', 'reviewing']),
        ),
      )
      .limit(1)

    if (existing) {
      throw new ApiError(
        409,
        'REPORT_ALREADY_OPEN',
        'Ya tienes un reporte abierto para este recurso.',
      )
    }

    const [inserted] = await transaction
      .insert(reports)
      .values({
        reporterId: currentUser.id,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        reason: input.reason,
        details: input.details,
      })
      .returning({ id: reports.id })
    if (!inserted) throw new Error('Database did not return the created report')
    return inserted
  })

  const [report] = await loadReports(eq(reports.id, created.id))
  response.status(201).json({ report })
})

reportsRouter.use(requireModerator)

// La bandeja de revisión filtra estados y requiere un rol con permiso para consultarla.
reportsRouter.get('/', async (request, response) => {
  const status = parseStatusFilter(request.query.status)
  response.json({
    reports: await loadReports(status ? eq(reports.status, status) : undefined),
  })
})

// El estado sigue las transiciones admitidas y la asignación identifica a quien lo revisa.
reportsRouter.patch('/:reportId', async (request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const reportId = parseReportId(request.params.reportId)
  const input = parseBody(updateReportSchema, request.body)
  const result = await db.transaction(async (transaction) => {
    // El bloqueo permite revisar el estado actual antes de confirmar el cambio del reporte.
    await transaction.execute(
      sql`select 1 from ${reports} where ${reports.id} = ${reportId} for update`,
    )
    const [currentReport] = await transaction
      .select({
        id: reports.id,
        reporterId: reports.reporterId,
        status: reports.status,
      })
      .from(reports)
      .where(eq(reports.id, reportId))
      .limit(1)
    if (!currentReport) {
      throw new ApiError(404, 'REPORT_NOT_FOUND', 'El reporte no existe.')
    }
    if (currentReport.status === input.status) {
      return { report: currentReport, changed: false }
    }
    if (!validReportTransitions[currentReport.status].includes(input.status)) {
      throw new ApiError(
        409,
        'REPORT_INVALID_TRANSITION',
        `No se puede cambiar un reporte ${currentReport.status} a ${input.status}.`,
      )
    }

    const [updated] = await transaction
      .update(reports)
      .set({
        status: input.status,
        assignedToId: input.status === 'pending' ? null : currentUser.id,
        updatedAt: new Date(),
      })
      .where(eq(reports.id, reportId))
      .returning({
        id: reports.id,
        reporterId: reports.reporterId,
        status: reports.status,
      })
    if (!updated) throw new Error('Database did not return the updated report')
    return { report: updated, changed: true }
  })

  if (result.changed) {
    await createNotification({
      userId: result.report.reporterId,
      actorId: currentUser.id,
      type: 'moderation',
      title: 'Reporte actualizado',
      body: `Tu reporte ahora está ${input.status}.`,
      href: `report:${result.report.id}`,
      resourceId: result.report.id,
    })
  }

  const [report] = await loadReports(eq(reports.id, result.report.id))
  response.json({ report })
})

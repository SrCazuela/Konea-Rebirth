// KUCO prepara respuestas y borradores. Crear una tarea o enviar una solicitud exige una
// confirmación válida del usuario.

import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm'
import { Router, type Request } from 'express'
import { ipKeyGenerator, rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { env } from '../config/env.js'
import { db, isUniqueViolation } from '../db/client.js'
import {
  assistantMessages,
  academicCalendarEvents,
  academicCourses,
  academicTasks,
  chatParticipants,
  kucoDrafts,
  profiles,
  supportRequestEvents,
  supportRequests,
  tasks,
  users,
} from '../db/schema.js'
import type { AssistantMessageAction, KucoTaskDraft } from '../db/schema.js'
import { cleanCourseName, normalizeCourseName } from '../domain/academic.js'
import { ApiError } from '../errors/api-error.js'
import { parseBody, parseId } from '../http/validation.js'
import {
  getAuthenticatedUser,
  requireAuthentication,
  requireModerator,
} from '../middleware/authentication.js'
import { buildKucoAiReply } from '../services/kuco-ai-service.js'
import { calendarDateFloorInTimeZone } from '../services/ics-calendar-service.js'
import { createNotification } from '../services/notification-service.js'
import { normalizeText } from '../utils/text.js'

const requestCategories = [
  'section_change',
  'missing_course',
  'enrollment',
  'schedule_conflict',
  'harassment',
  'technical',
  'financial',
  'wellbeing',
  'other',
] as const
const requestUrgencies = ['low', 'medium', 'high'] as const
const requestStatuses = [
  'pending',
  'reviewing',
  'resolved',
  'rejected',
] as const

const MAX_CONCURRENT_KUCO_REQUESTS = 4
let activeKucoRequests = 0
const usersWithActiveKucoRequest = new Set<string>()

// Tomamos el usuario autenticado como clave del límite, evitando compartir su cupo con otras
// cuentas de la misma IP.
function authenticatedUserKey(request: Request) {
  const userId: unknown = request.res?.locals.currentUser?.id
  return typeof userId === 'string'
    ? `user:${userId}`
    : `ip:${ipKeyGenerator(request.ip ?? 'unknown')}`
}

// Acotamos la frecuencia de esta operación para no dejarla abierta a una ráfaga de peticiones.
const kucoIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1_000,
  limit: 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: {
      code: 'TOO_MANY_KUCO_REQUESTS',
      message: 'Hay demasiadas consultas a KUCO. Intenta nuevamente mas tarde.',
    },
  },
})

// El cupo se calcula por cuenta autenticada para limitar esta operación sin mezclar usuarios de
// la misma conexión.
const kucoUserLimiter = rateLimit({
  windowMs: 15 * 60 * 1_000,
  limit: 30,
  keyGenerator: authenticatedUserKey,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: {
      code: 'TOO_MANY_KUCO_REQUESTS',
      message: 'Alcanzaste el limite temporal de consultas a KUCO.',
    },
  },
})

// Reservamos el turno de generación para acotar la concurrencia global y evitar dos respuestas
// simultáneas para la misma cuenta.
function acquireKucoRequest(userId: string) {
  if (
    usersWithActiveKucoRequest.has(userId) ||
    activeKucoRequests >= MAX_CONCURRENT_KUCO_REQUESTS
  ) {
    throw new ApiError(
      429,
      'KUCO_BUSY',
      'KUCO esta procesando otras consultas. Intenta nuevamente en un momento.',
    )
  }

  usersWithActiveKucoRequest.add(userId)
  activeKucoRequests += 1
  let released = false

  return () => {
    if (released) return
    released = true
    usersWithActiveKucoRequest.delete(userId)
    activeKucoRequests = Math.max(0, activeKucoRequests - 1)
  }
}

// El texto del usuario entra acotado; una conversación no puede enviar una acción arbitraria
// para ejecutarla.
const sendMessageSchema = z
  .union([
    z.strictObject({ content: z.string().trim().min(1).max(2_000) }),
    z.strictObject({ message: z.string().trim().min(1).max(2_000) }),
  ])
  .transform((input) => ('content' in input ? input.content : input.message))

// La confirmación de una solicitud valida el borrador y los datos que la persona revisó en el
// formulario.
const createSupportRequestSchema = z.strictObject({
  sourceMessageId: z.string().uuid(),
  category: z.enum(requestCategories),
  subject: z.string().trim().min(3).max(160),
  description: z.string().trim().min(10).max(2_000),
  desiredOutcome: z.string().trim().max(1_000),
  urgency: z.enum(requestUrgencies),
})
// Crear el pendiente exige una referencia al borrador y campos editables válidos.
const createAcademicTaskSchema = z
  .strictObject({
    draftId: z.string().uuid().optional(),
    sourceMessageId: z.string().uuid().optional(),
    title: z.string().trim().min(2).max(160),
    description: z
      .string()
      .trim()
      .max(1_000)
      .nullable()
      .optional()
      .transform((value) => value || null),
    courseName: z
      .string()
      .trim()
      .min(2)
      .max(300)
      .nullable()
      .optional()
      .transform((value) => value || null),
    dueAt: z.string().datetime({ offset: true }).nullable().optional(),
    priority: z.enum(['low', 'medium', 'high']).default('medium'),
  })
  .refine((input) => input.draftId || input.sourceMessageId, {
    message: 'Se requiere un borrador de KUCO.',
    path: ['draftId'],
  })
// La respuesta administrativa permite únicamente los cambios de seguimiento definidos para una
// solicitud.
const updateSupportRequestSchema = z
  .strictObject({
    status: z.enum(requestStatuses).optional(),
    note: z.string().trim().min(3).max(1_000).optional(),
  })
  .refine((input) => input.status !== undefined || input.note !== undefined, {
    message: 'Debes indicar un estado o una respuesta.',
  })

type SupportRequestStatus = (typeof requestStatuses)[number]

// Las solicitudes siguen transiciones conocidas para conservar sentido en su historial.
const validSupportRequestTransitions: Record<
  SupportRequestStatus,
  readonly SupportRequestStatus[]
> = {
  pending: ['reviewing', 'resolved', 'rejected'],
  reviewing: ['pending', 'resolved', 'rejected'],
  resolved: ['reviewing'],
  rejected: ['reviewing'],
}

// El aviso usa un resumen acotado en lugar de copiar toda la descripción de una solicitud.
function safeNotificationSummary(note: string) {
  const normalized = note.replaceAll(/\s+/g, ' ').trim()
  const characters = Array.from(normalized)
  return characters.length <= 140
    ? normalized
    : `${characters.slice(0, 137).join('')}...`
}

// Adjuntamos el historial de cambios a cada solicitud manteniendo su orden de seguimiento.
async function addSupportRequestTimelines<T extends { id: string }>(
  requests: T[],
) {
  if (requests.length === 0)
    return requests.map((supportRequest) => ({
      ...supportRequest,
      timeline: [],
    }))

  const timelineRows = await db
    .select({
      id: supportRequestEvents.id,
      requestId: supportRequestEvents.requestId,
      actorId: supportRequestEvents.actorId,
      type: supportRequestEvents.type,
      fromStatus: supportRequestEvents.fromStatus,
      toStatus: supportRequestEvents.toStatus,
      note: supportRequestEvents.note,
      createdAt: supportRequestEvents.createdAt,
      actorUsername: profiles.username,
      actorDisplayName: profiles.displayName,
      actorAvatarUrl: profiles.avatarUrl,
      actorRole: users.role,
    })
    .from(supportRequestEvents)
    .leftJoin(users, eq(users.id, supportRequestEvents.actorId))
    .leftJoin(profiles, eq(profiles.userId, supportRequestEvents.actorId))
    .where(
      inArray(
        supportRequestEvents.requestId,
        requests.map((item) => item.id),
      ),
    )
    .orderBy(asc(supportRequestEvents.createdAt), asc(supportRequestEvents.id))

  const timelines = new Map<string, Array<(typeof timelineRows)[number]>>()
  for (const event of timelineRows) {
    const timeline = timelines.get(event.requestId) ?? []
    timeline.push(event)
    timelines.set(event.requestId, timeline)
  }

  return requests.map((supportRequest) => ({
    ...supportRequest,
    timeline: (timelines.get(supportRequest.id) ?? []).map((event) => ({
      id: event.id,
      type: event.type,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      note: event.note,
      createdAt: event.createdAt,
      actor:
        event.actorId &&
        event.actorUsername &&
        event.actorDisplayName &&
        event.actorRole
          ? {
              id: event.actorId,
              username: event.actorUsername,
              displayName: event.actorDisplayName,
              avatarUrl: event.actorAvatarUrl,
              role: event.actorRole,
            }
          : null,
    })),
  }))
}

type PendingTask = Awaited<ReturnType<typeof loadPendingTasks>>[number]

// Reducimos una tarea a los datos que KUCO necesita mencionar sin volcar el registro completo.
function taskLine(task: PendingTask, index: number) {
  const priority = { high: 'alta', low: 'baja', medium: 'media' }[task.priority]
  const dueDate = task.dueDate
    ? ` · vence ${new Intl.DateTimeFormat('es-CL', {
        dateStyle: 'short',
        ...(task.dueDate.includes('T') ? { timeStyle: 'short' as const } : {}),
        ...(!task.dueDate.includes('T') ? { timeZone: 'UTC' } : {}),
      }).format(new Date(task.dueDate))}`
    : ''
  const source =
    task.source === 'ava'
      ? ' · AVA'
      : task.source === 'academic'
        ? ' · agenda personal'
        : ''
  return `${index + 1}. ${task.title}${source} · prioridad ${priority}${dueDate}`
}

// Preparamos una lista breve de pendientes para que la respuesta siga siendo legible.
function taskSummary(pendingTasks: PendingTask[]) {
  if (pendingTasks.length === 0)
    return 'No tienes tareas pendientes asignadas en Konea.'
  const visibleTasks = pendingTasks.slice(0, 5)
  const remaining = pendingTasks.length - visibleTasks.length
  return [
    `Tienes ${pendingTasks.length} ${pendingTasks.length === 1 ? 'tarea pendiente' : 'tareas pendientes'}:`,
    ...visibleTasks.map(taskLine),
    ...(remaining > 0 ? [`Y ${remaining} más.`] : []),
  ].join('\n')
}

// Las respuestas básicas de organización pueden resolverse con los pendientes disponibles sin
// llamar a un modelo.
function createLocalReply(
  prompt: string,
  pendingTasks: PendingTask[],
  displayName: string,
) {
  const normalized = normalizeText(prompt)
  const summary = taskSummary(pendingTasks)
  const asksForTasks =
    /\b(que|cuales|cuantas|mostrar|muestra|ver|revisar|dime|listar|lista)\b.*\b(tareas|pendientes|entregas|vencimientos)\b/.test(
      normalized,
    ) ||
    /\b(mis|las)\s+(tareas|entregas|pendientes)(?:\s+pendientes)?\b/.test(
      normalized,
    ) ||
    /\b(tengo|hay)\s+(?:alguna?s?\s+)?(tareas?|entregas?|pendientes)\b/.test(
      normalized,
    )
  const asksForPlan =
    /\b(organiza|organizar|plan|prioriza|priorizar|que hago|por donde empiezo)\b/.test(
      normalized,
    )
  const asksForAcademicHelp =
    /\b(ayuda|ayudas|ayudame|ayudar|ayudarme|explica|explicame|entender|estudiar|como hago)\b.*\b(tarea|guia|informe|proyecto|evaluacion|trabajo|actividad)\b/.test(
      normalized,
    ) ||
    /\b(tarea|guia|informe|proyecto|evaluacion|trabajo|actividad)\b.*\b(ayuda|ayudas|ayudame|ayudar|ayudarme|explica|explicame|entender|estudiar|como hago)\b/.test(
      normalized,
    )
  const greets =
    /^(hola|buenas|buenos dias|buenas tardes|buenas noches)\b/.test(normalized)

  if (asksForPlan && pendingTasks.length > 0) {
    const firstTask = pendingTasks[0]!
    return [
      `Te propongo este plan, ${displayName}:`,
      `1. Empieza por “${firstTask.title}”${firstTask.dueDate ? `, que vence ${firstTask.dueDate}` : ''}.`,
      '2. Divide el trabajo en un bloque breve de preparación y otro de ejecución.',
      '3. Al terminar, actualiza su estado en Konea antes de pasar a la siguiente.',
      '',
      summary,
    ].join('\n')
  }
  if (asksForPlan)
    return 'Todavía no tienes tareas registradas. Si quieres, dime qué debes hacer, para qué asignatura y cuándo vence; te ayudaré a crear y organizar el pendiente.'
  if (asksForTasks) return summary
  if (asksForAcademicHelp)
    return 'Claro. Puedo ayudarte a entender los contenidos y dividir la tarea en pasos, sin hacer una entrega completa por ti. Dime la asignatura, en qué consiste y cuándo vence.'
  if (greets)
    return `¡Hola, ${displayName}! Soy KUCO. Puedo ayudarte a organizar tus tareas, estudiar contenidos o preparar una solicitud institucional.`
  return [
    'Puedo ayudarte a organizar tus tareas, estudiar contenidos y preparar solicitudes para el equipo institucional.',
    'Cuéntame qué necesitas y, si corresponde, prepararé un formulario editable.',
  ].join('\n')
}

// Buscamos los pendientes de esta persona que pueden aportar contexto a la conversación.
async function loadPendingTasks(userId: string) {
  const now = new Date()
  const currentAllDayDate = calendarDateFloorInTimeZone(now)
  const [assignedTasks, avaEvents, personalTasks] = await Promise.all([
    db
      .select({
        id: tasks.id,
        title: tasks.title,
        description: tasks.description,
        dueDate: tasks.dueDate,
        priority: tasks.priority,
        status: tasks.status,
      })
      .from(tasks)
      .innerJoin(
        chatParticipants,
        and(
          eq(chatParticipants.chatId, tasks.chatId),
          eq(chatParticipants.userId, userId),
          isNull(chatParticipants.archivedAt),
        ),
      )
      .where(and(eq(tasks.assignedToId, userId), ne(tasks.status, 'completed')))
      .orderBy(sql`${tasks.dueDate} asc nulls last`, desc(tasks.createdAt)),
    db
      .select({
        id: academicCalendarEvents.id,
        title: academicCalendarEvents.title,
        description: academicCalendarEvents.description,
        startsAt: academicCalendarEvents.startsAt,
        allDay: academicCalendarEvents.allDay,
      })
      .from(academicCalendarEvents)
      .where(
        and(
          eq(academicCalendarEvents.userId, userId),
          eq(academicCalendarEvents.active, true),
          or(
            and(
              eq(academicCalendarEvents.allDay, false),
              or(
                gte(academicCalendarEvents.startsAt, now),
                gte(academicCalendarEvents.endsAt, now),
              ),
            ),
            and(
              eq(academicCalendarEvents.allDay, true),
              or(
                gte(academicCalendarEvents.startsAt, currentAllDayDate),
                gt(academicCalendarEvents.endsAt, currentAllDayDate),
              ),
            ),
          ),
        ),
      )
      .orderBy(asc(academicCalendarEvents.startsAt))
      .limit(50),
    db
      .select({
        id: academicTasks.id,
        title: academicTasks.title,
        description: academicTasks.description,
        dueAt: academicTasks.dueAt,
        priority: academicTasks.priority,
        status: academicTasks.status,
      })
      .from(academicTasks)
      .where(
        and(
          eq(academicTasks.userId, userId),
          ne(academicTasks.status, 'completed'),
        ),
      )
      .orderBy(asc(academicTasks.dueAt))
      .limit(100),
  ])

  return [
    ...assignedTasks.map((task) => ({ ...task, source: 'konea' as const })),
    ...avaEvents.map((event) => ({
      id: event.id,
      title: event.title,
      description: event.description,
      dueDate: event.allDay
        ? event.startsAt.toISOString().slice(0, 10)
        : event.startsAt.toISOString(),
      priority: 'medium' as const,
      status: 'pending' as const,
      source: 'ava' as const,
    })),
    ...personalTasks.map((task) => ({
      id: task.id,
      title: task.title,
      description: task.description,
      dueDate: task.dueAt?.toISOString() ?? null,
      priority: task.priority,
      status: task.status,
      source: 'academic' as const,
    })),
  ].sort((first, second) =>
    (first.dueDate ?? '9999').localeCompare(second.dueDate ?? '9999'),
  )
}

// Limitamos el historial que entra al contexto y separamos el flujo vigente de una gestión
// anterior.
async function loadRecentConversation(userId: string) {
  const messages = await db
    .select({
      role: assistantMessages.role,
      content: assistantMessages.content,
      action: assistantMessages.action,
    })
    .from(assistantMessages)
    .where(eq(assistantMessages.userId, userId))
    .orderBy(desc(assistantMessages.createdAt))
    .limit(30)
  const chronological = messages.reverse()
  const lastCompletedWorkflowIndex = chronological.findLastIndex(
    (message) => message.action !== null,
  )

  // Un borrador ya ofrecido marca el cierre del contexto anterior. Así una
  // solicitud sensible nueva no hereda datos de otra gestión o tarea.
  return chronological
    .slice(lastCompletedWorkflowIndex + 1)
    .slice(-12)
    .map(({ role, content }) => ({ role, content }))
}

// Recuperamos el borrador de tarea vigente de esta cuenta para continuar su revisión.
async function loadActiveTaskDraft(userId: string) {
  const [draft] = await db
    .select({
      id: kucoDrafts.id,
      status: kucoDrafts.status,
      payload: kucoDrafts.payload,
      expiresAt: kucoDrafts.expiresAt,
    })
    .from(kucoDrafts)
    .where(
      and(
        eq(kucoDrafts.userId, userId),
        eq(kucoDrafts.kind, 'task'),
        inArray(kucoDrafts.status, [
          'collecting_information',
          'ready_for_review',
        ]),
        gt(kucoDrafts.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(kucoDrafts.updatedAt))
    .limit(1)

  if (!draft) return null
  return {
    id: draft.id,
    status: draft.status as 'collecting_information' | 'ready_for_review',
    draft: draft.payload as KucoTaskDraft,
    expiresAt: draft.expiresAt.toISOString(),
  }
}

// El historial se devuelve con las acciones y solicitudes que siguen correspondiendo al
// usuario.
async function loadMessages(userId: string) {
  const recentMessages = await db
    .select({
      id: assistantMessages.id,
      role: assistantMessages.role,
      content: assistantMessages.content,
      action: assistantMessages.action,
      createdAt: assistantMessages.createdAt,
    })
    .from(assistantMessages)
    .where(eq(assistantMessages.userId, userId))
    .orderBy(desc(assistantMessages.createdAt))
    .limit(100)

  const chronologicalMessages = recentMessages.reverse()
  const messageIds = chronologicalMessages.map((message) => message.id)
  const linkedRequests =
    messageIds.length === 0
      ? []
      : await db
          .select({
            id: supportRequests.id,
            sourceMessageId: supportRequests.sourceMessageId,
            status: supportRequests.status,
          })
          .from(supportRequests)
          .where(inArray(supportRequests.sourceMessageId, messageIds))
  const requestsByMessage = new Map(
    linkedRequests.map((supportRequest) => [
      supportRequest.sourceMessageId,
      { id: supportRequest.id, status: supportRequest.status },
    ]),
  )
  return chronologicalMessages.map((message) => ({
    ...message,
    request: requestsByMessage.get(message.id) ?? null,
  }))
}

export const kucoRouter = Router()
kucoRouter.use(requireAuthentication)

// El historial y el estado de las gestiones se cargan únicamente para la cuenta autenticada.
kucoRouter.get('/messages', async (_request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const [messages, pendingTasks] = await Promise.all([
    loadMessages(currentUser.id),
    loadPendingTasks(currentUser.id),
  ])
  response.json({
    messages,
    openTaskCount: pendingTasks.length,
    aiProvider: env.KUCO_AI_PROVIDER,
  })
})

// Acotamos la generación y guardamos mensaje, respuesta y borrador antes de ofrecer acciones al
// usuario.
kucoRouter.post(
  '/messages',
  kucoIpLimiter,
  kucoUserLimiter,
  async (request, response) => {
    const currentUser = getAuthenticatedUser(response)
    const content = parseBody(sendMessageSchema, request.body)
    const releaseKucoRequest = acquireKucoRequest(currentUser.id)

    try {
      const [pendingTasks, conversation, activeTaskDraft] = await Promise.all([
        loadPendingTasks(currentUser.id),
        loadRecentConversation(currentUser.id),
        loadActiveTaskDraft(currentUser.id),
      ])
      const aiReply = await buildKucoAiReply({
        prompt: content,
        localReply: createLocalReply(
          content,
          pendingTasks,
          currentUser.displayName,
        ),
        conversation,
        pendingTasks,
        activeTaskDraft,
      })
      const askedAt = new Date()
      const answeredAt = new Date(askedAt.getTime() + 1)

      const result = await db.transaction(async (transaction) => {
        // Guardamos la conversación y el borrador antes de ofrecer su botón. Aquí todavía no se
        // confirma una tarea ni se envía una solicitud.
        const [userMessage] = await transaction
          .insert(assistantMessages)
          .values({
            userId: currentUser.id,
            role: 'user',
            content,
            createdAt: askedAt,
          })
          .returning({
            id: assistantMessages.id,
            role: assistantMessages.role,
            content: assistantMessages.content,
            action: assistantMessages.action,
            createdAt: assistantMessages.createdAt,
          })
        const [insertedAssistantMessage] = await transaction
          .insert(assistantMessages)
          .values({
            userId: currentUser.id,
            role: 'assistant',
            content: aiReply.reply,
            action: aiReply.action,
            createdAt: answeredAt,
          })
          .returning({
            id: assistantMessages.id,
            role: assistantMessages.role,
            content: assistantMessages.content,
            action: assistantMessages.action,
            createdAt: assistantMessages.createdAt,
          })
        if (!userMessage || !insertedAssistantMessage)
          throw new Error('Database did not return the KUCO messages')

        let assistantMessage = insertedAssistantMessage
        // La sugerencia necesita un borrador persistido al que pueda apuntar el formulario;
        // todavía no es una tarea creada.
        if (aiReply.action?.type === 'create_task') {
          const shouldUpdateActiveDraft =
            activeTaskDraft !== null &&
            aiReply.action.draftId === activeTaskDraft.id
          let draftId: string

          // Solo al actualizar un borrador vigente tomamos su bloqueo y comprobamos que no haya
          // cambiado mientras respondía el modelo.
          if (shouldUpdateActiveDraft) {
            await transaction.execute(
              sql`select pg_advisory_xact_lock(hashtext(${activeTaskDraft.id}))`,
            )
            const [updatedDraft] = await transaction
              .update(kucoDrafts)
              .set({
                status: 'ready_for_review',
                payload: aiReply.action.draft,
                sourceMessageId: insertedAssistantMessage.id,
                expiresAt: sql`now() + interval '30 days'`,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(kucoDrafts.id, activeTaskDraft.id),
                  eq(kucoDrafts.userId, currentUser.id),
                  eq(kucoDrafts.kind, 'task'),
                  inArray(kucoDrafts.status, [
                    'collecting_information',
                    'ready_for_review',
                  ]),
                  gt(kucoDrafts.expiresAt, new Date()),
                ),
              )
              .returning({ id: kucoDrafts.id })
            if (!updatedDraft) {
              throw new ApiError(
                409,
                'KUCO_TASK_DRAFT_CHANGED',
                'El borrador cambió o expiró mientras KUCO respondía. Inténtalo nuevamente.',
              )
            }
            draftId = updatedDraft.id
          } else {
            const [createdDraft] = await transaction
              .insert(kucoDrafts)
              .values({
                userId: currentUser.id,
                kind: 'task',
                status: 'ready_for_review',
                payload: aiReply.action.draft,
                sourceMessageId: insertedAssistantMessage.id,
              })
              .returning({ id: kucoDrafts.id })
            if (!createdDraft)
              throw new Error('Database did not return the KUCO task draft')
            draftId = createdDraft.id
          }

          // El botón usa la identidad del borrador que acabamos de guardar, no una promesa
          // escrita por el modelo.
          const persistedAction: AssistantMessageAction = {
            ...aiReply.action,
            draftId,
            draftStatus: 'ready_for_review',
            task: null,
          }
          const [updatedAssistantMessage] = await transaction
            .update(assistantMessages)
            .set({ action: persistedAction })
            .where(eq(assistantMessages.id, insertedAssistantMessage.id))
            .returning({
              id: assistantMessages.id,
              role: assistantMessages.role,
              content: assistantMessages.content,
              action: assistantMessages.action,
              createdAt: assistantMessages.createdAt,
            })
          if (!updatedAssistantMessage)
            throw new Error('Database did not return the updated KUCO message')
          assistantMessage = updatedAssistantMessage
        }

        return {
          userMessage: { ...userMessage, request: null },
          assistantMessage: { ...assistantMessage, request: null },
        }
      })

      response.status(201).json({
        ...result,
        openTaskCount: pendingTasks.length,
        aiProvider: aiReply.provider,
      })
    } finally {
      releaseKucoRequest()
    }
  },
)

// Borrar el historial no equivale a confirmar o enviar un borrador pendiente.
kucoRouter.delete('/messages', async (_request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const deleted = await db
    .delete(assistantMessages)
    .where(eq(assistantMessages.userId, currentUser.id))
    .returning({ id: assistantMessages.id })
  response.json({ deletedCount: deleted.length })
})

// La revisión muestra borradores propios y vigentes, no los de otras conversaciones.
kucoRouter.get('/drafts', async (_request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const drafts = await db
    .select({
      id: kucoDrafts.id,
      kind: kucoDrafts.kind,
      status: kucoDrafts.status,
      payload: kucoDrafts.payload,
      sourceMessageId: kucoDrafts.sourceMessageId,
      completedResourceId: kucoDrafts.completedResourceId,
      expiresAt: kucoDrafts.expiresAt,
      createdAt: kucoDrafts.createdAt,
      updatedAt: kucoDrafts.updatedAt,
    })
    .from(kucoDrafts)
    .where(
      and(
        eq(kucoDrafts.userId, currentUser.id),
        inArray(kucoDrafts.status, [
          'collecting_information',
          'ready_for_review',
        ]),
        gt(kucoDrafts.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(kucoDrafts.updatedAt))
  response.json({ drafts })
})

// Solo el dueño puede descartar el borrador indicado.
kucoRouter.delete('/drafts/:draftId', async (request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const draftId = parseId(
    request.params.draftId,
    'El borrador de KUCO no es valido.',
  )

  const result = await db.transaction(async (transaction) => {
    // Coordinamos el descarte con la acción asociada al mensaje para que el historial no siga
    // ofreciendo un borrador retirado.
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtext(${draftId}))`,
    )
    const [draft] = await transaction
      .select()
      .from(kucoDrafts)
      .where(
        and(eq(kucoDrafts.id, draftId), eq(kucoDrafts.userId, currentUser.id)),
      )
      .limit(1)
    if (!draft) {
      throw new ApiError(
        404,
        'KUCO_DRAFT_NOT_FOUND',
        'El borrador de KUCO no existe.',
      )
    }
    if (draft.status === 'confirmed') {
      throw new ApiError(
        409,
        'KUCO_DRAFT_ALREADY_CONFIRMED',
        'Este borrador ya fue confirmado.',
      )
    }

    const cancelledDraft =
      draft.status === 'cancelled'
        ? draft
        : (
            await transaction
              .update(kucoDrafts)
              .set({ status: 'cancelled', updatedAt: new Date() })
              .where(
                and(
                  eq(kucoDrafts.id, draft.id),
                  eq(kucoDrafts.userId, currentUser.id),
                ),
              )
              .returning()
          )[0]
    if (!cancelledDraft)
      throw new Error('Database did not return the cancelled KUCO draft')

    if (draft.sourceMessageId) {
      const [sourceMessage] = await transaction
        .select({ action: assistantMessages.action })
        .from(assistantMessages)
        .where(
          and(
            eq(assistantMessages.id, draft.sourceMessageId),
            eq(assistantMessages.userId, currentUser.id),
            eq(assistantMessages.role, 'assistant'),
          ),
        )
        .limit(1)
      if (sourceMessage?.action?.type === 'create_task') {
        await transaction
          .update(assistantMessages)
          .set({
            action: {
              ...sourceMessage.action,
              draftId: draft.id,
              draftStatus: 'cancelled',
            },
          })
          .where(eq(assistantMessages.id, draft.sourceMessageId))
      }
    }

    return cancelledDraft
  })

  response.json({ draft: result })
})

// La confirmación bloquea el borrador y comprueba vigencia, propiedad y estado antes de crear
// una única tarea.
kucoRouter.post('/tasks', async (request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const input = parseBody(createAcademicTaskSchema, request.body)

  const result = await db.transaction(async (transaction) => {
    // El bloqueo del borrador permite crear la tarea una sola vez y dejar su confirmación
    // registrada en el historial.
    let draftId = input.draftId
    let sourceMessage:
      { id: string; action: AssistantMessageAction | null } | undefined

    // Los clientes anteriores solo envían sourceMessageId. Si ese mensaje ya
    // pertenece al flujo persistente, usamos su draftId y evitamos duplicados.
    if (!draftId && input.sourceMessageId) {
      await transaction.execute(
        sql`select pg_advisory_xact_lock(hashtext(${input.sourceMessageId}))`,
      )
      ;[sourceMessage] = await transaction
        .select({
          id: assistantMessages.id,
          action: assistantMessages.action,
        })
        .from(assistantMessages)
        .where(
          and(
            eq(assistantMessages.id, input.sourceMessageId),
            eq(assistantMessages.userId, currentUser.id),
            eq(assistantMessages.role, 'assistant'),
          ),
        )
        .limit(1)
      if (!sourceMessage || sourceMessage.action?.type !== 'create_task') {
        throw new ApiError(
          404,
          'KUCO_TASK_DRAFT_NOT_FOUND',
          'El borrador de pendiente de KUCO no existe.',
        )
      }
      draftId = sourceMessage.action.draftId ?? undefined
    }

    let persistentDraft:
      | {
          id: string
          status:
            | 'collecting_information'
            | 'ready_for_review'
            | 'confirmed'
            | 'cancelled'
            | 'expired'
          sourceMessageId: string | null
          completedResourceId: string | null
          expiresAt: Date
        }
      | undefined

    if (draftId) {
      await transaction.execute(
        sql`select pg_advisory_xact_lock(hashtext(${draftId}))`,
      )
      await transaction.execute(
        sql`select 1 from ${kucoDrafts} where ${kucoDrafts.id} = ${draftId} for update`,
      )
      const [draft] = await transaction
        .select({
          id: kucoDrafts.id,
          kind: kucoDrafts.kind,
          status: kucoDrafts.status,
          sourceMessageId: kucoDrafts.sourceMessageId,
          completedResourceId: kucoDrafts.completedResourceId,
          expiresAt: kucoDrafts.expiresAt,
        })
        .from(kucoDrafts)
        .where(
          and(
            eq(kucoDrafts.id, draftId),
            eq(kucoDrafts.userId, currentUser.id),
          ),
        )
        .limit(1)
      if (!draft) {
        throw new ApiError(
          404,
          'KUCO_TASK_DRAFT_NOT_FOUND',
          'El borrador de pendiente de KUCO no existe.',
        )
      }
      if (draft.kind !== 'task') {
        throw new ApiError(
          409,
          'KUCO_TASK_DRAFT_INVALID_KIND',
          'Este borrador no corresponde a un pendiente académico.',
        )
      }
      if (draft.status === 'confirmed' || draft.completedResourceId) {
        throw new ApiError(
          409,
          'KUCO_TASK_ALREADY_CREATED',
          'Este pendiente ya fue creado.',
        )
      }
      if (draft.expiresAt <= new Date() || draft.status === 'expired') {
        throw new ApiError(
          409,
          'KUCO_TASK_DRAFT_EXPIRED',
          'El borrador de pendiente expiró.',
        )
      }
      if (draft.status === 'cancelled') {
        throw new ApiError(
          409,
          'KUCO_TASK_DRAFT_CANCELLED',
          'El borrador de pendiente fue descartado.',
        )
      }
      if (draft.status !== 'ready_for_review') {
        throw new ApiError(
          409,
          'KUCO_TASK_DRAFT_NOT_READY',
          'El borrador todavía requiere información.',
        )
      }
      persistentDraft = draft

      if (
        draft.sourceMessageId &&
        sourceMessage?.id !== draft.sourceMessageId
      ) {
        ;[sourceMessage] = await transaction
          .select({
            id: assistantMessages.id,
            action: assistantMessages.action,
          })
          .from(assistantMessages)
          .where(
            and(
              eq(assistantMessages.id, draft.sourceMessageId),
              eq(assistantMessages.userId, currentUser.id),
              eq(assistantMessages.role, 'assistant'),
            ),
          )
          .limit(1)
      }
    } else {
      if (!sourceMessage || sourceMessage.action?.type !== 'create_task') {
        throw new ApiError(
          404,
          'KUCO_TASK_DRAFT_NOT_FOUND',
          'El borrador de pendiente de KUCO no existe.',
        )
      }
      if (sourceMessage.action.task?.id) {
        throw new ApiError(
          409,
          'KUCO_TASK_ALREADY_CREATED',
          'Este pendiente ya fue creado.',
        )
      }
    }

    let courseId: string | null = null
    if (input.courseName) {
      const name = cleanCourseName(input.courseName)
      const normalizedName = normalizeCourseName(name)
      const [course] = await transaction
        .insert(academicCourses)
        .values({
          userId: currentUser.id,
          name,
          normalizedName,
          source: 'manual',
        })
        .onConflictDoUpdate({
          target: [academicCourses.userId, academicCourses.normalizedName],
          set: {
            active: sql`case when ${academicCourses.source} = 'manual' then true else ${academicCourses.active} end`,
            updatedAt: new Date(),
          },
        })
        .returning({
          id: academicCourses.id,
          source: academicCourses.source,
          active: academicCourses.active,
        })
      if (!course)
        throw new Error('Database did not return the academic course')
      if (course.source === 'ava' && !course.active) {
        throw new ApiError(
          409,
          'ACADEMIC_COURSE_READ_ONLY',
          'La materia de AVA está inactiva. Sincroniza el calendario antes de usarla.',
        )
      }
      courseId = course.id
    }

    const [createdTask] = await transaction
      .insert(academicTasks)
      .values({
        userId: currentUser.id,
        courseId,
        title: input.title,
        description: input.description,
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        priority: input.priority,
      })
      .returning()
    if (!createdTask)
      throw new Error('Database did not return the KUCO academic task')

    const finalDraft: KucoTaskDraft = {
      title: input.title,
      description: input.description ?? '',
      courseName: input.courseName ?? null,
      dueAt: input.dueAt ?? null,
      priority: input.priority,
    }
    let action: AssistantMessageAction

    if (persistentDraft) {
      const [confirmedDraft] = await transaction
        .update(kucoDrafts)
        .set({
          status: 'confirmed',
          payload: finalDraft,
          completedResourceId: createdTask.id,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(kucoDrafts.id, persistentDraft.id),
            eq(kucoDrafts.userId, currentUser.id),
            eq(kucoDrafts.status, 'ready_for_review'),
          ),
        )
        .returning({ id: kucoDrafts.id })
      if (!confirmedDraft)
        throw new Error('Database did not confirm the KUCO task draft')

      action =
        sourceMessage?.action?.type === 'create_task'
          ? {
              ...sourceMessage.action,
              draft: finalDraft,
              draftId: persistentDraft.id,
              draftStatus: 'confirmed',
              task: { id: createdTask.id },
            }
          : {
              type: 'create_task',
              label: 'Revisar y crear',
              draft: finalDraft,
              draftId: persistentDraft.id,
              draftStatus: 'confirmed',
              task: { id: createdTask.id },
            }
    } else {
      if (!sourceMessage || sourceMessage.action?.type !== 'create_task')
        throw new Error('The legacy KUCO task message was not loaded')
      action = {
        ...sourceMessage.action,
        task: { id: createdTask.id },
      }
    }

    if (sourceMessage) {
      await transaction
        .update(assistantMessages)
        .set({ action })
        .where(
          and(
            eq(assistantMessages.id, sourceMessage.id),
            eq(assistantMessages.userId, currentUser.id),
          ),
        )
    }

    return { task: createdTask, action }
  })

  response.status(201).json(result)
})

// El estudiante consulta sus solicitudes con el seguimiento y las respuestas disponibles.
kucoRouter.get('/requests', async (_request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const requests = await db
    .select()
    .from(supportRequests)
    .where(eq(supportRequests.requesterId, currentUser.id))
    .orderBy(desc(supportRequests.createdAt))
  response.json({ requests: await addSupportRequestTimelines(requests) })
})

// Enviar la solicitud exige una confirmación explícita sobre un borrador válido, separada de la
// conversación.
kucoRouter.post('/requests', async (request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const input = parseBody(createSupportRequestSchema, request.body)

  let createdRequest: typeof supportRequests.$inferSelect
  try {
    createdRequest = await db.transaction(async (transaction) => {
      // Comprobamos el origen bajo bloqueo y guardamos la solicitud junto a su primer evento de
      // seguimiento.
      await transaction.execute(
        sql`select 1 from ${assistantMessages} where ${assistantMessages.id} = ${input.sourceMessageId} for update`,
      )
      const [sourceMessage] = await transaction
        .select({
          id: assistantMessages.id,
          action: assistantMessages.action,
        })
        .from(assistantMessages)
        .where(
          and(
            eq(assistantMessages.id, input.sourceMessageId),
            eq(assistantMessages.userId, currentUser.id),
            eq(assistantMessages.role, 'assistant'),
          ),
        )
        .limit(1)
      if (!sourceMessage || sourceMessage.action?.type !== 'manage_request') {
        throw new ApiError(
          404,
          'KUCO_REQUEST_DRAFT_NOT_FOUND',
          'El borrador de solicitud de KUCO no existe.',
        )
      }
      const [existingRequest] = await transaction
        .select({ id: supportRequests.id })
        .from(supportRequests)
        .where(eq(supportRequests.sourceMessageId, sourceMessage.id))
        .limit(1)
      if (existingRequest) {
        throw new ApiError(
          409,
          'KUCO_REQUEST_ALREADY_SENT',
          'Esta solicitud ya fue enviada.',
        )
      }

      const [insertedRequest] = await transaction
        .insert(supportRequests)
        .values({
          requesterId: currentUser.id,
          sourceMessageId: sourceMessage.id,
          category: input.category,
          subject: input.subject,
          description: input.description,
          desiredOutcome: input.desiredOutcome,
          urgency: input.urgency,
        })
        .returning()
      if (!insertedRequest)
        throw new Error('Database did not return the KUCO support request')

      await transaction.insert(supportRequestEvents).values({
        requestId: insertedRequest.id,
        actorId: currentUser.id,
        type: 'created',
        toStatus: insertedRequest.status,
      })
      return insertedRequest
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ApiError(
        409,
        'KUCO_REQUEST_ALREADY_SENT',
        'Esta solicitud ya fue enviada.',
      )
    }
    throw error
  }

  const recipients = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.role, ['moderator', 'admin']))
  await Promise.all(
    recipients.map((recipient) =>
      createNotification({
        userId: recipient.id,
        actorId: currentUser.id,
        type: 'support_request',
        title: 'Nueva solicitud estudiantil',
        body: `${currentUser.displayName}: ${createdRequest.subject}`,
        href: `kuco-request:${createdRequest.id}`,
        resourceId: createdRequest.id,
      }),
    ),
  )
  const [requestWithTimeline] = await addSupportRequestTimelines([
    createdRequest,
  ])
  response.status(201).json({ request: requestWithTimeline })
})

// La bandeja completa corresponde a administración y moderación, no al usuario común.
kucoRouter.get(
  '/requests/all',
  requireModerator,
  async (_request, response) => {
    const requests = await db
      .select()
      .from(supportRequests)
      .orderBy(desc(supportRequests.createdAt))
    const personIds = [
      ...new Set(
        requests.flatMap((item) =>
          item.assignedToId
            ? [item.requesterId, item.assignedToId]
            : [item.requesterId],
        ),
      ),
    ]
    const people =
      personIds.length === 0
        ? []
        : await db
            .select({
              id: users.id,
              username: profiles.username,
              displayName: profiles.displayName,
              avatarUrl: profiles.avatarUrl,
            })
            .from(users)
            .innerJoin(profiles, eq(profiles.userId, users.id))
            .where(inArray(users.id, personIds))
    const peopleById = new Map(people.map((person) => [person.id, person]))
    const requestsWithTimeline = await addSupportRequestTimelines(requests)
    response.json({
      requests: requestsWithTimeline.map((item) => ({
        ...item,
        requester: peopleById.get(item.requesterId) ?? null,
        assignedTo: item.assignedToId
          ? (peopleById.get(item.assignedToId) ?? null)
          : null,
      })),
    })
  },
)

// La revisión valida la transición y registra un evento para conservar quién respondió o cambió
// el estado.
kucoRouter.patch(
  '/requests/:requestId',
  requireModerator,
  async (request, response) => {
    const currentUser = getAuthenticatedUser(response)
    const requestId = parseId(
      request.params.requestId,
      'La solicitud no es válida.',
    )
    const input = parseBody(updateSupportRequestSchema, request.body)
    const updatedRequest = await db.transaction(async (transaction) => {
      // El estado nuevo y su evento se guardan juntos para que la línea de tiempo explique la
      // respuesta administrativa.
      const [currentRequest] = await transaction
        .select()
        .from(supportRequests)
        .where(eq(supportRequests.id, requestId))
        .limit(1)
      if (!currentRequest)
        throw new ApiError(
          404,
          'KUCO_REQUEST_NOT_FOUND',
          'La solicitud no existe.',
        )

      const targetStatus = input.status ?? currentRequest.status
      const changesStatus = targetStatus !== currentRequest.status

      if (
        changesStatus &&
        !validSupportRequestTransitions[currentRequest.status].includes(
          targetStatus,
        )
      ) {
        throw new ApiError(
          409,
          'KUCO_REQUEST_INVALID_TRANSITION',
          `No se puede cambiar una solicitud ${currentRequest.status} a ${targetStatus}.`,
        )
      }
      if (
        (targetStatus === 'resolved' || targetStatus === 'rejected') &&
        changesStatus &&
        !input.note
      ) {
        throw new ApiError(
          400,
          'KUCO_REQUEST_RESPONSE_REQUIRED',
          'Escribe una respuesta breve para cerrar la solicitud.',
          { fields: { note: ['La respuesta es obligatoria para cerrar.'] } },
        )
      }
      if (!changesStatus && !input.note) {
        throw new ApiError(
          400,
          'KUCO_REQUEST_NO_CHANGES',
          'La solicitud ya tiene ese estado. Agrega una respuesta para actualizarla.',
        )
      }

      const updatedAt = new Date()
      const [updated] = await transaction
        .update(supportRequests)
        .set({
          status: targetStatus,
          assignedToId:
            targetStatus === 'pending'
              ? null
              : changesStatus
                ? currentUser.id
                : (currentRequest.assignedToId ?? currentUser.id),
          updatedAt,
        })
        .where(
          and(
            eq(supportRequests.id, requestId),
            eq(supportRequests.status, currentRequest.status),
          ),
        )
        .returning()
      if (!updated) {
        throw new ApiError(
          409,
          'KUCO_REQUEST_CHANGED',
          'La solicitud cambió mientras la revisabas. Vuelve a cargarla.',
        )
      }

      await transaction.insert(supportRequestEvents).values({
        requestId,
        actorId: currentUser.id,
        type: changesStatus ? 'status_changed' : 'response',
        fromStatus: changesStatus ? currentRequest.status : null,
        toStatus: targetStatus,
        note: input.note ?? null,
        createdAt: updatedAt,
      })
      return updated
    })

    const translatedStatus = {
      pending: 'pendiente',
      reviewing: 'en revisión',
      resolved: 'resuelta',
      rejected: 'rechazada',
    }[updatedRequest.status]
    const noteSummary = input.note
      ? ` Respuesta: ${safeNotificationSummary(input.note)}`
      : ''
    await createNotification({
      userId: updatedRequest.requesterId,
      actorId: currentUser.id,
      type: 'support_request',
      title: input.status ? 'Solicitud actualizada' : 'Nueva respuesta',
      body: input.status
        ? `Tu solicitud ahora está ${translatedStatus}.${noteSummary}`
        : `El equipo respondió tu solicitud.${noteSummary}`,
      href: `kuco-request:${updatedRequest.id}`,
      resourceId: updatedRequest.id,
    })
    const [requestWithTimeline] = await addSupportRequestTimelines([
      updatedRequest,
    ])
    response.json({ request: requestWithTimeline })
  },
)

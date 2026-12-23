// Este es el modelo relacional del proyecto. Las restricciones también protegen los datos
// cuando llegan peticiones simultáneas.

import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

// Los roles separan uso común, docencia y revisión administrativa.
export const userRole = pgEnum('user_role', [
  'student',
  'professor',
  'moderator',
  'admin',
])

// El estado de la cuenta permite retirar el acceso sin depender de su contraseña.
export const userStatus = pgEnum('user_status', [
  'active',
  'suspended',
  'deleted',
])

// La audiencia de una publicación se guarda aparte de su estado de moderación.
export const postVisibility = pgEnum('post_visibility', [
  'campus',
  'connections',
  'public',
])

// La cola distingue contenido pendiente, aprobado y rechazado.
export const moderationStatus = pgEnum('moderation_status', [
  'pending',
  'approved',
  'rejected',
])

// El tipo de publicación diferencia comunidad de avisos institucionales.
export const postContentType = pgEnum('post_content_type', [
  'announcement',
  'community',
])

// El tipo de chat determina si se trata de una pareja o de un grupo.
export const chatType = pgEnum('chat_type', ['direct', 'group'])

// Los roles del grupo pertenecen a la participación, no al rol global de la cuenta.
export const chatMemberRole = pgEnum('chat_member_role', [
  'member',
  'admin',
  'owner',
])

// Cada tipo de mensaje permite interpretar su contenido y sus adjuntos.
export const messageType = pgEnum('message_type', [
  'text',
  'image',
  'file',
  'poll',
  'system',
])

// Las prioridades usan los mismos valores en tareas personales y colaborativas.
export const taskPriority = pgEnum('task_priority', ['low', 'medium', 'high'])

// Los estados separan lo pendiente, lo que se está trabajando y lo completado.
export const taskStatus = pgEnum('task_status', [
  'pending',
  'in_progress',
  'completed',
])

// El origen indica qué materias proceden de edición manual, calendario o extensión.
export const academicCourseSource = pgEnum('academic_course_source', [
  'manual',
  'ava',
  'ava_extension',
])

// La captura avanza por preparación, confirmación o descarte sin confundirse con sus datos
// importados.
export const avaDomImportStatus = pgEnum('ava_dom_import_status', [
  'draft',
  'confirmed',
  'discarded',
])

export type AvaDomImportPayload = {
  version: 1
  source: {
    pageUrl: string
    pageTitle: string
    capturedAt: string
  }
  courses: Array<{
    clientId: string
    name: string
    code: string | null
    section: string | null
    term: string | null
  }>
  activities: Array<{
    clientId: string
    title: string
    description: string | null
    courseName: string | null
    dueAt: string | null
    sourceUrl: string | null
  }>
}

export type AvaDomImportResult = {
  importedCourses: number
  reactivatedCourses: number
  importedTasks: number
  existingCourses: number
  existingTasks: number
}

// Los métodos de concentración comparten sesiones, pero mantienen sus reglas de duración.
export const studyMethod = pgEnum('study_method', [
  'pomodoro',
  'pomodoro_extended',
  'deep_work',
  'flowtime',
  'custom',
])

// El cronómetro distingue una sesión activa, pausada, completada o cancelada.
export const studySessionStatus = pgEnum('study_session_status', [
  'active',
  'paused',
  'completed',
  'cancelled',
])

// Los eventos registran las acciones que cambian o mantienen viva una sesión.
export const studySessionEventType = pgEnum('study_session_event_type', [
  'start',
  'pause',
  'resume',
  'complete',
  'cancel',
])

// El tipo del aviso permite que el cliente reconozca qué clase de actividad ocurrió.
export const notificationType = pgEnum('notification_type', [
  'connection',
  'like',
  'comment',
  'reply',
  'message',
  'task',
  'moderation',
  'support_request',
])

// La categoría ayuda a encaminar la solicitud sin sustituir su descripción.
export const supportRequestCategory = pgEnum('support_request_category', [
  'section_change',
  'missing_course',
  'enrollment',
  'schedule_conflict',
  'harassment',
  'technical',
  'financial',
  'wellbeing',
  'other',
])

// La urgencia se conserva como un valor controlado para la bandeja de revisión.
export const supportRequestUrgency = pgEnum('support_request_urgency', [
  'low',
  'medium',
  'high',
])

// La solicitud mantiene un estado de seguimiento distinto de su borrador original.
export const supportRequestStatus = pgEnum('support_request_status', [
  'pending',
  'reviewing',
  'resolved',
  'rejected',
])

// La línea de tiempo distingue la creación, las respuestas y los cambios de estado.
export const supportRequestEventType = pgEnum('support_request_event_type', [
  'created',
  'status_changed',
  'response',
])

// El tipo del borrador separa pendientes personales de solicitudes institucionales.
export const kucoDraftKind = pgEnum('kuco_draft_kind', [
  'task',
  'support_request',
])

// Preparar, revisar, confirmar y descartar son pasos distintos del borrador.
export const kucoDraftStatus = pgEnum('kuco_draft_status', [
  'collecting_information',
  'ready_for_review',
  'confirmed',
  'cancelled',
  'expired',
])

export type KucoDraftKind = (typeof kucoDraftKind.enumValues)[number]
export type KucoDraftStatus = (typeof kucoDraftStatus.enumValues)[number]

export type ProfileEducation = {
  id: string
  institution: string
  program: string
  startYear: number | null
  endYear: number | null
  current: boolean
}

export type ProfileProject = {
  id: string
  title: string
  description: string
  url: string | null
  repositoryUrl: string | null
  imageUrl: string | null
  technologies: string[]
}

export type ProfileAchievement = {
  id: string
  title: string
  issuer: string
  issuedAt: string | null
  description: string
  credentialUrl: string | null
  imageUrl: string | null
}

export type KucoRequestDraft = {
  category:
    | 'section_change'
    | 'missing_course'
    | 'enrollment'
    | 'schedule_conflict'
    | 'harassment'
    | 'technical'
    | 'financial'
    | 'wellbeing'
    | 'other'
  subject: string
  description: string
  desiredOutcome: string
  urgency: 'low' | 'medium' | 'high'
}

export type KucoTaskDraft = {
  title: string
  description: string
  courseName: string | null
  dueAt: string | null
  priority: 'low' | 'medium' | 'high'
}

export type AssistantMessageAction =
  | {
      type: 'manage_request'
      label: 'Gestionar solicitud'
      draft: KucoRequestDraft
    }
  | {
      type: 'create_task'
      label: string
      draft: KucoTaskDraft
      draftId?: string | null
      draftStatus?: KucoDraftStatus
      task?: { id: string } | null
    }

// El rol permite separar hechos escritos por el usuario y respuestas del asistente.
export const assistantMessageRole = pgEnum('assistant_message_role', [
  'user',
  'assistant',
])

// Un reporte identifica qué clase de recurso se está revisando.
export const reportResourceType = pgEnum('report_resource_type', [
  'post',
  'comment',
  'chat',
  'message',
  'user',
])

// El estado del reporte distingue seguimiento, resolución y descarte.
export const reportStatus = pgEnum('report_status', [
  'pending',
  'reviewing',
  'resolved',
  'dismissed',
])

// La cuenta conserva credenciales, rol y estado; los datos públicos viven en el perfil
// relacionado.
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: varchar('email', { length: 320 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    role: userRole('role').default('student').notNull(),
    status: userStatus('status').default('active').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex('users_email_unique').on(table.email)],
)

// Las sesiones guardan el hash del token y su vencimiento para permitir revocación desde el
// servidor.
export const userSessions = pgTable(
  'user_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('user_sessions_token_hash_unique').on(table.tokenHash),
    index('user_sessions_user_id_index').on(table.userId),
    index('user_sessions_expires_at_index').on(table.expiresAt),
  ],
)

// El perfil reúne identidad pública, catálogo académico y entradas acotadas del portafolio.
export const profiles = pgTable(
  'profiles',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    username: varchar('username', { length: 40 }).notNull(),
    displayName: varchar('display_name', { length: 100 }).notNull(),
    bio: varchar('bio', { length: 280 }),
    institution: varchar('institution', { length: 160 }),
    career: varchar('career', { length: 160 }),
    avatarUrl: text('avatar_url'),
    coverUrl: text('cover_url'),
    campus: varchar('campus', { length: 160 }),
    website: text('website'),
    education: jsonb('education')
      .$type<ProfileEducation[]>()
      .default([])
      .notNull(),
    projects: jsonb('projects').$type<ProfileProject[]>().default([]).notNull(),
    achievements: jsonb('achievements')
      .$type<ProfileAchievement[]>()
      .default([])
      .notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex('profiles_username_unique').on(table.username)],
)

// Cada carga tiene un propietario y metadatos que sirven para autorizar su lectura y calcular
// la cuota.
export const uploadedFiles = pgTable(
  'uploaded_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    storedName: varchar('stored_name', { length: 255 }).notNull(),
    originalName: varchar('original_name', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 100 }).notNull(),
    size: integer('size').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('uploaded_files_stored_name_unique').on(table.storedName),
    index('uploaded_files_owner_created_at_index').on(
      table.ownerId,
      table.createdAt,
    ),
  ],
)

// La publicación conserva autor, visibilidad y revisión por separado para que aprobarla no
// cambie su audiencia.
export const posts = pgTable(
  'posts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    content: varchar('content', { length: 2_000 }).notNull(),
    imageUrl: text('image_url'),
    contentType: postContentType('content_type').default('community').notNull(),
    visibility: postVisibility('visibility').default('campus').notNull(),
    moderationStatus: moderationStatus('moderation_status')
      .default('pending')
      .notNull(),
    moderationReason: varchar('moderation_reason', { length: 500 }),
    shareCount: integer('share_count').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('posts_author_created_at_index').on(table.authorId, table.createdAt),
    index('posts_feed_index').on(
      table.moderationStatus,
      table.visibility,
      table.createdAt,
    ),
  ],
)

// Los comentarios pertenecen a una publicación y pueden apuntar a un comentario padre del hilo.
export const comments = pgTable(
  'comments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentCommentId: uuid('parent_comment_id').references(
      (): AnyPgColumn => comments.id,
      { onDelete: 'cascade' },
    ),
    content: varchar('content', { length: 1_000 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('comments_post_created_at_index').on(table.postId, table.createdAt),
    index('comments_parent_comment_id_index').on(table.parentCommentId),
  ],
)

// La pareja de usuario y publicación no debe tener dos reacciones iguales.
export const postLikes = pgTable(
  'post_likes',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.postId, table.userId] })],
)

// Las intenciones privadas vencen y se distinguen de una conexión ya confirmada.
export const connectionIntents = pgTable(
  'connection_intents',
  {
    requesterId: uuid('requester_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    recipientId: uuid('recipient_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.requesterId, table.recipientId] }),
    index('connection_intents_recipient_index').on(table.recipientId),
    index('connection_intents_expires_at_index').on(table.expiresAt),
    check(
      'connection_intents_cannot_request_self',
      sql`${table.requesterId} <> ${table.recipientId}`,
    ),
  ],
)

// Guardamos la pareja en un orden único y evitamos relaciones de una cuenta consigo misma.
export const connections = pgTable(
  'connections',
  {
    userOneId: uuid('user_one_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userTwoId: uuid('user_two_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userOneId, table.userTwoId] }),
    index('connections_user_two_id_index').on(table.userTwoId),
    check(
      'connections_canonical_pair',
      sql`${table.userOneId} < ${table.userTwoId}`,
    ),
  ],
)

// Cada conversación conserva su tipo; una pareja directa se identifica con una clave única.
export const chats = pgTable(
  'chats',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    type: chatType('type').default('direct').notNull(),
    directKey: varchar('direct_key', { length: 73 }),
    name: varchar('name', { length: 120 }),
    avatarUrl: text('avatar_url'),
    createdById: uuid('created_by_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('chats_direct_key_unique').on(table.directKey),
    index('chats_updated_at_index').on(table.updatedAt),
  ],
)

// La pertenencia guarda rol, archivo e inicio de historial para aplicar los permisos del grupo.
export const chatParticipants = pgTable(
  'chat_participants',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: chatMemberRole('role').default('member').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.chatId, table.userId] }),
    index('chat_participants_user_id_index').on(table.userId),
  ],
)

// El mensaje conserva autor, tipo y contenido dentro de su chat, además de sus marcas de
// edición.
export const messages = pgTable(
  'messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    content: varchar('content', { length: 4_000 }).default('').notNull(),
    type: messageType('type').default('text').notNull(),
    fileUrl: text('file_url'),
    fileName: varchar('file_name', { length: 255 }),
    fileSize: integer('file_size'),
    tags: jsonb('tags').$type<string[]>().default([]).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('messages_chat_created_at_index').on(table.chatId, table.createdAt),
    index('messages_sender_id_index').on(table.senderId),
  ],
)

// Los recibos de entrega y lectura se registran por mensaje y destinatario.
export const messageReceipts = pgTable(
  'message_receipts',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.messageId, table.userId] }),
    index('message_receipts_user_id_index').on(table.userId),
  ],
)

// La marca de lectura por participante permite calcular los mensajes no leídos del chat.
export const chatReads = pgTable(
  'chat_reads',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lastReadAt: timestamp('last_read_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.chatId, table.userId] })],
)

// Las tareas colaborativas se vinculan al chat y a sus responsables, con prioridad y estado
// controlados.
export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    createdById: uuid('created_by_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    assignedToId: uuid('assigned_to_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 160 }).notNull(),
    description: varchar('description', { length: 1_000 }),
    dueDate: date('due_date'),
    priority: taskPriority('priority').default('medium').notNull(),
    status: taskStatus('status').default('pending').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('tasks_chat_created_at_index').on(table.chatId, table.createdAt),
    index('tasks_assigned_to_status_index').on(
      table.assignedToId,
      table.status,
    ),
  ],
)

// El evento importado conserva su referencia externa para reconocerlo al volver a sincronizar.
export const academicCalendarEvents = pgTable(
  'academic_calendar_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    externalId: varchar('external_id', { length: 64 }).notNull(),
    uid: varchar('uid', { length: 500 }),
    title: varchar('title', { length: 300 }).notNull(),
    description: text('description'),
    location: varchar('location', { length: 300 }),
    courseName: varchar('course_name', { length: 300 }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    allDay: boolean('all_day').default(false).notNull(),
    active: boolean('active').default(true).notNull(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('academic_calendar_events_user_external_unique').on(
      table.userId,
      table.externalId,
    ),
    index('academic_calendar_events_user_start_index').on(
      table.userId,
      table.startsAt,
    ),
  ],
)

// El estado del calendario se guarda por cuenta sin necesitar conservar la URL privada del
// feed.
export const academicCalendarSyncs = pgTable('academic_calendar_syncs', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  lastEventCount: integer('last_event_count').default(0).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
})

// Cada materia pertenece a un usuario y conserva su origen y si sigue activa.
export const academicCourses = pgTable(
  'academic_courses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 300 }).notNull(),
    normalizedName: varchar('normalized_name', { length: 300 }).notNull(),
    code: varchar('code', { length: 80 }),
    section: varchar('section', { length: 80 }),
    term: varchar('term', { length: 100 }),
    source: academicCourseSource('source').default('manual').notNull(),
    active: boolean('active').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('academic_courses_user_name_unique').on(
      table.userId,
      table.normalizedName,
    ),
    index('academic_courses_user_active_index').on(table.userId, table.active),
  ],
)

// El pendiente personal puede relacionarse con una materia y una fuente importada sin perder su
// estado de trabajo.
export const academicTasks = pgTable(
  'academic_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    courseId: uuid('course_id').references(() => academicCourses.id, {
      onDelete: 'set null',
    }),
    title: varchar('title', { length: 160 }).notNull(),
    description: varchar('description', { length: 1_000 }),
    dueAt: timestamp('due_at', { withTimezone: true }),
    priority: taskPriority('priority').default('medium').notNull(),
    status: taskStatus('status').default('pending').notNull(),
    externalSource: varchar('external_source', { length: 32 }),
    externalId: varchar('external_id', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('academic_tasks_user_status_due_index').on(
      table.userId,
      table.status,
      table.dueAt,
    ),
    index('academic_tasks_course_index').on(table.courseId),
    uniqueIndex('academic_tasks_user_external_unique')
      .on(table.userId, table.externalSource, table.externalId)
      .where(
        sql`${table.externalSource} is not null and ${table.externalId} is not null`,
      ),
  ],
)

// La captura tiene propietario, huella y estado de confirmación; su contenido puede retirarse
// al vencer o descartarse.
export const avaDomImports = pgTable(
  'ava_dom_imports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    payloadDigest: varchar('payload_digest', { length: 64 }).notNull(),
    payload: jsonb('payload').$type<AvaDomImportPayload>().notNull(),
    status: avaDomImportStatus('status').default('draft').notNull(),
    result: jsonb('result').$type<AvaDomImportResult>(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('ava_dom_imports_user_digest_unique').on(
      table.userId,
      table.payloadDigest,
    ),
    index('ava_dom_imports_user_created_index').on(
      table.userId,
      table.createdAt,
    ),
    index('ava_dom_imports_expiry_index').on(table.expiresAt),
  ],
)

// Los índices separan idempotencia y sesión actual; sus restricciones mantienen coherentes
// estado, tiempos y método.
export const studySessions = pgTable(
  'study_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    courseId: uuid('course_id').references(() => academicCourses.id, {
      onDelete: 'set null',
    }),
    taskId: uuid('task_id').references(() => academicTasks.id, {
      onDelete: 'set null',
    }),
    clientRequestId: uuid('client_request_id').notNull(),
    method: studyMethod('method').notNull(),
    status: studySessionStatus('status').default('active').notNull(),
    plannedDurationSeconds: integer('planned_duration_seconds').notNull(),
    breakDurationSeconds: integer('break_duration_seconds')
      .default(0)
      .notNull(),
    focusedSeconds: integer('focused_seconds').default(0).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    activeStartedAt: timestamp('active_started_at', {
      withTimezone: true,
    }).defaultNow(),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('study_sessions_user_client_request_unique').on(
      table.userId,
      table.clientRequestId,
    ),
    uniqueIndex('study_sessions_one_current_per_user_unique')
      .on(table.userId)
      .where(sql`${table.status} in ('active', 'paused')`),
    index('study_sessions_user_started_at_index').on(
      table.userId,
      table.startedAt,
    ),
    index('study_sessions_course_started_at_index').on(
      table.courseId,
      table.startedAt,
    ),
    check(
      'study_sessions_planned_duration_check',
      sql`(${table.method} = 'flowtime' and ${table.plannedDurationSeconds} = 0) or (${table.method} <> 'flowtime' and ${table.plannedDurationSeconds} between 60 and 43200)`,
    ),
    check(
      'study_sessions_break_duration_check',
      sql`${table.breakDurationSeconds} between 0 and 7200`,
    ),
    check(
      'study_sessions_focused_seconds_check',
      sql`${table.focusedSeconds} >= 0`,
    ),
    check(
      'study_sessions_state_timestamps_check',
      sql`(${table.status} = 'active' and ${table.activeStartedAt} is not null and ${table.pausedAt} is null and ${table.endedAt} is null) or (${table.status} = 'paused' and ${table.activeStartedAt} is null and ${table.pausedAt} is not null and ${table.endedAt} is null) or (${table.status} in ('completed', 'cancelled') and ${table.activeStartedAt} is null and ${table.pausedAt} is null and ${table.endedAt} is not null)`,
    ),
  ],
)

// El historial registra cada transición con su tiempo acumulado para explicar cómo se llegó al
// resultado.
export const studySessionEvents = pgTable(
  'study_session_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => studySessions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: studySessionEventType('type').notNull(),
    focusedSeconds: integer('focused_seconds').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('study_session_events_session_occurred_at_index').on(
      table.sessionId,
      table.occurredAt,
    ),
    index('study_session_events_user_occurred_at_index').on(
      table.userId,
      table.occurredAt,
    ),
    check(
      'study_session_events_focused_seconds_check',
      sql`${table.focusedSeconds} >= 0`,
    ),
  ],
)

// El código personal tiene vigencia y datos de consumo que permiten mantener una revocación
// definitiva.
export const qrCodes = pgTable(
  'qr_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    code: varchar('code', { length: 6 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    usedById: uuid('used_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('qr_codes_code_unique').on(table.code),
    index('qr_codes_owner_expires_at_index').on(table.ownerId, table.expiresAt),
  ],
)

// La encuesta corresponde a un mensaje y define si puede elegirse una o varias opciones.
export const polls = pgTable(
  'polls',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    createdById: uuid('created_by_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    question: varchar('question', { length: 80 }).notNull(),
    allowMultiple: boolean('allow_multiple').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex('polls_message_id_unique').on(table.messageId)],
)

// Las opciones conservan su orden y quedan ligadas a la encuesta a la que se puede votar.
export const pollOptions = pgTable(
  'poll_options',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    pollId: uuid('poll_id')
      .notNull()
      .references(() => polls.id, { onDelete: 'cascade' }),
    label: varchar('label', { length: 40 }).notNull(),
    position: integer('position').notNull(),
  },
  (table) => [
    index('poll_options_poll_position_index').on(table.pollId, table.position),
  ],
)

// Un voto relaciona persona, encuesta y opción con restricciones que impiden referencias
// cruzadas.
export const pollVotes = pgTable(
  'poll_votes',
  {
    pollId: uuid('poll_id')
      .notNull()
      .references(() => polls.id, { onDelete: 'cascade' }),
    optionId: uuid('option_id')
      .notNull()
      .references(() => pollOptions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.pollId, table.optionId, table.userId] }),
    index('poll_votes_poll_user_index').on(table.pollId, table.userId),
  ],
)

// Los avisos conservan destinatario, lectura y referencias opcionales aunque el actor deje de
// existir.
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    type: notificationType('type').notNull(),
    title: varchar('title', { length: 160 }).notNull(),
    body: varchar('body', { length: 500 }).notNull(),
    href: varchar('href', { length: 500 }),
    resourceId: uuid('resource_id'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('notifications_user_created_at_index').on(
      table.userId,
      table.createdAt,
    ),
  ],
)

// El historial de KUCO es privado por cuenta y puede adjuntar una acción revisable a la
// respuesta.
export const assistantMessages = pgTable(
  'assistant_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: assistantMessageRole('role').notNull(),
    content: varchar('content', { length: 8_000 }).notNull(),
    action: jsonb('action').$type<AssistantMessageAction>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('assistant_messages_user_created_at_index').on(
      table.userId,
      table.createdAt,
    ),
  ],
)

// El borrador tiene propietario, estado y vencimiento; confirmarlo es una operación distinta de
// redactarlo.
export const kucoDrafts = pgTable(
  'kuco_drafts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: kucoDraftKind('kind').notNull(),
    status: kucoDraftStatus('status')
      .default('collecting_information')
      .notNull(),
    payload: jsonb('payload')
      .$type<KucoTaskDraft | KucoRequestDraft>()
      .notNull(),
    sourceMessageId: uuid('source_message_id').references(
      () => assistantMessages.id,
      { onDelete: 'set null' },
    ),
    completedResourceId: uuid('completed_resource_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true })
      .default(sql`now() + interval '30 days'`)
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('kuco_drafts_source_message_unique')
      .on(table.sourceMessageId)
      .where(sql`${table.sourceMessageId} is not null`),
    index('kuco_drafts_user_status_updated_at_index').on(
      table.userId,
      table.status,
      table.updatedAt,
    ),
    index('kuco_drafts_expires_at_index').on(table.expiresAt),
  ],
)

// La solicitud enviada conserva el texto confirmado, su prioridad y el seguimiento del equipo
// que responde.
export const supportRequests = pgTable(
  'support_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    requesterId: uuid('requester_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    assignedToId: uuid('assigned_to_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    sourceMessageId: uuid('source_message_id').references(
      () => assistantMessages.id,
      { onDelete: 'set null' },
    ),
    category: supportRequestCategory('category').notNull(),
    subject: varchar('subject', { length: 160 }).notNull(),
    description: varchar('description', { length: 2_000 }).notNull(),
    desiredOutcome: varchar('desired_outcome', { length: 1_000 }).notNull(),
    urgency: supportRequestUrgency('urgency').default('medium').notNull(),
    status: supportRequestStatus('status').default('pending').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('support_requests_source_message_unique').on(
      table.sourceMessageId,
    ),
    index('support_requests_requester_created_at_index').on(
      table.requesterId,
      table.createdAt,
    ),
    index('support_requests_status_created_at_index').on(
      table.status,
      table.createdAt,
    ),
  ],
)

// Cada cambio o respuesta queda en la línea de tiempo de la solicitud.
export const supportRequestEvents = pgTable(
  'support_request_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => supportRequests.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    type: supportRequestEventType('type').notNull(),
    fromStatus: supportRequestStatus('from_status'),
    toStatus: supportRequestStatus('to_status').notNull(),
    note: varchar('note', { length: 1_000 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('support_request_events_request_created_at_index').on(
      table.requestId,
      table.createdAt,
    ),
    index('support_request_events_actor_created_at_index').on(
      table.actorId,
      table.createdAt,
    ),
    check(
      'support_request_events_shape_check',
      sql`(${table.type} = 'created' and ${table.fromStatus} is null) or (${table.type} = 'status_changed' and ${table.fromStatus} is not null and ${table.fromStatus} <> ${table.toStatus}) or (${table.type} = 'response' and ${table.fromStatus} is null and ${table.note} is not null)`,
    ),
    check(
      'support_request_events_note_length_check',
      sql`${table.note} is null or char_length(btrim(${table.note})) between 3 and 1000`,
    ),
  ],
)

// El reporte relaciona al informante con el recurso y su revisión, sin hacer público el
// contenido reportado.
export const reports = pgTable(
  'reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    reporterId: uuid('reporter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    assignedToId: uuid('assigned_to_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resourceType: reportResourceType('resource_type').notNull(),
    resourceId: uuid('resource_id').notNull(),
    reason: varchar('reason', { length: 160 }).notNull(),
    details: varchar('details', { length: 1_000 }),
    status: reportStatus('status').default('pending').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('reports_status_created_at_index').on(table.status, table.createdAt),
  ],
)

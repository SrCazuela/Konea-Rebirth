// Estas consultas comparten las reglas de participación, historial y presentación de los chats.

import { and, count, desc, eq, gte, inArray, isNull, or } from 'drizzle-orm'
import { db } from '../db/client.js'
import {
  chatParticipants,
  chatReads,
  chats,
  messageReceipts,
  messages,
  pollOptions,
  polls,
  pollVotes,
  profiles,
  users,
} from '../db/schema.js'
import { ApiError } from '../errors/api-error.js'

export type ChatTransaction = Parameters<
  Parameters<(typeof db)['transaction']>[0]
>[0]

export const MESSAGE_TAGS = [
  'important',
  'question',
  'link',
  'delivery',
  'resources',
  'poll',
] as const

// Ordenamos los identificadores para que una pareja tenga una sola clave de chat directo.
export function directChatKey(firstUserId: string, secondUserId: string) {
  return [firstUserId, secondUserId].sort().join(':')
}

// Buscamos la pertenencia activa al chat, no una participación archivada.
export async function getActiveParticipant(chatId: string, userId: string) {
  const [participant] = await db
    .select()
    .from(chatParticipants)
    .where(
      and(
        eq(chatParticipants.chatId, chatId),
        eq(chatParticipants.userId, userId),
        isNull(chatParticipants.archivedAt),
      ),
    )
    .limit(1)

  return participant
}

// Conocer el chat no basta: la cuenta debe seguir siendo un participante activo.
export async function requireActiveParticipant(chatId: string, userId: string) {
  const participant = await getActiveParticipant(chatId, userId)

  if (!participant) {
    throw new ApiError(
      403,
      'CHAT_ACCESS_DENIED',
      'No tienes acceso a esta conversación.',
    )
  }

  return participant
}

// Solo el propietario o un administrador del grupo puede gestionar sus miembros y ajustes.
export async function requireChatManager(chatId: string, userId: string) {
  const participant = await requireActiveParticipant(chatId, userId)

  if (participant.role !== 'owner' && participant.role !== 'admin') {
    throw new ApiError(
      403,
      'CHAT_MANAGER_REQUIRED',
      'Debes administrar el chat para realizar esta acción.',
    )
  }

  return participant
}

// Los participantes nuevos deben corresponder a cuentas existentes y activas.
export async function requireActiveUsers(
  transaction: ChatTransaction,
  userIds: string[],
) {
  const uniqueIds = [...new Set(userIds)]
  const rows = await transaction
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, uniqueIds), eq(users.status, 'active')))

  if (rows.length !== uniqueIds.length) {
    throw new ApiError(
      400,
      'INVALID_CHAT_PARTICIPANT',
      'Uno o más participantes no existen o no están activos.',
    )
  }
}

// Creamos o recuperamos el chat de la pareja sin duplicarlo al repetirse una petición.
export async function createOrRestoreDirectChat(
  transaction: ChatTransaction,
  firstUserId: string,
  secondUserId: string,
  createdById: string,
) {
  if (firstUserId === secondUserId) {
    throw new ApiError(
      400,
      'CANNOT_CHAT_WITH_SELF',
      'No puedes crear un chat contigo mismo.',
    )
  }

  await requireActiveUsers(transaction, [firstUserId, secondUserId])
  const directKey = directChatKey(firstUserId, secondUserId)
  const [insertedChat] = await transaction
    .insert(chats)
    .values({ type: 'direct', directKey, createdById })
    .onConflictDoNothing({ target: chats.directKey })
    .returning({ id: chats.id })

  const [chat] = insertedChat
    ? [insertedChat]
    : await transaction
        .select({ id: chats.id })
        .from(chats)
        .where(eq(chats.directKey, directKey))
        .limit(1)

  if (!chat) {
    throw new Error('Database did not return the direct chat')
  }

  const now = new Date()
  await transaction
    .update(chats)
    .set({ updatedAt: now })
    .where(eq(chats.id, chat.id))

  await transaction
    .insert(chatParticipants)
    .values([
      { chatId: chat.id, userId: firstUserId, role: 'member' },
      { chatId: chat.id, userId: secondUserId, role: 'member' },
    ])
    .onConflictDoUpdate({
      target: [chatParticipants.chatId, chatParticipants.userId],
      set: { archivedAt: null, joinedAt: now },
    })

  await transaction
    .insert(chatReads)
    .values([
      { chatId: chat.id, userId: firstUserId, lastReadAt: now },
      { chatId: chat.id, userId: secondUserId, lastReadAt: now },
    ])
    .onConflictDoNothing()

  return { chatId: chat.id, created: Boolean(insertedChat) }
}

// Exigimos participación activa y devolvemos el chat junto a esa pertenencia comprobada.
export async function getChatOrThrow(chatId: string, userId: string) {
  const participant = await requireActiveParticipant(chatId, userId)
  const [chat] = await db
    .select()
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1)

  if (!chat) {
    throw new ApiError(404, 'CHAT_NOT_FOUND', 'El chat no existe.')
  }

  return { chat, participant }
}

// Presentamos los participantes junto a sus datos públicos y su rol dentro del chat.
export async function getChatParticipants(chatId: string) {
  return db
    .select({
      id: users.id,
      username: profiles.username,
      displayName: profiles.displayName,
      avatarUrl: profiles.avatarUrl,
      lastSeenAt: profiles.lastSeenAt,
      role: chatParticipants.role,
      joinedAt: chatParticipants.joinedAt,
    })
    .from(chatParticipants)
    .innerJoin(users, eq(chatParticipants.userId, users.id))
    .innerJoin(profiles, eq(users.id, profiles.userId))
    .where(
      and(
        eq(chatParticipants.chatId, chatId),
        isNull(chatParticipants.archivedAt),
      ),
    )
    .orderBy(chatParticipants.joinedAt)
}

// Contamos los mensajes posteriores a la marca de lectura del participante.
export async function getUnreadCountForChat(chatId: string, userId: string) {
  const { chat, participant } = await getChatOrThrow(chatId, userId)
  const condition = and(
    eq(messages.chatId, chatId),
    eq(messageReceipts.userId, userId),
    isNull(messageReceipts.readAt),
    chat.type === 'group' && participant.role !== 'owner'
      ? gte(messages.createdAt, participant.joinedAt)
      : undefined,
  )
  const [result] = await db
    .select({ total: count() })
    .from(messageReceipts)
    .innerJoin(messages, eq(messages.id, messageReceipts.messageId))
    .where(condition)

  return Number(result?.total ?? 0)
}

// El listado reúne solo conversaciones del usuario, con último mensaje y contador de no leídos.
export async function listChatsForUser(userId: string) {
  const memberships = await db
    .select({
      id: chats.id,
      type: chats.type,
      name: chats.name,
      avatarUrl: chats.avatarUrl,
      createdById: chats.createdById,
      createdAt: chats.createdAt,
      updatedAt: chats.updatedAt,
      myRole: chatParticipants.role,
      joinedAt: chatParticipants.joinedAt,
    })
    .from(chatParticipants)
    .innerJoin(chats, eq(chatParticipants.chatId, chats.id))
    .where(
      and(
        eq(chatParticipants.userId, userId),
        isNull(chatParticipants.archivedAt),
      ),
    )
    .orderBy(desc(chats.updatedAt))
    .limit(50)

  if (!memberships.length) return []
  const chatIds = memberships.map((membership) => membership.id)
  const [participants, latestMessages, unreadRows] = await Promise.all([
    db
      .select({
        chatId: chatParticipants.chatId,
        id: users.id,
        username: profiles.username,
        displayName: profiles.displayName,
        avatarUrl: profiles.avatarUrl,
        lastSeenAt: profiles.lastSeenAt,
        role: chatParticipants.role,
      })
      .from(chatParticipants)
      .innerJoin(users, eq(chatParticipants.userId, users.id))
      .innerJoin(profiles, eq(users.id, profiles.userId))
      .where(
        and(
          inArray(chatParticipants.chatId, chatIds),
          isNull(chatParticipants.archivedAt),
        ),
      ),
    db
      .selectDistinctOn([messages.chatId], {
        chatId: messages.chatId,
        id: messages.id,
        content: messages.content,
        type: messages.type,
        senderId: messages.senderId,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .innerJoin(
        chatParticipants,
        and(
          eq(chatParticipants.chatId, messages.chatId),
          eq(chatParticipants.userId, userId),
          isNull(chatParticipants.archivedAt),
        ),
      )
      .where(
        and(
          inArray(messages.chatId, chatIds),
          or(
            eq(chats.type, 'direct'),
            eq(chatParticipants.role, 'owner'),
            gte(messages.createdAt, chatParticipants.joinedAt),
          ),
        ),
      )
      .orderBy(messages.chatId, desc(messages.createdAt)),
    db
      .select({ chatId: messages.chatId, total: count() })
      .from(messageReceipts)
      .innerJoin(messages, eq(messages.id, messageReceipts.messageId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .innerJoin(
        chatParticipants,
        and(
          eq(chatParticipants.chatId, messages.chatId),
          eq(chatParticipants.userId, userId),
          isNull(chatParticipants.archivedAt),
        ),
      )
      .where(
        and(
          inArray(messages.chatId, chatIds),
          eq(messageReceipts.userId, userId),
          isNull(messageReceipts.readAt),
          or(
            eq(chats.type, 'direct'),
            eq(chatParticipants.role, 'owner'),
            gte(messages.createdAt, chatParticipants.joinedAt),
          ),
        ),
      )
      .groupBy(messages.chatId),
  ])

  const participantsByChat = new Map<string, typeof participants>()
  for (const participant of participants) {
    const current = participantsByChat.get(participant.chatId) ?? []
    current.push(participant)
    participantsByChat.set(participant.chatId, current)
  }
  const messageByChat = new Map(
    latestMessages.map((message) => [message.chatId, message]),
  )
  const unreadByChat = new Map(
    unreadRows.map((row) => [row.chatId, Number(row.total)]),
  )

  return memberships.map((membership) => ({
    ...membership,
    participants: (participantsByChat.get(membership.id) ?? []).map(
      ({ chatId: _chatId, ...participant }) => participant,
    ),
    lastMessage: messageByChat.get(membership.id) ?? null,
    unreadCount: unreadByChat.get(membership.id) ?? 0,
  }))
}

// Las opciones y votos se agrupan bajo la encuesta del chat al que pertenece el usuario.
export async function getPollDetails(pollId: string, currentUserId: string) {
  const [row] = await db
    .select({
      id: polls.id,
      messageId: polls.messageId,
      createdById: polls.createdById,
      question: polls.question,
      allowMultiple: polls.allowMultiple,
      createdAt: polls.createdAt,
      chatId: messages.chatId,
      messageCreatedAt: messages.createdAt,
      chatType: chats.type,
    })
    .from(polls)
    .innerJoin(messages, eq(polls.messageId, messages.id))
    .innerJoin(chats, eq(messages.chatId, chats.id))
    .where(eq(polls.id, pollId))
    .limit(1)

  if (!row) {
    throw new ApiError(404, 'POLL_NOT_FOUND', 'La encuesta no existe.')
  }

  const participant = await requireActiveParticipant(row.chatId, currentUserId)
  if (
    row.chatType === 'group' &&
    participant.role !== 'owner' &&
    row.messageCreatedAt < participant.joinedAt
  ) {
    throw new ApiError(404, 'POLL_NOT_FOUND', 'La encuesta no existe.')
  }
  const {
    messageCreatedAt: _messageCreatedAt,
    chatType: _chatType,
    ...poll
  } = row
  const [options, votes] = await Promise.all([
    db
      .select()
      .from(pollOptions)
      .where(eq(pollOptions.pollId, pollId))
      .orderBy(pollOptions.position),
    db
      .select({ optionId: pollVotes.optionId, userId: pollVotes.userId })
      .from(pollVotes)
      .where(eq(pollVotes.pollId, pollId)),
  ])
  const counts = new Map<string, number>()
  const mine = new Set<string>()
  for (const vote of votes) {
    counts.set(vote.optionId, (counts.get(vote.optionId) ?? 0) + 1)
    if (vote.userId === currentUserId) mine.add(vote.optionId)
  }

  return {
    ...poll,
    options: options.map((option) => ({
      ...option,
      voteCount: counts.get(option.id) ?? 0,
      votedByMe: mine.has(option.id),
    })),
    voteCount: votes.length,
  }
}

// Cargamos las encuestas de un lote de mensajes para evitar consultas repetidas al recorrerlos.
export async function getPollsForMessages(
  messageIds: string[],
  currentUserId: string,
) {
  if (!messageIds.length) return new Map<string, unknown>()
  const pollRows = await db
    .select({ id: polls.id, messageId: polls.messageId })
    .from(polls)
    .where(inArray(polls.messageId, messageIds))
  const detailed = await Promise.all(
    pollRows.map((poll) => getPollDetails(poll.id, currentUserId)),
  )
  return new Map(detailed.map((poll) => [poll.messageId, poll]))
}

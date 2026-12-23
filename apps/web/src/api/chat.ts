// Los contratos del chat reúnen conversación, participantes, mensajes y colaboración.

import { apiRequest as chatRequest } from './base'

export const messageTags = [
  'important',
  'question',
  'link',
  'delivery',
  'resources',
  'poll',
] as const

export type MessageTag = (typeof messageTags)[number]
export type ChatType = 'direct' | 'group'
export type ChatParticipantRole = 'owner' | 'admin' | 'member'
export type MessageType = 'text' | 'image' | 'file' | 'poll' | 'system'
export type MessageDeliveryStatus = 'sending' | 'sent' | 'delivered' | 'read'
export type TaskPriority = 'low' | 'medium' | 'high'
export type TaskStatus = 'pending' | 'in_progress' | 'completed'

export type ChatPerson = {
  id: string
  username: string
  displayName: string
  avatarUrl: string | null
  lastSeenAt?: string
  role: ChatParticipantRole
  joinedAt?: string
}

export type ChatSummary = {
  id: string
  type: ChatType
  name: string | null
  avatarUrl: string | null
  createdById: string
  createdAt: string
  updatedAt: string
  myRole: ChatParticipantRole
  participants: ChatPerson[]
  lastMessage: {
    id: string
    content: string
    type: MessageType
    senderId: string
    createdAt: string
  } | null
  unreadCount: number
}

export type ChatDetail = Omit<ChatSummary, 'lastMessage'> & {
  participants: ChatPerson[]
}

export type ChatRecord = Pick<
  ChatSummary,
  | 'id'
  | 'type'
  | 'name'
  | 'avatarUrl'
  | 'createdById'
  | 'createdAt'
  | 'updatedAt'
>

export type PollOption = {
  id: string
  pollId: string
  label: string
  position: number
  voteCount: number
  votedByMe: boolean
}

export type ChatPoll = {
  id: string
  messageId: string
  chatId: string
  createdById: string
  question: string
  allowMultiple: boolean
  createdAt: string
  options: PollOption[]
  voteCount: number
}

export type ChatMessage = {
  id: string
  chatId: string
  content: string
  type: MessageType
  fileUrl: string | null
  fileName: string | null
  fileSize: number | null
  tags: MessageTag[]
  createdAt: string
  updatedAt: string
  deliveryStatus: MessageDeliveryStatus
  sender: {
    id: string
    username: string
    displayName: string
    avatarUrl: string | null
  }
  poll: ChatPoll | null
}

export type MessagePage = {
  messages: ChatMessage[]
  pageInfo: {
    hasMore: boolean
    nextBefore: string | null
    nextBeforeId: string | null
  }
}

export type ChatTask = {
  id: string
  chatId: string
  createdById: string
  assignedToId: string
  title: string
  description: string | null
  dueDate: string | null
  priority: TaskPriority
  status: TaskStatus
  createdAt: string
  updatedAt: string
  createdBy?: Pick<ChatPerson, 'id' | 'username' | 'displayName' | 'avatarUrl'>
  assignedTo?: Pick<ChatPerson, 'id' | 'username' | 'displayName' | 'avatarUrl'>
}

export type PersonalQrCode = {
  id: string
  ownerId: string
  code: string
  expiresAt: string
  createdAt: string
  usedAt: string | null
  usedById: string | null
}

export type UploadedFile = {
  name: string
  originalName: string
  mimeType: string
  size: number
  url: string
}

// Codificamos el identificador antes de incorporarlo a una ruta de conversación.
function chatPath(chatId: string, suffix = '') {
  return `/chats/${encodeURIComponent(chatId)}${suffix}`
}

// La lista incluye el último mensaje y los contadores necesarios para la bandeja.
export async function listChats() {
  const response = await chatRequest<{ chats: ChatSummary[] }>('/chats')
  return response.chats
}

// El menú sólo necesita el total de conversaciones sin leer, no todos sus mensajes.
export async function getChatUnreadCount() {
  return chatRequest<{ unreadCount: number }>('/chats/unread-count')
}

// La API decide si puede abrirse el chat y reutiliza la conversación cuando ya existe.
export async function createDirectChat(userId: string) {
  return chatRequest<{ chat: ChatSummary; created: boolean }>('/chats/direct', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  })
}

// La creación del grupo envía su nombre y las personas elegidas por el usuario.
export async function createGroupChat(input: {
  name: string
  participantIds: string[]
  avatarUrl?: string | null
}) {
  return chatRequest<{ chat: ChatSummary }>('/chats/groups', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

// Pedimos el detalle de la conversación antes de mostrar sus participantes y permisos.
export async function getChat(chatId: string) {
  const response = await chatRequest<{ chat: ChatDetail }>(chatPath(chatId))
  return response.chat
}

// Nombre e imagen se actualizan mediante la ruta del grupo seleccionado.
export async function updateChat(
  chatId: string,
  input: { name?: string; avatarUrl?: string | null },
) {
  return chatRequest<{ chat: ChatRecord }>(chatPath(chatId), {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

// Los participantes se consultan desde el chat al que pertenecen.
export async function getChatParticipants(chatId: string) {
  const response = await chatRequest<{ participants: ChatPerson[] }>(
    chatPath(chatId, '/participants'),
  )
  return response.participants
}

// La incorporación y su rol se validan en la API, aunque el botón ya esté filtrado en la web.
export async function addChatParticipant(
  chatId: string,
  userId: string,
  role: Exclude<ChatParticipantRole, 'owner'> = 'member',
) {
  const response = await chatRequest<{ participants: ChatPerson[] }>(
    chatPath(chatId, '/participants'),
    {
      method: 'POST',
      body: JSON.stringify({ userId, role }),
    },
  )
  return response.participants
}

// Cambiar un rol es una operación del chat y no modifica el rol general de la cuenta.
export async function updateChatParticipant(
  chatId: string,
  userId: string,
  role: ChatParticipantRole,
) {
  const response = await chatRequest<{ participants: ChatPerson[] }>(
    chatPath(chatId, `/participants/${encodeURIComponent(userId)}`),
    {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    },
  )
  return response.participants
}

// El servidor comprueba quién puede retirar a otra persona o abandonar el grupo.
export async function removeChatParticipant(chatId: string, userId: string) {
  await chatRequest<void>(
    chatPath(chatId, `/participants/${encodeURIComponent(userId)}`),
    { method: 'DELETE' },
  )
}

// La búsqueda, las etiquetas y el cursor viajan como parámetros de lectura, sin modificar el chat.
export async function getMessages(
  chatId: string,
  input: {
    limit?: number
    before?: string
    beforeId?: string
    query?: string
    tag?: MessageTag
  } = {},
) {
  const query = new URLSearchParams()
  query.set('limit', String(input.limit ?? 30))
  if (input.before) query.set('before', input.before)
  if (input.beforeId) query.set('beforeId', input.beforeId)
  if (input.query?.trim()) query.set('q', input.query.trim())
  if (input.tag) query.set('tag', input.tag)
  return chatRequest<MessagePage>(
    `${chatPath(chatId, '/messages')}?${query.toString()}`,
  )
}

// Actualizamos la entrega de mensajes concretos sin recargar todo el historial.
export async function getMessageDeliveryStatuses(
  chatId: string,
  messageIds: string[],
) {
  const response = await chatRequest<{
    statuses: Array<{
      messageId: string
      status: Exclude<MessageDeliveryStatus, 'sending'>
    }>
  }>(chatPath(chatId, '/messages/delivery-statuses'), {
    method: 'POST',
    body: JSON.stringify({ messageIds }),
  })
  return response.statuses
}

// Texto, archivo y etiquetas se envían juntos para crear un único mensaje.
export async function sendMessage(
  chatId: string,
  input: {
    content?: string
    type?: Extract<MessageType, 'text' | 'image' | 'file'>
    fileUrl?: string
    fileName?: string
    fileSize?: number
    tags?: MessageTag[]
  },
) {
  return chatRequest<{ message: Omit<ChatMessage, 'sender' | 'poll'> }>(
    chatPath(chatId, '/messages'),
    { method: 'POST', body: JSON.stringify(input) },
  )
}

// La edición apunta al mensaje original y conserva la conversación a la que pertenece.
export async function updateMessage(
  chatId: string,
  messageId: string,
  input: { content?: string; tags?: MessageTag[] },
) {
  return chatRequest<{ message: Omit<ChatMessage, 'sender' | 'poll'> }>(
    chatPath(chatId, `/messages/${encodeURIComponent(messageId)}`),
    { method: 'PATCH', body: JSON.stringify(input) },
  )
}

// Retirar un mensaje requiere una respuesta correcta del servidor antes de actualizar la vista.
export async function deleteMessage(chatId: string, messageId: string) {
  await chatRequest<void>(
    chatPath(chatId, `/messages/${encodeURIComponent(messageId)}`),
    { method: 'DELETE' },
  )
}

// Marcar como leído también puede actualizar las notificaciones asociadas al chat.
export async function markChatRead(chatId: string) {
  return chatRequest<{
    readAt: string
    unreadCount: 0
    notificationsRead: number
  }>(chatPath(chatId, '/read'), { method: 'POST' })
}

// Las tareas de colaboración pertenecen a una conversación, no al calendario personal.
export async function getChatTasks(chatId: string) {
  const response = await chatRequest<{ tasks: ChatTask[] }>(
    chatPath(chatId, '/tasks'),
  )
  return response.tasks
}

// Enviamos la tarea con su responsable, prioridad y fecha cuando están disponibles.
export async function createChatTask(
  chatId: string,
  input: {
    assignedToId?: string
    title: string
    description?: string | null
    dueDate?: string | null
    priority?: TaskPriority
  },
) {
  return chatRequest<{ task: ChatTask }>(chatPath(chatId, '/tasks'), {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

// El servidor recibe un cambio parcial para no sobrescribir campos que el formulario no editó.
export async function updateChatTask(
  chatId: string,
  taskId: string,
  input: Partial<{
    assignedToId: string
    title: string
    description: string | null
    dueDate: string | null
    priority: TaskPriority
    status: TaskStatus
  }>,
) {
  return chatRequest<{ task: ChatTask }>(
    chatPath(chatId, `/tasks/${encodeURIComponent(taskId)}`),
    { method: 'PATCH', body: JSON.stringify(input) },
  )
}

// La eliminación mantiene explícitos tanto el chat como la tarea afectados.
export async function deleteChatTask(chatId: string, taskId: string) {
  await chatRequest<void>(
    chatPath(chatId, `/tasks/${encodeURIComponent(taskId)}`),
    { method: 'DELETE' },
  )
}

// La encuesta se crea con sus opciones y la regla de selección simple o múltiple.
export async function createChatPoll(
  chatId: string,
  input: { question: string; options: string[]; allowMultiple?: boolean },
) {
  const response = await chatRequest<{ poll: ChatPoll }>(
    chatPath(chatId, '/polls'),
    { method: 'POST', body: JSON.stringify(input) },
  )
  return response.poll
}

// Consultamos los resultados actuales antes de reemplazar la tarjeta de la encuesta.
export async function getPoll(pollId: string) {
  const response = await chatRequest<{ poll: ChatPoll }>(
    `/polls/${encodeURIComponent(pollId)}`,
  )
  return response.poll
}

// El voto contiene los identificadores de opción, que la API comprueba contra la encuesta.
export async function votePoll(pollId: string, optionIds: string[]) {
  const response = await chatRequest<{ poll: ChatPoll }>(
    `/polls/${encodeURIComponent(pollId)}/votes`,
    { method: 'POST', body: JSON.stringify({ optionIds }) },
  )
  return response.poll
}

// Retirar el voto devuelve el estado actualizado de la encuesta.
export async function removePollVote(pollId: string) {
  const response = await chatRequest<{ poll: ChatPoll }>(
    `/polls/${encodeURIComponent(pollId)}/votes`,
    { method: 'DELETE' },
  )
  return response.poll
}

// Recuperamos el código personal vigente en lugar de generar uno nuevo al abrir el panel.
export async function getCurrentQrCode() {
  return chatRequest<{ qrCode: PersonalQrCode | null }>('/qr-codes/current')
}

// La API genera un código temporal; la web sólo muestra el resultado.
export async function createPersonalQrCode() {
  return chatRequest<{ qrCode: PersonalQrCode }>('/qr-codes/personal', {
    method: 'POST',
  })
}

// Invalidar el código impide que siga utilizándose para nuevas conexiones.
export async function invalidateCurrentQrCode() {
  await chatRequest<void>('/qr-codes/current', { method: 'DELETE' })
}

// El código se normaliza antes de pedir al servidor que lo canjee y abra el chat.
export async function redeemQrCode(code: string) {
  return chatRequest<{
    chatId: string
    created: boolean
    redemptionRepeated: boolean
  }>('/qr-codes/redeem', {
    method: 'POST',
    body: JSON.stringify({ code: code.trim().toUpperCase() }),
  })
}

// FormData permite enviar los bytes del adjunto sin convertirlos a JSON.
export async function uploadChatFile(file: File) {
  const data = new FormData()
  data.set('file', file)
  const response = await chatRequest<{ file: UploadedFile }>('/uploads/files', {
    method: 'POST',
    body: data,
  })
  return response.file
}

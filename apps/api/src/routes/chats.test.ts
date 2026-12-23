// Las cuentas y agentes separados permiten recorrer grupos, lectura, tareas, encuestas y
// códigos sin compartir sesiones por accidente.

import { randomUUID } from 'node:crypto'
import { and, count, eq, inArray, isNull } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { closeDatabaseConnection, db } from '../db/client.js'
import {
  chatParticipants,
  connections,
  messages,
  notifications,
  qrCodes,
  users,
} from '../db/schema.js'

// Cada caso recibe credenciales sintéticas con identificadores únicos para no chocar con
// cuentas de otra ejecución.
function testAccount(label: string) {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
  return {
    email: `${label}-${suffix}@konea.test`,
    password: 'CampusSeguro2026!',
    username: `${label}_${suffix}`,
    displayName: `${label} ${suffix}`,
  }
}

describe.sequential('chat, collaboration and QR API', () => {
  const app = createApp()
  const firstAgent = request.agent(app)
  const secondAgent = request.agent(app)
  const thirdAgent = request.agent(app)
  const firstAccount = testAccount('chatone')
  const secondAccount = testAccount('chattwo')
  const thirdAccount = testAccount('chatthree')
  const createdEmails = [
    firstAccount.email,
    secondAccount.email,
    thirdAccount.email,
  ]
  let firstUserId = ''
  let secondUserId = ''
  let thirdUserId = ''
  let directChatId = ''
  let groupChatId = ''

  // Registramos cuentas de prueba con sesiones independientes antes de recorrer las rutas.
  beforeAll(async () => {
    const [first, second, third] = await Promise.all([
      firstAgent.post('/api/v1/auth/register').send(firstAccount),
      secondAgent.post('/api/v1/auth/register').send(secondAccount),
      thirdAgent.post('/api/v1/auth/register').send(thirdAccount),
    ])
    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(third.status).toBe(201)
    firstUserId = first.body.user.id
    secondUserId = second.body.user.id
    thirdUserId = third.body.user.id
    const pairs = [
      [firstUserId, secondUserId].sort(),
      [firstUserId, thirdUserId].sort(),
    ].map(([userOneId, userTwoId]) => {
      if (!userOneId || !userTwoId) throw new Error('Invalid test connection')
      return { userOneId, userTwoId }
    })
    await db.insert(connections).values(pairs)
  })

  // Retiramos las cuentas creadas por la suite y cerramos su pool de conexiones.
  afterAll(async () => {
    await db.delete(users).where(inArray(users.email, createdEmails))
    await closeDatabaseConnection()
  })

  // El acceso requiere sesión y la pareja debe reutilizar un único chat directo.
  it('protects chat routes and creates one idempotent direct chat', async () => {
    await request(app).get('/api/v1/chats').expect(401)
    await firstAgent
      .post('/api/v1/chats/direct')
      .send({ userId: firstUserId })
      .expect(400)

    const created = await firstAgent
      .post('/api/v1/chats/direct')
      .send({ userId: secondUserId })
    expect(created.status).toBe(201)
    expect(created.body.created).toBe(true)
    directChatId = created.body.chat.id
    expect(created.body.chat.participants).toHaveLength(2)

    const repeated = await secondAgent
      .post('/api/v1/chats/direct')
      .send({ userId: firstUserId })
    expect(repeated.status).toBe(200)
    expect(repeated.body.created).toBe(false)
    expect(repeated.body.chat.id).toBe(directChatId)

    const denied = await thirdAgent.get(`/api/v1/chats/${directChatId}`)
    expect(denied.status).toBe(403)
    expect(denied.body.error.code).toBe('CHAT_ACCESS_DENIED')
  })

  // Recorremos la gestión del grupo comprobando los roles en el servidor.
  it('creates and manages a group with server-side role checks', async () => {
    const withoutInvitees = await firstAgent
      .post('/api/v1/chats/groups')
      .send({ name: 'Grupo vacío', participantIds: [] })
    expect(withoutInvitees.status).toBe(400)
    expect(withoutInvitees.body.error.code).toBe('VALIDATION_ERROR')

    const onlyOwner = await firstAgent
      .post('/api/v1/chats/groups')
      .send({ name: 'Grupo individual', participantIds: [firstUserId] })
    expect(onlyOwner.status).toBe(400)
    expect(onlyOwner.body.error.code).toBe('GROUP_PARTICIPANT_REQUIRED')

    const created = await firstAgent.post('/api/v1/chats/groups').send({
      name: 'Proyecto Capstone',
      participantIds: [secondUserId, secondUserId],
    })
    expect(created.status).toBe(201)
    groupChatId = created.body.chat.id
    expect(created.body.chat.type).toBe('group')
    expect(created.body.chat.participants).toHaveLength(2)

    const previousHistory = await firstAgent
      .post(`/api/v1/chats/${groupChatId}/messages`)
      .send({ content: 'Mensaje privado anterior al ingreso' })
    expect(previousHistory.status).toBe(201)

    const forbidden = await secondAgent
      .post(`/api/v1/chats/${groupChatId}/participants`)
      .send({ userId: thirdUserId })
    expect(forbidden.status).toBe(403)

    const added = await firstAgent
      .post(`/api/v1/chats/${groupChatId}/participants`)
      .send({ userId: thirdUserId, role: 'member' })
    expect(added.status).toBe(201)
    expect(added.body.participants).toHaveLength(3)

    const hiddenHistory = await thirdAgent.get(
      `/api/v1/chats/${groupChatId}/messages?q=anterior`,
    )
    expect(hiddenHistory.status).toBe(200)
    expect(hiddenHistory.body.messages).toHaveLength(0)

    const hiddenReport = await thirdAgent.post('/api/v1/reports').send({
      resourceType: 'message',
      resourceId: previousHistory.body.message.id,
      reason: 'Mensaje anterior no visible',
    })
    expect(hiddenReport.status).toBe(404)
    expect(hiddenReport.body.error.code).toBe('REPORT_RESOURCE_NOT_FOUND')

    const thirdChatList = await thirdAgent.get('/api/v1/chats')
    const groupForNewMember = thirdChatList.body.chats.find(
      (chat: { id: string }) => chat.id === groupChatId,
    )
    expect(groupForNewMember.lastMessage).toBeNull()
    expect(groupForNewMember.unreadCount).toBe(0)

    const ownerHistory = await firstAgent.get(
      `/api/v1/chats/${groupChatId}/messages?q=anterior`,
    )
    expect(ownerHistory.body.messages).toHaveLength(1)

    const ownerDemotion = await firstAgent
      .post(`/api/v1/chats/${groupChatId}/participants`)
      .send({ userId: firstUserId, role: 'member' })
    expect(ownerDemotion.status).toBe(409)
    expect(ownerDemotion.body.error.code).toBe('OWNER_ROLE_IMMUTABLE')

    const duplicateParticipant = await firstAgent
      .post(`/api/v1/chats/${groupChatId}/participants`)
      .send({ userId: secondUserId, role: 'admin' })
    expect(duplicateParticipant.status).toBe(409)
    expect(duplicateParticipant.body.error.code).toBe(
      'PARTICIPANT_ALREADY_ACTIVE',
    )

    const edited = await firstAgent
      .patch(`/api/v1/chats/${groupChatId}`)
      .send({ name: 'Capstone Konea' })
    expect(edited.status).toBe(200)
    expect(edited.body.chat.name).toBe('Capstone Konea')

    const transferred = await firstAgent
      .patch(`/api/v1/chats/${groupChatId}/participants/${secondUserId}`)
      .send({ role: 'owner' })
    expect(transferred.status).toBe(200)
    expect(
      transferred.body.participants.find(
        (participant: { id: string }) => participant.id === secondUserId,
      ).role,
    ).toBe('owner')

    const restored = await secondAgent
      .patch(`/api/v1/chats/${groupChatId}/participants/${firstUserId}`)
      .send({ role: 'owner' })
    expect(restored.status).toBe(200)
    expect(
      restored.body.participants.find(
        (participant: { id: string }) => participant.id === firstUserId,
      ).role,
    ).toBe('owner')

    await firstAgent
      .patch(`/api/v1/chats/${groupChatId}/participants/${secondUserId}`)
      .send({ role: 'member' })
      .expect(200)
  })

  // Los mensajes y adjuntos deben poder encontrarse con sus etiquetas y actualizar los no
  // leídos.
  it('sends searchable tagged/file messages and tracks unread state', async () => {
    const sent = await firstAgent
      .post(`/api/v1/chats/${directChatId}/messages`)
      .send({
        content: 'Revisemos la arquitectura del proyecto',
        tags: ['important', 'question', 'important'],
      })
    expect(sent.status).toBe(201)
    expect(sent.body.message.tags).toEqual(['important', 'question'])
    expect(sent.body.message.deliveryStatus).toBe('sent')

    const sentState = await firstAgent.get(
      `/api/v1/chats/${directChatId}/messages?q=arquitectura`,
    )
    expect(sentState.body.messages[0].deliveryStatus).toBe('sent')

    const unread = await secondAgent.get('/api/v1/chats/unread-count')
    expect(unread.status).toBe(200)
    expect(unread.body.unreadCount).toBeGreaterThanOrEqual(1)

    const deliveredState = await firstAgent.get(
      `/api/v1/chats/${directChatId}/messages?q=arquitectura`,
    )
    expect(deliveredState.body.messages[0].deliveryStatus).toBe('delivered')

    const search = await secondAgent.get(
      `/api/v1/chats/${directChatId}/messages?q=arquitectura&tag=important`,
    )
    expect(search.status).toBe(200)
    expect(search.body.messages).toHaveLength(1)
    expect(search.body.messages[0].sender.id).toBe(firstUserId)

    const file = await secondAgent
      .post(`/api/v1/chats/${directChatId}/messages`)
      .send({
        type: 'file',
        content: 'Documento del proyecto',
        fileUrl: 'https://files.konea.test/capstone.pdf',
        fileName: 'capstone.pdf',
        fileSize: 42_000,
        tags: ['resources'],
      })
    expect(file.status).toBe(201)
    expect(file.body.message.type).toBe('file')

    const longMessage = await firstAgent
      .post(`/api/v1/chats/${directChatId}/messages`)
      .send({ content: 'x'.repeat(4_000) })
    expect(longMessage.status).toBe(201)
    const [longMessageNotification] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.resourceId, longMessage.body.message.id))
      .limit(1)
    expect(longMessageNotification?.body.length).toBeLessThanOrEqual(500)

    const partialRead = await secondAgent
      .post(`/api/v1/chats/${directChatId}/read`)
      .send({ lastVisibleMessageId: sent.body.message.id })
    expect(partialRead.status).toBe(200)
    expect(partialRead.body.lastVisibleMessageId).toBe(sent.body.message.id)
    expect(partialRead.body.unreadCount).toBeGreaterThanOrEqual(1)

    const [laterNotification] = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, secondUserId),
          eq(notifications.resourceId, longMessage.body.message.id),
        ),
      )
      .limit(1)
    expect(laterNotification?.readAt).toBeNull()

    const read = await secondAgent.post(`/api/v1/chats/${directChatId}/read`)
    expect(read.status).toBe(200)
    expect(read.body.lastVisibleMessageId).toBe(longMessage.body.message.id)
    expect(read.body.unreadCount).toBe(0)
    expect(read.body.notificationsRead).toBeGreaterThan(0)
    const chat = await secondAgent.get(`/api/v1/chats/${directChatId}`)
    expect(chat.body.chat.unreadCount).toBe(0)

    const readState = await firstAgent.get(
      `/api/v1/chats/${directChatId}/messages?q=arquitectura`,
    )
    expect(readState.body.messages[0].deliveryStatus).toBe('read')

    const refreshedStatuses = await firstAgent
      .post(`/api/v1/chats/${directChatId}/messages/delivery-statuses`)
      .send({ messageIds: [sent.body.message.id] })
    expect(refreshedStatuses.status).toBe(200)
    expect(refreshedStatuses.body.statuses).toEqual([
      { messageId: sent.body.message.id, status: 'read' },
    ])
    await thirdAgent
      .post(`/api/v1/chats/${directChatId}/messages/delivery-statuses`)
      .send({ messageIds: [sent.body.message.id] })
      .expect(403)

    const notificationRows = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, secondUserId),
          eq(notifications.resourceId, sent.body.message.id),
        ),
      )
    expect(notificationRows).toHaveLength(1)
    expect(notificationRows[0]?.readAt).toBeTruthy()
  })

  // El cursor del historial no debe permitir que una cuenta ajena lea los mensajes.
  it('paginates messages without exposing them to outsiders', async () => {
    for (const number of [1, 2, 3]) {
      await firstAgent
        .post(`/api/v1/chats/${directChatId}/messages`)
        .send({ content: `Mensaje paginado ${number}` })
        .expect(201)
    }
    const firstPage = await secondAgent.get(
      `/api/v1/chats/${directChatId}/messages?limit=2`,
    )
    expect(firstPage.status).toBe(200)
    expect(firstPage.body.messages).toHaveLength(2)
    expect(firstPage.body.pageInfo.hasMore).toBe(true)
    expect(firstPage.body.pageInfo.nextBefore).toBeTruthy()
    expect(firstPage.body.pageInfo.nextBeforeId).toBeTruthy()

    const secondPage = await secondAgent.get(
      `/api/v1/chats/${directChatId}/messages?limit=2&before=${encodeURIComponent(firstPage.body.pageInfo.nextBefore)}&beforeId=${firstPage.body.pageInfo.nextBeforeId}`,
    )
    expect(secondPage.status).toBe(200)
    expect(secondPage.body.messages.length).toBeGreaterThan(0)
    const firstPageIds = new Set(
      firstPage.body.messages.map((message: { id: string }) => message.id),
    )
    expect(
      secondPage.body.messages.every(
        (message: { id: string }) => !firstPageIds.has(message.id),
      ),
    ).toBe(true)

    await thirdAgent.get(`/api/v1/chats/${directChatId}/messages`).expect(403)
  })

  // El estado del grupo debe reflejar los recibos de todos sus destinatarios.
  it('aggregates delivery and read receipts across every group recipient', async () => {
    const content = `Recibos grupales ${randomUUID()}`
    const sent = await firstAgent
      .post(`/api/v1/chats/${groupChatId}/messages`)
      .send({ content })
    expect(sent.status).toBe(201)

    await secondAgent.get('/api/v1/chats/unread-count').expect(200)
    const partiallyDelivered = await firstAgent.get(
      `/api/v1/chats/${groupChatId}/messages?q=${encodeURIComponent(content)}`,
    )
    expect(partiallyDelivered.body.messages[0].deliveryStatus).toBe('sent')

    await thirdAgent.get('/api/v1/chats/unread-count').expect(200)
    const delivered = await firstAgent.get(
      `/api/v1/chats/${groupChatId}/messages?q=${encodeURIComponent(content)}`,
    )
    expect(delivered.body.messages[0].deliveryStatus).toBe('delivered')

    await secondAgent.post(`/api/v1/chats/${groupChatId}/read`).expect(200)
    const partiallyRead = await firstAgent.get(
      `/api/v1/chats/${groupChatId}/messages?q=${encodeURIComponent(content)}`,
    )
    expect(partiallyRead.body.messages[0].deliveryStatus).toBe('delivered')

    await thirdAgent.post(`/api/v1/chats/${groupChatId}/read`).expect(200)
    const read = await firstAgent.get(
      `/api/v1/chats/${groupChatId}/messages?q=${encodeURIComponent(content)}`,
    )
    expect(read.body.messages[0].deliveryStatus).toBe('read')
  })

  // Las tareas compartidas deben mantener responsable y permisos del chat durante su recorrido.
  it('creates, assigns and protects chat tasks', async () => {
    const created = await firstAgent
      .post(`/api/v1/chats/${groupChatId}/tasks`)
      .send({
        assignedToId: secondUserId,
        title: 'Preparar demostración',
        priority: 'high',
        dueDate: '2026-09-01',
      })
    expect(created.status).toBe(201)
    const taskId = created.body.task.id

    const systemHistory = await firstAgent.get(
      `/api/v1/chats/${groupChatId}/messages?q=demostraci%C3%B3n`,
    )
    const systemMessage = systemHistory.body.messages.find(
      (message: { type: string }) => message.type === 'system',
    )
    expect(systemMessage).toBeDefined()
    await firstAgent
      .patch(`/api/v1/chats/${groupChatId}/messages/${systemMessage.id}`)
      .send({ content: 'Registro alterado' })
      .expect(403)
    const immutableDelete = await firstAgent.delete(
      `/api/v1/chats/${groupChatId}/messages/${systemMessage.id}`,
    )
    expect(immutableDelete.status).toBe(409)
    expect(immutableDelete.body.error.code).toBe('MESSAGE_IMMUTABLE')

    const forbiddenEdit = await secondAgent
      .patch(`/api/v1/chats/${groupChatId}/tasks/${taskId}`)
      .send({ title: 'Cambio no autorizado' })
    expect(forbiddenEdit.status).toBe(403)

    const completed = await secondAgent
      .patch(`/api/v1/chats/${groupChatId}/tasks/${taskId}`)
      .send({ status: 'completed' })
    expect(completed.status).toBe(200)
    expect(completed.body.task.status).toBe('completed')

    await thirdAgent
      .delete(`/api/v1/chats/${groupChatId}/tasks/${taskId}`)
      .expect(403)
    await firstAgent
      .delete(`/api/v1/chats/${groupChatId}/tasks/${taskId}`)
      .expect(204)

    const taskNotifications = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, secondUserId),
          eq(notifications.resourceId, taskId),
        ),
      )
    expect(taskNotifications).toHaveLength(1)
  })

  // Reemplazar una opción única debe dejar un solo voto válido, sin estados intermedios.
  it('creates polls and replaces a single-choice vote transactionally', async () => {
    const created = await firstAgent
      .post(`/api/v1/chats/${directChatId}/polls`)
      .send({
        question: '¿Qué tecnología usamos?',
        options: ['PostgreSQL', 'SQLite', 'MongoDB'],
        allowMultiple: false,
      })
    expect(created.status).toBe(201)
    const poll = created.body.poll
    expect(poll.options).toHaveLength(3)

    const firstVote = await secondAgent
      .post(`/api/v1/polls/${poll.id}/votes`)
      .send({ optionIds: [poll.options[0].id] })
    expect(firstVote.status).toBe(200)
    expect(firstVote.body.poll.voteCount).toBe(1)
    expect(firstVote.body.poll.options[0].votedByMe).toBe(true)

    const replacement = await secondAgent
      .post(`/api/v1/polls/${poll.id}/votes`)
      .send({ optionIds: [poll.options[1].id] })
    expect(replacement.status).toBe(200)
    expect(replacement.body.poll.voteCount).toBe(1)
    expect(replacement.body.poll.options[0].votedByMe).toBe(false)
    expect(replacement.body.poll.options[1].votedByMe).toBe(true)

    await thirdAgent.get(`/api/v1/polls/${poll.id}`).expect(403)
  })

  // La frontera de historial del grupo también debe cubrir detalle y votos de una encuesta.
  it('applies the group history boundary to poll details and every vote operation', async () => {
    const created = await firstAgent.post('/api/v1/chats/groups').send({
      name: 'Encuestas privadas anteriores',
      participantIds: [secondUserId],
    })
    expect(created.status).toBe(201)
    const chatId = created.body.chat.id
    const createdPoll = await firstAgent
      .post(`/api/v1/chats/${chatId}/polls`)
      .send({
        question: 'Encuesta anterior al ingreso',
        options: ['Primera', 'Segunda'],
        allowMultiple: false,
      })
    expect(createdPoll.status).toBe(201)
    const poll = createdPoll.body.poll
    // Fijamos la cronología sin esperas: A y B entran primero, luego aparece
    // la encuesta y más abajo C se incorpora mediante la API real.
    await db
      .update(chatParticipants)
      .set({ joinedAt: new Date(Date.now() - 120_000) })
      .where(eq(chatParticipants.chatId, chatId))
    await db
      .update(messages)
      .set({ createdAt: new Date(Date.now() - 60_000) })
      .where(eq(messages.id, poll.messageId))
    await firstAgent
      .post(`/api/v1/chats/${chatId}/participants`)
      .send({ userId: thirdUserId })
      .expect(201)

    const hiddenHistory = await thirdAgent.get(
      `/api/v1/chats/${chatId}/messages`,
    )
    expect(hiddenHistory.status).toBe(200)
    expect(hiddenHistory.body.messages).toHaveLength(0)
    for (const attempt of [
      () => thirdAgent.get(`/api/v1/polls/${poll.id}`),
      () =>
        thirdAgent
          .post(`/api/v1/polls/${poll.id}/votes`)
          .send({ optionIds: [poll.options[0].id] }),
      () => thirdAgent.delete(`/api/v1/polls/${poll.id}/votes`),
    ]) {
      const denied = await attempt()
      expect(denied.status).toBe(404)
      expect(denied.body.error.code).toBe('POLL_NOT_FOUND')
    }
    const visibleToOwner = await firstAgent.get(`/api/v1/polls/${poll.id}`)
    expect(visibleToOwner.status).toBe(200)
    const visibleToExistingMember = await secondAgent.get(
      `/api/v1/polls/${poll.id}`,
    )
    expect(visibleToExistingMember.status).toBe(200)
    const allowedVote = await secondAgent
      .post(`/api/v1/polls/${poll.id}/votes`)
      .send({ optionIds: [poll.options[0].id] })
    expect(allowedVote.status).toBe(200)
    expect(allowedVote.body.poll.voteCount).toBe(1)
  })

  // El código personal debe vencer y su canje no puede crear relaciones nuevas indefinidamente.
  it('generates short-lived, single-use personal QR codes', async () => {
    const generated = await thirdAgent.post('/api/v1/qr-codes/personal')
    expect(generated.status).toBe(201)
    expect(generated.body.qrCode.code).toMatch(/^[A-Z0-9]{6}$/)

    await thirdAgent
      .post('/api/v1/qr-codes/redeem')
      .send({ code: generated.body.qrCode.code })
      .expect(400)

    const redeemed = await firstAgent
      .post('/api/v1/qr-codes/redeem')
      .send({ code: generated.body.qrCode.code })
    expect([200, 201]).toContain(redeemed.status)
    expect(redeemed.body.redemptionRepeated).toBe(false)

    const repeated = await firstAgent
      .post('/api/v1/qr-codes/redeem')
      .send({ code: generated.body.qrCode.code })
    expect(repeated.status).toBe(200)
    expect(repeated.body).toMatchObject({
      chatId: redeemed.body.chatId,
      created: false,
      redemptionRepeated: true,
    })

    const alreadyUsed = await secondAgent
      .post('/api/v1/qr-codes/redeem')
      .send({ code: generated.body.qrCode.code })
    expect(alreadyUsed.status).toBe(409)
    const current = await thirdAgent.get('/api/v1/qr-codes/current')
    expect(current.body.qrCode).toBeNull()

    const concurrentCodes = await Promise.all([
      thirdAgent.post('/api/v1/qr-codes/personal'),
      thirdAgent.post('/api/v1/qr-codes/personal'),
    ])
    expect(concurrentCodes.every((response) => response.status === 201)).toBe(
      true,
    )
    const [activeCodes] = await db
      .select({ total: count() })
      .from(qrCodes)
      .where(and(eq(qrCodes.ownerId, thirdUserId), isNull(qrCodes.usedAt)))
    expect(Number(activeCodes?.total ?? 0)).toBe(1)
    await thirdAgent.delete('/api/v1/qr-codes/current').expect(204)
  })

  // Un canje consumido y revocado no debe recuperar una relación eliminada, aunque haya
  // reconexiones posteriores.
  it('never restores a revoked QR relationship, including after expiry or later reconnection', async () => {
    const ownerAccount = testAccount('qrowner')
    const redeemerAccount = testAccount('qrredeemer')
    createdEmails.push(ownerAccount.email, redeemerAccount.email)
    const owner = request.agent(app)
    const redeemer = request.agent(app)
    const registration = await Promise.all([
      owner.post('/api/v1/auth/register').send(ownerAccount),
      redeemer.post('/api/v1/auth/register').send(redeemerAccount),
    ])
    expect(registration.every((result) => result.status === 201)).toBe(true)
    const ownerId = registration[0]!.body.user.id
    const redeemerId = registration[1]!.body.user.id
    const generated = await owner.post('/api/v1/qr-codes/personal')
    expect(generated.status).toBe(201)
    const code = generated.body.qrCode.code
    const first = await redeemer.post('/api/v1/qr-codes/redeem').send({ code })
    expect(first.status).toBe(201)
    const chatId = first.body.chatId
    const beforeRetry = await owner.get(`/api/v1/chats/${chatId}/participants`)
    expect(beforeRetry.status).toBe(200)
    const repeated = await redeemer
      .post('/api/v1/qr-codes/redeem')
      .send({ code })
    expect(repeated.status).toBe(200)
    expect(repeated.body).toMatchObject({
      chatId,
      created: false,
      redemptionRepeated: true,
    })
    const afterRetry = await owner.get(`/api/v1/chats/${chatId}/participants`)
    expect(afterRetry.body.participants).toEqual(beforeRetry.body.participants)

    await db
      .update(qrCodes)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(qrCodes.code, code))
    await owner.delete(`/api/v1/users/${redeemerId}/connection`).expect(200)
    const denied = await redeemer.post('/api/v1/qr-codes/redeem').send({ code })
    expect(denied.status).toBe(409)
    await owner.get(`/api/v1/chats/${chatId}`).expect(403)
    await redeemer.get(`/api/v1/chats/${chatId}`).expect(403)
    const [connection] = await db
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.userOneId, [ownerId, redeemerId].sort()[0]!),
          eq(connections.userTwoId, [ownerId, redeemerId].sort()[1]!),
        ),
      )
    expect(connection).toBeUndefined()

    const fresh = await owner.post('/api/v1/qr-codes/personal')
    expect(fresh.status).toBe(201)
    await redeemer
      .post('/api/v1/qr-codes/redeem')
      .send({ code: fresh.body.qrCode.code })
      .expect(200)
    const staleAfterReconnection = await redeemer
      .post('/api/v1/qr-codes/redeem')
      .send({ code })
    expect(staleAfterReconnection.status).toBe(409)
    await owner.get(`/api/v1/chats/${chatId}`).expect(200)
  })

  // El vencimiento y una revocación deben mantenerse incluso ante reintentos simultáneos.
  it('rejects expired unused QR codes and keeps revocation final during a concurrent retry', async () => {
    const ownerAccount = testAccount('qrconcurrent')
    const redeemerAccount = testAccount('qrrepeat')
    createdEmails.push(ownerAccount.email, redeemerAccount.email)
    const owner = request.agent(app)
    const redeemer = request.agent(app)
    const registration = await Promise.all([
      owner.post('/api/v1/auth/register').send(ownerAccount),
      redeemer.post('/api/v1/auth/register').send(redeemerAccount),
    ])
    expect(registration.every((result) => result.status === 201)).toBe(true)
    const redeemerId = registration[1]!.body.user.id
    const expired = await owner.post('/api/v1/qr-codes/personal')
    expect(expired.status).toBe(201)
    await db
      .update(qrCodes)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(qrCodes.id, expired.body.qrCode.id))
    await redeemer
      .post('/api/v1/qr-codes/redeem')
      .send({ code: expired.body.qrCode.code })
      .expect(410)

    const fresh = await owner.post('/api/v1/qr-codes/personal')
    expect(fresh.status).toBe(201)
    const redemption = await redeemer
      .post('/api/v1/qr-codes/redeem')
      .send({ code: fresh.body.qrCode.code })
    expect(redemption.status).toBe(201)
    const concurrent = await Promise.all([
      owner.delete(`/api/v1/users/${redeemerId}/connection`),
      redeemer
        .post('/api/v1/qr-codes/redeem')
        .send({ code: fresh.body.qrCode.code }),
    ])
    expect(concurrent[0]!.status).toBe(200)
    expect([200, 409]).toContain(concurrent[1]!.status)
    await owner.get(`/api/v1/chats/${redemption.body.chatId}`).expect(403)
    await redeemer
      .post('/api/v1/qr-codes/redeem')
      .send({ code: fresh.body.qrCode.code })
      .expect(409)
  })

  // Salir del chat debe retirar el acceso al contenido reportado que dependía de esa
  // participación.
  it('revokes report access after a participant leaves a chat', async () => {
    const fileMessage = await firstAgent
      .post(`/api/v1/chats/${directChatId}/messages`)
      .send({
        type: 'file',
        content: 'Evidencia adjunta',
        fileUrl: 'https://files.konea.test/evidence.pdf',
        fileName: 'evidence.pdf',
        fileSize: 1_024,
      })
    expect(fileMessage.status).toBe(201)

    const evidenceReport = await secondAgent.post('/api/v1/reports').send({
      resourceType: 'message',
      resourceId: fileMessage.body.message.id,
      reason: 'Archivo para revisar',
    })
    expect(evidenceReport.status).toBe(201)
    expect(evidenceReport.body.report.resource).toMatchObject({
      fileUrl: 'https://files.konea.test/evidence.pdf',
      fileName: 'evidence.pdf',
      fileSize: 1_024,
    })

    await secondAgent
      .delete(`/api/v1/chats/${directChatId}/participants/${secondUserId}`)
      .expect(204)

    const report = await secondAgent.post('/api/v1/reports').send({
      resourceType: 'chat',
      resourceId: directChatId,
      reason: 'Chat ya no disponible',
    })
    expect(report.status).toBe(404)
    expect(report.body.error.code).toBe('REPORT_RESOURCE_NOT_FOUND')

    const restored = await secondAgent
      .post('/api/v1/chats/direct')
      .send({ userId: firstUserId })
    expect(restored.status).toBe(200)
    expect(restored.body.chat.id).toBe(directChatId)
    const restoredHistory = await secondAgent.get(
      `/api/v1/chats/${directChatId}/messages?q=Evidencia`,
    )
    expect(restoredHistory.body.messages).toHaveLength(1)
  })
})

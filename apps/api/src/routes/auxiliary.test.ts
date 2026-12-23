// Los recorridos integran archivos, avisos, calendario, KUCO y solicitudes usando cuentas de
// prueba con permisos distintos.

import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import cookieParser from 'cookie-parser'
import express, { type ErrorRequestHandler } from 'express'
import { eq, inArray, or } from 'drizzle-orm'
import request from 'supertest'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { closeDatabaseConnection, db } from '../db/client.js'
import {
  assistantMessages,
  chats,
  chatParticipants,
  notifications,
  posts,
  profiles,
  supportRequestEvents,
  supportRequests,
  tasks,
  users,
} from '../db/schema.js'
import { ApiError } from '../errors/api-error.js'
import { authRouter } from './auth.js'
import { auxiliaryRouter } from './auxiliary.js'
import { UPLOAD_DIRECTORY } from './uploads.js'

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

type TaskDraftPayload = {
  title: string
  description: string
  courseName: string | null
  dueAt: string | null
  priority: 'low' | 'medium' | 'high'
}

// Comparamos la fecha del borrador con el plazo del usuario por días de calendario, evitando
// depender de una hora exacta.
function expectDueInCalendarDays(
  dueAt: string | null,
  requestedAt: Date,
  days: number,
) {
  expect(dueAt).toEqual(expect.any(String))
  const actual = new Date(dueAt!)
  expect(Number.isNaN(actual.getTime())).toBe(false)
  const expected = new Date(requestedAt)
  expected.setDate(expected.getDate() + days)
  expect([actual.getFullYear(), actual.getMonth(), actual.getDate()]).toEqual([
    expected.getFullYear(),
    expected.getMonth(),
    expected.getDate(),
  ])
}

// La descripción debe resumir hechos de la actividad sin copiar el pedido conversacional del
// usuario.
function expectNaturalDescription(
  description: string,
  requiredTerms: RegExp,
  sourcePrompts: string[],
) {
  expect(description).toMatch(requiredTerms)
  expect(description.length).toBeLessThanOrEqual(240)
  expect(description).not.toMatch(/[\r\n]/u)
  for (const prompt of sourcePrompts) expect(description).not.toContain(prompt)
}

// El borrador debe conservar asignatura, tema y plazo del examen con un título y descripción
// útiles para el formulario.
function expectPolishedEnglishExamDraft(
  draft: TaskDraftPayload,
  requestedAt: Date,
) {
  expect(draft).toMatchObject({
    title: 'Estudiar el verbo to be',
    courseName: 'Inglés',
    priority: 'medium',
  })
  expectNaturalDescription(
    draft.description,
    /verbo to be.*examen|examen.*verbo to be/iu,
    [
      'Tengo un examen en 4 días.',
      'Es de Inglés y tengo que estudiar el verbo to be.',
    ],
  )
  expectDueInCalendarDays(draft.dueAt, requestedAt, 4)
}

// Montamos los módulos auxiliares con la autenticación de prueba y el mismo formato de errores
// que consumen los casos.
function createAuxiliaryTestApp() {
  const app = express()
  app.use(express.json({ limit: '1mb' }))
  app.use(cookieParser())
  app.use('/api/v1/auth', authRouter)
  app.use('/api/v1', auxiliaryRouter)

  const errorHandler: ErrorRequestHandler = (
    error,
    _request,
    response,
    _next,
  ) => {
    if (error instanceof ApiError) {
      response.status(error.status).json({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      })
      return
    }

    response.status(500).json({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred.',
      },
    })
  }

  app.use(errorHandler)
  return app
}

describe.sequential('auxiliary backend routes', () => {
  const app = createAuxiliaryTestApp()
  const studentAgent = request.agent(app)
  const moderatorAgent = request.agent(app)
  const studentAccount = testAccount('auxstudent')
  const moderatorAccount = testAccount('auxmoderator')
  const createdEmails = [studentAccount.email, moderatorAccount.email]
  const uploadedFiles: string[] = []
  let studentId = ''
  let moderatorId = ''
  let notificationId = ''
  let reportablePostId = ''

  // Registramos cuentas de prueba con sesiones independientes antes de recorrer las rutas.
  beforeAll(async () => {
    const studentRegistration = await studentAgent
      .post('/api/v1/auth/register')
      .send(studentAccount)
    const moderatorRegistration = await moderatorAgent
      .post('/api/v1/auth/register')
      .send(moderatorAccount)

    expect(studentRegistration.status).toBe(201)
    expect(moderatorRegistration.status).toBe(201)
    studentId = studentRegistration.body.user.id
    moderatorId = moderatorRegistration.body.user.id

    await db
      .update(users)
      .set({ role: 'moderator', updatedAt: new Date() })
      .where(eq(users.id, moderatorId))

    const [chat] = await db
      .insert(chats)
      .values({
        type: 'group',
        name: 'Planificación Capstone',
        createdById: studentId,
      })
      .returning({ id: chats.id })

    if (!chat) throw new Error('Test chat was not created')

    await db.insert(chatParticipants).values({
      chatId: chat.id,
      userId: studentId,
      role: 'owner',
    })

    await db.insert(tasks).values({
      chatId: chat.id,
      createdById: studentId,
      assignedToId: studentId,
      title: 'Preparar entrega Capstone',
      description: 'Revisar documentación y demostración.',
      dueDate: '2026-09-01',
      priority: 'high',
    })

    const [post] = await db
      .insert(posts)
      .values({
        authorId: moderatorId,
        content: 'Publicación disponible para probar el sistema de reportes.',
        moderationStatus: 'approved',
      })
      .returning({ id: posts.id })

    if (!post) throw new Error('Test post was not created')
    reportablePostId = post.id

    const [notification] = await db
      .insert(notifications)
      .values({
        userId: studentId,
        actorId: moderatorId,
        type: 'task',
        title: 'Nueva tarea',
        body: 'Tienes una tarea de Capstone pendiente.',
        resourceId: chat.id,
      })
      .returning({ id: notifications.id })

    if (!notification) throw new Error('Test notification was not created')
    notificationId = notification.id
  })

  // Descartamos los borradores que dejó el recorrido antes de empezar otra conversación de
  // prueba.
  afterEach(async () => {
    const response = await studentAgent.get('/api/v1/kuco/drafts')
    expect(response.status).toBe(200)

    for (const draft of response.body.drafts as Array<{ id: string }>) {
      await studentAgent.delete(`/api/v1/kuco/drafts/${draft.id}`).expect(200)
    }
  })

  // Retiramos las cuentas creadas por la suite y cerramos su pool de conexiones.
  afterAll(async () => {
    // Borrar al actor deja los avisos administrativos con autor nulo, por diseño.
    // Los retiramos antes para que la prueba no deje mensajes en la bandeja
    // de una cuenta administrativa que ya existía.
    if (studentId && moderatorId) {
      const testUserIds = [studentId, moderatorId]
      await db
        .delete(notifications)
        .where(
          or(
            inArray(notifications.userId, testUserIds),
            inArray(notifications.actorId, testUserIds),
          ),
        )
    }
    await db.delete(users).where(inArray(users.email, createdEmails))

    await Promise.all(
      uploadedFiles.map((fileName) =>
        rm(join(UPLOAD_DIRECTORY, fileName), { force: true }),
      ),
    )
    await closeDatabaseConnection()
  })

  // Las rutas complementarias también deben exigir la sesión del usuario.
  it('requires a session before using auxiliary resources', async () => {
    const notificationsResponse = await request(app).get(
      '/api/v1/notifications',
    )
    const kucoResponse = await request(app).get('/api/v1/kuco/messages')
    const uploadResponse = await request(app)
      .post('/api/v1/uploads/files')
      .attach('file', Buffer.from('not an image'), {
        filename: 'test.png',
        contentType: 'image/png',
      })

    expect(notificationsResponse.status).toBe(401)
    expect(kucoResponse.status).toBe(401)
    expect(uploadResponse.status).toBe(401)
  })

  // La carga y descarga deben respetar tamaño, tipo anunciado y firma real del archivo.
  it('stores and serves only size-limited files with valid MIME signatures', async () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('local-test-image'),
    ])
    const upload = await studentAgent
      .post('/api/v1/uploads/files')
      .attach('file', png, {
        filename: '../avatar.png',
        contentType: 'image/png',
      })

    expect(upload.status).toBe(201)
    expect(upload.body.file).toMatchObject({
      originalName: 'avatar.png',
      mimeType: 'image/png',
      size: png.length,
    })
    expect(upload.body.file.url).toMatch(
      /^\/api\/v1\/uploads\/files\/[0-9a-f-]+\.png$/,
    )
    uploadedFiles.push(upload.body.file.name)

    const download = await studentAgent.get(upload.body.file.url)
    expect(download.status).toBe(200)
    expect(download.headers['content-type']).toContain('image/png')
    expect(download.headers['x-content-type-options']).toBe('nosniff')
    expect(download.headers['cache-control']).toBe('private, no-store')

    const privateDownload = await moderatorAgent.get(upload.body.file.url)
    expect(privateDownload.status).toBe(404)
    expect(privateDownload.body.error.code).toBe('UPLOAD_NOT_FOUND')

    await db
      .update(profiles)
      .set({ avatarUrl: upload.body.file.url })
      .where(eq(profiles.userId, studentId))
    await moderatorAgent.get(upload.body.file.url).expect(200)

    const unsupported = await studentAgent
      .post('/api/v1/uploads/files')
      .attach('file', Buffer.from('plain text'), {
        filename: 'notes.txt',
        contentType: 'text/plain',
      })
    expect(unsupported.status).toBe(415)
    expect(unsupported.body.error.code).toBe('UNSUPPORTED_FILE_TYPE')

    const spoofed = await studentAgent
      .post('/api/v1/uploads/files')
      .attach('file', Buffer.from('not really a png'), {
        filename: 'spoofed.png',
        contentType: 'image/png',
      })
    expect(spoofed.status).toBe(415)
    expect(spoofed.body.error.code).toBe('FILE_SIGNATURE_MISMATCH')

    const oversized = await studentAgent
      .post('/api/v1/uploads/files')
      .attach('file', Buffer.alloc(5 * 1024 * 1024 + 1), {
        filename: 'large.pdf',
        contentType: 'application/pdf',
      })
    expect(oversized.status).toBe(413)
    expect(oversized.body.error.code).toBe('UPLOAD_TOO_LARGE')
  })

  // Recorremos la bandeja y las dos formas de marcar lectura sin salir de la cuenta actual.
  it('lists notifications with actor data and marks one or all as read', async () => {
    const list = await studentAgent.get('/api/v1/notifications')
    expect(list.status).toBe(200)
    expect(list.body.unreadCount).toBe(1)
    expect(list.body.notifications[0]).toMatchObject({
      id: notificationId,
      actor: {
        id: moderatorId,
        username: moderatorAccount.username,
        displayName: moderatorAccount.displayName,
      },
    })

    const count = await studentAgent.get('/api/v1/notifications/unread-count')
    expect(count.body).toEqual({ unreadCount: 1 })

    const forbidden = await moderatorAgent.patch(
      `/api/v1/notifications/${notificationId}/read`,
    )
    expect(forbidden.status).toBe(404)

    const marked = await studentAgent.patch(
      `/api/v1/notifications/${notificationId}/read`,
    )
    expect(marked.status).toBe(200)
    expect(marked.body.notification.id).toBe(notificationId)
    expect(marked.body.notification.readAt).toBeTruthy()

    await db.insert(notifications).values({
      userId: studentId,
      type: 'task',
      title: 'Recordatorio',
      body: 'Revisa tu próxima entrega.',
    })

    const markedAll = await studentAgent.post('/api/v1/notifications/read-all')
    expect(markedAll.body).toEqual({ updated: true, unreadCount: 0 })

    const emptyCount = await studentAgent.get(
      '/api/v1/notifications/unread-count',
    )
    expect(emptyCount.body).toEqual({ unreadCount: 0 })
  })

  // Importamos los eventos del feed y comprobamos que la URL privada no quede guardada como
  // contenido académico.
  it('synchronizes a private AVA calendar without persisting its URL', async () => {
    const calendarUrl =
      'https://campusvirtual.duoc.cl/webapps/calendar/calendarFeed/test_token/learn.ics'
    const calendar = `BEGIN:VCALENDAR\r
VERSION:2.0\r
BEGIN:VEVENT\r
UID:capstone-deadline@blackboard\r
DTSTART:20300901T160000Z\r
SUMMARY:Entrega final Capstone\r
CATEGORIES:Proyecto de Título\r
END:VEVENT\r
END:VCALENDAR\r
`
    const replacementCalendar = `BEGIN:VCALENDAR\r
VERSION:2.0\r
BEGIN:VEVENT\r
UID:capstone-presentation@blackboard\r
DTSTART:20300905T160000Z\r
SUMMARY:Presentación final Capstone\r
CATEGORIES:Proyecto de Título\r
END:VEVENT\r
END:VCALENDAR\r
`
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(calendar, {
          status: 200,
          headers: { 'Content-Type': 'text/calendar' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(replacementCalendar, {
          status: 200,
          headers: { 'Content-Type': 'text/calendar' },
        }),
      )

    try {
      const sync = await studentAgent.post('/api/v1/ava-calendar/sync').send({
        calendarUrl,
      })
      expect(sync.status).toBe(200)
      expect(sync.body).toMatchObject({
        importedCount: 1,
        upcomingCount: 1,
        events: [
          {
            title: 'Entrega final Capstone',
            courseName: 'Proyecto de Título',
          },
        ],
      })
      expect(JSON.stringify(sync.body)).not.toContain('calendarFeed')

      const stored = await studentAgent.get('/api/v1/ava-calendar')
      expect(stored.status).toBe(200)
      expect(stored.body.sync).toMatchObject({ lastEventCount: 1 })
      expect(stored.body.events).toHaveLength(1)

      const replacement = await studentAgent
        .post('/api/v1/ava-calendar/sync')
        .send({ calendarUrl })
      expect(replacement.status).toBe(200)
      expect(replacement.body.events).toEqual([
        expect.objectContaining({ title: 'Presentación final Capstone' }),
      ])

      const invalid = await studentAgent
        .post('/api/v1/ava-calendar/sync')
        .send({ calendarUrl: 'https://example.com/private.ics' })
      expect(invalid.status).toBe(400)
      expect(invalid.body.error.code).toBe('INVALID_AVA_CALENDAR_URL')
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      fetchMock.mockRestore()
    }
  })

  // Recorremos materias y pendientes personales usando sus rutas reales de creación y edición.
  it('manages personal subjects and academic tasks', async () => {
    const initial = await studentAgent.get('/api/v1/academic')
    expect(initial.status).toBe(200)
    expect(initial.body.courses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Proyecto de Título',
          source: 'ava',
        }),
      ]),
    )

    const courseCreation = await studentAgent
      .post('/api/v1/academic/courses')
      .send({
        name: 'Arquitectura de Software',
        code: 'ASY4131',
        section: '001D',
        term: 'Segundo semestre 2030',
      })
    expect(courseCreation.status).toBe(201)
    expect(courseCreation.body.course).toMatchObject({
      name: 'Arquitectura de Software',
      section: '001D',
      source: 'manual',
    })
    const courseId = courseCreation.body.course.id

    const duplicate = await studentAgent.post('/api/v1/academic/courses').send({
      name: '  ARQUITECTURA   DE SOFTWARE ',
    })
    expect(duplicate.status).toBe(409)

    const taskCreation = await studentAgent
      .post('/api/v1/academic/tasks')
      .send({
        courseId,
        title: 'Preparar diagrama de arquitectura',
        description: 'Completar los componentes antes de la revisión.',
        dueAt: '2030-09-03T18:00:00.000Z',
        priority: 'high',
      })
    expect(taskCreation.status).toBe(201)
    expect(taskCreation.body.task).toMatchObject({
      courseId,
      priority: 'high',
      status: 'pending',
    })
    const taskId = taskCreation.body.task.id

    const completed = await studentAgent
      .patch(`/api/v1/academic/tasks/${taskId}`)
      .send({ status: 'completed' })
    expect(completed.status).toBe(200)
    expect(completed.body.task.status).toBe('completed')

    const dashboard = await studentAgent.get('/api/v1/academic')
    expect(dashboard.body.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: taskId,
          title: 'Preparar diagrama de arquitectura',
          status: 'completed',
        }),
      ]),
    )
  })

  // El historial debe conservarse y la respuesta local debe reflejar los pendientes
  // disponibles.
  it('persists KUCO history and builds a local answer from assigned tasks', async () => {
    const reply = await studentAgent.post('/api/v1/kuco/messages').send({
      content: 'Organiza mis tareas pendientes',
    })

    expect(reply.status).toBe(201)
    expect(reply.body.openTaskCount).toBe(2)
    expect(reply.body.userMessage).toMatchObject({
      role: 'user',
      content: 'Organiza mis tareas pendientes',
    })
    expect(reply.body.assistantMessage.role).toBe('assistant')
    expect(reply.body.assistantMessage.content).toContain(
      'Preparar entrega Capstone',
    )

    const history = await studentAgent.get('/api/v1/kuco/messages')
    expect(history.status).toBe(200)
    expect(history.body.openTaskCount).toBe(2)
    expect(
      history.body.messages.map((message: { role: string }) => message.role),
    ).toEqual(['user', 'assistant'])

    const cleared = await studentAgent.delete('/api/v1/kuco/messages')
    expect(cleared.body).toEqual({ deletedCount: 2 })
    const emptyHistory = await studentAgent.get('/api/v1/kuco/messages')
    expect(emptyHistory.body.messages).toEqual([])
    expect(emptyHistory.body.openTaskCount).toBe(2)
  })

  // La sugerencia debe abrir un borrador editable y su confirmación solo puede crear un
  // pendiente.
  it('lets KUCO suggest and create an editable academic pending item once', async () => {
    const reply = await studentAgent.post('/api/v1/kuco/messages').send({
      content:
        'Tengo que realizar una guía de algoritmos matemáticos para la asignatura Fundamentos de Matemáticas.',
    })

    expect(reply.status).toBe(201)
    expect(reply.body.assistantMessage).toMatchObject({
      role: 'assistant',
      action: {
        type: 'create_task',
        label: 'Revisar y crear',
        draftId: expect.any(String),
        draftStatus: 'ready_for_review',
        draft: {
          priority: 'medium',
          courseName: 'Fundamentos de Matemáticas',
        },
        task: null,
      },
    })
    expect(reply.body.assistantMessage.content).toContain(
      'no realizar una entrega completa',
    )

    const draftId = reply.body.assistantMessage.action.draftId
    const savedDrafts = await studentAgent.get('/api/v1/kuco/drafts')
    expect(savedDrafts.status).toBe(200)
    expect(savedDrafts.body.drafts).toEqual([
      expect.objectContaining({
        id: draftId,
        kind: 'task',
        status: 'ready_for_review',
        payload: expect.objectContaining({
          courseName: 'Fundamentos de Matemáticas',
        }),
      }),
    ])

    const creation = await studentAgent.post('/api/v1/kuco/tasks').send({
      draftId,
      title: 'Guía de algoritmos matemáticos',
      description: 'Resolver y revisar la guía antes de la próxima clase.',
      courseName: 'Fundamentos de Matemáticas',
      dueAt: '2030-09-05T20:00:00.000Z',
      priority: 'high',
    })

    expect(creation.status).toBe(201)
    expect(creation.body.task).toMatchObject({
      title: 'Guía de algoritmos matemáticos',
      priority: 'high',
      status: 'pending',
    })
    expect(creation.body.action).toMatchObject({
      draftId,
      draftStatus: 'confirmed',
      task: { id: creation.body.task.id },
    })

    const duplicate = await studentAgent.post('/api/v1/kuco/tasks').send({
      draftId,
      title: 'No debe duplicarse',
      description: '',
      courseName: null,
      dueAt: null,
      priority: 'low',
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.error.code).toBe('KUCO_TASK_ALREADY_CREATED')

    const dashboard = await studentAgent.get('/api/v1/academic')
    expect(dashboard.body.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: creation.body.task.id,
          title: 'Guía de algoritmos matemáticos',
        }),
      ]),
    )

    const noActiveDrafts = await studentAgent.get('/api/v1/kuco/drafts')
    expect(noActiveDrafts.body.drafts).toEqual([])

    await studentAgent.delete('/api/v1/kuco/messages').expect(200)
  })

  // Pedir agendar una nueva tarea no debe terminar en una lista de pendientes existentes.
  it('treats an explicit request to schedule a new task as creation', async () => {
    const reply = await studentAgent.post('/api/v1/kuco/messages').send({
      content: 'Lo sé, pero me gustaría agendar una nueva tarea.',
    })

    expect(reply.status).toBe(201)
    expect(reply.body.assistantMessage).toMatchObject({
      role: 'assistant',
      action: {
        type: 'create_task',
        label: 'Revisar y crear',
        draftId: expect.any(String),
        draftStatus: 'ready_for_review',
        draft: {
          title: 'Nueva tarea académica',
          priority: 'medium',
        },
        task: null,
      },
    })
    expect(reply.body.assistantMessage.content).toContain('Próximas tareas')

    const draftId = reply.body.assistantMessage.action.draftId
    const cancellation = await studentAgent.delete(
      `/api/v1/kuco/drafts/${draftId}`,
    )
    expect(cancellation.status).toBe(200)
    expect(cancellation.body.draft).toMatchObject({
      id: draftId,
      status: 'cancelled',
    })

    const noActiveDrafts = await studentAgent.get('/api/v1/kuco/drafts')
    expect(noActiveDrafts.body.drafts).toEqual([])

    await studentAgent.delete('/api/v1/kuco/messages').expect(200)
  })

  // Limpiar la conversación no debe duplicar ni confirmar de nuevo un borrador que ya existe.
  it('keeps one KUCO task draft after clearing history and confirms it only once', async () => {
    await studentAgent.delete('/api/v1/kuco/messages').expect(200)

    const requestedAt = new Date()
    const firstReply = await studentAgent.post('/api/v1/kuco/messages').send({
      content: 'Tengo un examen en 4 días.',
    })
    expect(firstReply.status).toBe(201)
    expect(firstReply.body.assistantMessage.action).toBeNull()

    const secondReply = await studentAgent.post('/api/v1/kuco/messages').send({
      content: 'Es de Inglés y tengo que estudiar el verbo to be.',
    })
    expect(secondReply.status).toBe(201)
    expect(secondReply.body.assistantMessage.action).toMatchObject({
      type: 'create_task',
      label: 'Revisar y crear',
      draftId: expect.any(String),
      draftStatus: 'ready_for_review',
      draft: {
        courseName: 'Inglés',
        priority: 'medium',
      },
      task: null,
    })
    expectPolishedEnglishExamDraft(
      secondReply.body.assistantMessage.action.draft,
      requestedAt,
    )

    const draftId = secondReply.body.assistantMessage.action.draftId
    const finalReply = await studentAgent.post('/api/v1/kuco/messages').send({
      content: 'Sí por favor, me gustaría guardarlo como tarea.',
    })
    expect(finalReply.status).toBe(201)
    expect(finalReply.body.assistantMessage).toMatchObject({
      action: {
        type: 'create_task',
        label: 'Revisar y crear',
        draftId,
        draftStatus: 'ready_for_review',
        draft: {
          courseName: 'Inglés',
          priority: 'medium',
        },
        task: null,
      },
    })
    expectPolishedEnglishExamDraft(
      finalReply.body.assistantMessage.action.draft,
      requestedAt,
    )
    expect(finalReply.body.assistantMessage.content).toContain(
      'El borrador quedó guardado',
    )
    expect(finalReply.body.assistantMessage.content).toContain(
      'todavía no se ha creado',
    )

    const beforeClear = await studentAgent.get('/api/v1/kuco/drafts')
    expect(beforeClear.status).toBe(200)
    expect(beforeClear.body.drafts).toEqual([
      expect.objectContaining({
        id: draftId,
        kind: 'task',
        status: 'ready_for_review',
        payload: expect.objectContaining({ courseName: 'Inglés' }),
      }),
    ])

    const cleared = await studentAgent.delete('/api/v1/kuco/messages')
    expect(cleared.status).toBe(200)
    expect(cleared.body.deletedCount).toBe(6)
    const emptyHistory = await studentAgent.get('/api/v1/kuco/messages')
    expect(emptyHistory.body.messages).toEqual([])

    const afterClear = await studentAgent.get('/api/v1/kuco/drafts')
    expect(afterClear.status).toBe(200)
    expect(afterClear.body.drafts).toEqual([
      expect.objectContaining({
        id: draftId,
        status: 'ready_for_review',
        sourceMessageId: null,
      }),
    ])

    const creation = await studentAgent.post('/api/v1/kuco/tasks').send({
      draftId,
      title: 'Estudiar verbo to be para examen de Inglés',
      description: 'Repasar el verbo to be antes del examen.',
      courseName: 'Inglés',
      dueAt: null,
      priority: 'medium',
    })
    expect(creation.status).toBe(201)
    expect(creation.body.task).toMatchObject({
      title: 'Estudiar verbo to be para examen de Inglés',
      priority: 'medium',
      status: 'pending',
    })
    expect(creation.body.action).toMatchObject({
      draftId,
      draftStatus: 'confirmed',
      task: { id: creation.body.task.id },
    })

    const duplicate = await studentAgent.post('/api/v1/kuco/tasks').send({
      draftId,
      title: 'No debe duplicarse',
      description: null,
      courseName: null,
      dueAt: null,
      priority: 'low',
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.error.code).toBe('KUCO_TASK_ALREADY_CREATED')

    const dashboard = await studentAgent.get('/api/v1/academic')
    expect(
      dashboard.body.tasks.filter(
        (task: { title: string }) =>
          task.title === 'Estudiar verbo to be para examen de Inglés',
      ),
    ).toHaveLength(1)

    const noActiveDrafts = await studentAgent.get('/api/v1/kuco/drafts')
    expect(noActiveDrafts.body.drafts).toEqual([])
  })

  // Los hechos del historial antiguo deben permitir reconstruir un borrador que todavía
  // necesite revisión.
  it('recovers a reviewable task draft from legacy user facts when no active draft exists', async () => {
    await studentAgent.delete('/api/v1/kuco/messages').expect(200)

    const baseTime = Date.now() - 10_000
    await db.insert(assistantMessages).values([
      {
        userId: studentId,
        role: 'user',
        content: 'Tengo un examen en 4 días.',
        createdAt: new Date(baseTime),
      },
      {
        userId: studentId,
        role: 'assistant',
        content: 'Cuéntame la asignatura y qué necesitas estudiar.',
        action: null,
        createdAt: new Date(baseTime + 1),
      },
      {
        userId: studentId,
        role: 'user',
        content: 'Es de Inglés y tengo que estudiar el verbo to be.',
        createdAt: new Date(baseTime + 2),
      },
      {
        userId: studentId,
        role: 'assistant',
        content:
          '¿Quieres que prepare nuevamente una sugerencia para un examen de Historia?',
        action: null,
        createdAt: new Date(baseTime + 3),
      },
    ])

    const noDraftsBeforeReview = await studentAgent.get('/api/v1/kuco/drafts')
    expect(noDraftsBeforeReview.status).toBe(200)
    expect(noDraftsBeforeReview.body.drafts).toEqual([])

    const reply = await studentAgent.post('/api/v1/kuco/messages').send({
      content: 'bien, me gustaría revisar el borrador',
    })

    expect(reply.status).toBe(201)
    expect(reply.body.assistantMessage).toMatchObject({
      action: {
        type: 'create_task',
        label: 'Revisar y crear',
        draftId: expect.any(String),
        draftStatus: 'ready_for_review',
        draft: {
          courseName: 'Inglés',
          priority: 'medium',
        },
        task: null,
      },
    })
    expect(reply.body.assistantMessage.content).toContain(
      'El borrador quedó guardado',
    )

    const action = reply.body.assistantMessage.action
    expectPolishedEnglishExamDraft(action.draft, new Date())
    expect(JSON.stringify(action.draft)).toContain('Inglés')
    expect(JSON.stringify(action.draft)).toContain('verbo to be')
    expect(JSON.stringify(action.draft)).not.toContain('Historia')

    const savedDrafts = await studentAgent.get('/api/v1/kuco/drafts')
    expect(savedDrafts.status).toBe(200)
    expect(savedDrafts.body.drafts).toEqual([
      expect.objectContaining({
        id: action.draftId,
        kind: 'task',
        status: 'ready_for_review',
        payload: action.draft,
      }),
    ])

    const history = await studentAgent.get('/api/v1/kuco/messages')
    expect(history.status).toBe(200)
    expect(history.body.messages.at(-1)).toMatchObject({
      role: 'assistant',
      action: {
        type: 'create_task',
        draftId: action.draftId,
        draftStatus: 'ready_for_review',
      },
    })
  })

  // La nueva tarea debe tomar su materia y plazo del contexto actual, con una descripción
  // resumida.
  it('builds a concise draft for a different course and relative deadline', async () => {
    await studentAgent.delete('/api/v1/kuco/messages').expect(200)

    const content =
      'Tengo que preparar una presentación sobre seguridad informática para la asignatura Ciberseguridad en 2 días.'
    const requestedAt = new Date()
    const reply = await studentAgent
      .post('/api/v1/kuco/messages')
      .send({ content })

    expect(reply.status).toBe(201)
    expect(reply.body.assistantMessage.action).toMatchObject({
      type: 'create_task',
      draftId: expect.any(String),
      draftStatus: 'ready_for_review',
      draft: {
        courseName: 'Ciberseguridad',
        priority: 'medium',
      },
      task: null,
    })

    const draft = reply.body.assistantMessage.action.draft as TaskDraftPayload
    expect(draft.title).toMatch(
      /^Preparar (?:una )?presentación sobre seguridad informática$/u,
    )
    expectNaturalDescription(
      draft.description,
      /presentación.*seguridad informática/iu,
      [content],
    )
    expectDueInCalendarDays(draft.dueAt, requestedAt, 2)
  })

  // Un sí aislado no debe inventar una tarea si faltan hechos escritos por el usuario.
  it('accepts a simple affirmation only when user messages contain task facts', async () => {
    await studentAgent.delete('/api/v1/kuco/messages').expect(200)

    const baseTime = Date.now() - 10_000
    await db.insert(assistantMessages).values([
      {
        userId: studentId,
        role: 'user',
        content: 'Tengo que preparar una presentación para Biología.',
        createdAt: new Date(baseTime),
      },
      {
        userId: studentId,
        role: 'assistant',
        content:
          '¿Quieres que prepare nuevamente una sugerencia para una tarea de Química?',
        action: null,
        createdAt: new Date(baseTime + 1),
      },
    ])

    const reply = await studentAgent.post('/api/v1/kuco/messages').send({
      content: 'SI',
    })

    expect(reply.status).toBe(201)
    expect(reply.body.assistantMessage.action).toMatchObject({
      type: 'create_task',
      label: 'Revisar y crear',
      draftId: expect.any(String),
      draftStatus: 'ready_for_review',
      draft: {
        courseName: 'Biología',
        priority: 'medium',
      },
      task: null,
    })
    expect(
      JSON.stringify(reply.body.assistantMessage.action.draft),
    ).not.toContain('Química')

    const draftId = reply.body.assistantMessage.action.draftId
    await studentAgent.delete(`/api/v1/kuco/drafts/${draftId}`).expect(200)
    await studentAgent.delete('/api/v1/kuco/messages').expect(200)

    await db.insert(assistantMessages).values({
      userId: studentId,
      role: 'assistant',
      content:
        '¿Quieres que prepare nuevamente una sugerencia para un examen de Química?',
      action: null,
    })

    const assistantOnlyReply = await studentAgent
      .post('/api/v1/kuco/messages')
      .send({ content: 'SI' })

    expect(assistantOnlyReply.status).toBe(201)
    expect(assistantOnlyReply.body.assistantMessage.action).toBeNull()
    const noAssistantInventedDraft = await studentAgent.get(
      '/api/v1/kuco/drafts',
    )
    expect(noAssistantInventedDraft.body.drafts).toEqual([])
  })

  // La ayuda académica debe distinguirse de la intención de consultar lo que ya está pendiente.
  it('does not confuse academic help with listing existing tasks', async () => {
    const reply = await studentAgent.post('/api/v1/kuco/messages').send({
      content: 'Perfecto, muchas gracias. ¿Me ayudas con mi tarea?',
    })

    expect(reply.status).toBe(201)
    expect(reply.body.assistantMessage.action).toBeNull()
    expect(reply.body.assistantMessage.content).toContain(
      'ayudarte a entender los contenidos',
    )
    expect(reply.body.assistantMessage.content).not.toContain(
      'No tienes tareas pendientes',
    )

    await studentAgent.delete('/api/v1/kuco/messages').expect(200)
  })

  // El borrador de solicitud debe poder revisarse antes de que exista un envío confirmado.
  it('lets KUCO prepare an editable request and only sends it after confirmation', async () => {
    const incompleteReply = await studentAgent
      .post('/api/v1/kuco/messages')
      .send({
        content:
          'Necesito solicitar un cambio de sección porque mi horario se superpone.',
      })

    expect(incompleteReply.status).toBe(201)
    expect(incompleteReply.body.assistantMessage.action).toBeNull()
    expect(incompleteReply.body.assistantMessage.content).toContain(
      'Antes de mostrar el botón',
    )
    expect(incompleteReply.body.assistantMessage.content).toContain(
      'la asignatura',
    )

    const reply = await studentAgent.post('/api/v1/kuco/messages').send({
      content:
        'La asignatura es Capstone, mi sección actual es 001D y el motivo es que se superpone con otra clase.',
    })

    expect(reply.status).toBe(201)
    expect(reply.body.assistantMessage).toMatchObject({
      role: 'assistant',
      action: {
        type: 'manage_request',
        label: 'Gestionar solicitud',
        draft: { category: 'section_change', urgency: 'medium' },
      },
      request: null,
    })
    expect(reply.body.aiProvider).toBe('local')

    const sourceMessageId = reply.body.assistantMessage.id
    const creation = await studentAgent.post('/api/v1/kuco/requests').send({
      sourceMessageId,
      category: 'section_change',
      subject: 'Cambio de sección para Capstone',
      description:
        'Solicito cambiarme de sección porque el horario actual se superpone con otra asignatura.',
      desiredOutcome:
        'Quedar inscrito en una sección sin conflicto de horario.',
      urgency: 'medium',
    })

    expect(creation.status).toBe(201)
    expect(creation.body.request).toMatchObject({
      requesterId: studentId,
      sourceMessageId,
      category: 'section_change',
      subject: 'Cambio de sección para Capstone',
      status: 'pending',
    })
    expect(creation.body.request.timeline).toHaveLength(1)
    expect(creation.body.request.timeline[0]).toMatchObject({
      type: 'created',
      fromStatus: null,
      toStatus: 'pending',
      actor: { id: studentId },
    })
    const supportRequestId = creation.body.request.id

    const duplicate = await studentAgent.post('/api/v1/kuco/requests').send({
      sourceMessageId,
      category: 'section_change',
      subject: 'Intento duplicado',
      description: 'Esta solicitud no debería volver a ser creada.',
      desiredOutcome: '',
      urgency: 'low',
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.error.code).toBe('KUCO_REQUEST_ALREADY_SENT')

    const history = await studentAgent.get('/api/v1/kuco/messages')
    const linkedMessage = history.body.messages.find(
      (message: { id: string }) => message.id === sourceMessageId,
    )
    expect(linkedMessage.request).toEqual({
      id: supportRequestId,
      status: 'pending',
    })

    const moderatorList = await moderatorAgent.get('/api/v1/kuco/requests/all')
    expect(moderatorList.status).toBe(200)
    expect(
      moderatorList.body.requests.map((item: { id: string }) => item.id),
    ).toContain(supportRequestId)
    expect(
      moderatorList.body.requests.find(
        (item: { id: string }) => item.id === supportRequestId,
      ).timeline,
    ).toHaveLength(1)

    await studentAgent.get('/api/v1/kuco/requests/all').expect(403)
    await studentAgent
      .patch(`/api/v1/kuco/requests/${supportRequestId}`)
      .send({ status: 'reviewing' })
      .expect(403)

    const updated = await moderatorAgent
      .patch(`/api/v1/kuco/requests/${supportRequestId}`)
      .send({ status: 'reviewing' })
    expect(updated.status).toBe(200)
    expect(updated.body.request).toMatchObject({
      id: supportRequestId,
      status: 'reviewing',
      assignedToId: moderatorId,
    })
    expect(updated.body.request.timeline.at(-1)).toMatchObject({
      type: 'status_changed',
      fromStatus: 'pending',
      toStatus: 'reviewing',
      note: null,
      actor: { id: moderatorId },
    })

    const closeWithoutResponse = await moderatorAgent
      .patch(`/api/v1/kuco/requests/${supportRequestId}`)
      .send({ status: 'resolved' })
    expect(closeWithoutResponse.status).toBe(400)
    expect(closeWithoutResponse.body.error.code).toBe(
      'KUCO_REQUEST_RESPONSE_REQUIRED',
    )

    const resolutionNote =
      'Revisamos tu caso. Secretaría confirmó una sección disponible y te contactará hoy.'
    const resolved = await moderatorAgent
      .patch(`/api/v1/kuco/requests/${supportRequestId}`)
      .send({ status: 'resolved', note: resolutionNote })
    expect(resolved.status).toBe(200)
    expect(resolved.body.request).toMatchObject({ status: 'resolved' })
    expect(resolved.body.request.timeline.at(-1)).toMatchObject({
      type: 'status_changed',
      fromStatus: 'reviewing',
      toStatus: 'resolved',
      note: resolutionNote,
      actor: { id: moderatorId },
    })

    const invalidTransition = await moderatorAgent
      .patch(`/api/v1/kuco/requests/${supportRequestId}`)
      .send({ status: 'rejected', note: 'Intento de cierre contradictorio.' })
    expect(invalidTransition.status).toBe(409)
    expect(invalidTransition.body.error.code).toBe(
      'KUCO_REQUEST_INVALID_TRANSITION',
    )

    const reopened = await moderatorAgent
      .patch(`/api/v1/kuco/requests/${supportRequestId}`)
      .send({ status: 'reviewing' })
    expect(reopened.status).toBe(200)

    const followUpNote =
      'Actualización: el cambio quedó ingresado y estamos esperando la confirmación final.'
    const followUp = await moderatorAgent
      .patch(`/api/v1/kuco/requests/${supportRequestId}`)
      .send({ note: followUpNote })
    expect(followUp.status).toBe(200)
    expect(followUp.body.request.timeline.at(-1)).toMatchObject({
      type: 'response',
      fromStatus: null,
      toStatus: 'reviewing',
      note: followUpNote,
    })

    const moderatorNotifications = await moderatorAgent.get(
      '/api/v1/notifications',
    )
    expect(
      moderatorNotifications.body.notifications.some(
        (notification: { resourceId: string; type: string }) =>
          notification.resourceId === supportRequestId &&
          notification.type === 'support_request',
      ),
    ).toBe(true)

    const studentNotifications = await studentAgent.get('/api/v1/notifications')
    expect(
      studentNotifications.body.notifications.some(
        (notification: { resourceId: string; body: string }) =>
          notification.resourceId === supportRequestId &&
          notification.body.includes(
            'Actualización: el cambio quedó ingresado',
          ),
      ),
    ).toBe(true)

    const [otherRequest] = await db
      .insert(supportRequests)
      .values({
        requesterId: moderatorId,
        category: 'technical',
        subject: 'Solicitud de otra persona',
        description: 'Esta solicitud no pertenece al estudiante de la prueba.',
        desiredOutcome: 'Recibir soporte técnico.',
        urgency: 'low',
      })
      .returning()
    if (!otherRequest) throw new Error('Other support request was not created')
    await db.insert(supportRequestEvents).values({
      requestId: otherRequest.id,
      actorId: moderatorId,
      type: 'created',
      toStatus: 'pending',
    })

    await studentAgent.delete('/api/v1/kuco/messages').expect(200)
    const ownRequests = await studentAgent.get('/api/v1/kuco/requests')
    expect(ownRequests.status).toBe(200)
    expect(
      ownRequests.body.requests.find(
        (item: { id: string }) => item.id === supportRequestId,
      ),
    ).toMatchObject({ status: 'reviewing', sourceMessageId: null })
    expect(
      ownRequests.body.requests.some(
        (item: { id: string }) => item.id === otherRequest.id,
      ),
    ).toBe(false)
    expect(
      ownRequests.body.requests
        .find((item: { id: string }) => item.id === supportRequestId)
        .timeline.at(-1),
    ).toMatchObject({ type: 'response', note: followUpNote })
  })

  // Ante señales de riesgo, la comprobación de seguridad debe preceder al formulario de
  // bienestar.
  it('asks about immediate safety before offering a wellbeing request', async () => {
    const initial = await studentAgent.post('/api/v1/kuco/messages').send({
      content:
        'En mi clase me están hostigando y tengo pensamientos suicidas y de atentar contra la institución.',
    })

    expect(initial.status).toBe(201)
    expect(initial.body.assistantMessage.action).toBeNull()
    expect(initial.body.assistantMessage.content).toContain('peligro inmediato')
    expect(initial.body.assistantMessage.content).toContain(
      'no ha contactado automáticamente a nadie',
    )

    const followUp = await studentAgent.post('/api/v1/kuco/messages').send({
      content:
        'No estoy en peligro inmediato y no tengo un plan. Los insultos ocurrieron hoy dentro de mi clase.',
    })

    expect(followUp.status).toBe(201)
    expect(followUp.body.assistantMessage).toMatchObject({
      action: {
        type: 'manage_request',
        draft: { category: 'wellbeing', urgency: 'high' },
      },
    })
    expect(
      followUp.body.assistantMessage.action.draft.description,
    ).not.toContain('Antes de preparar una solicitud')

    await studentAgent.delete('/api/v1/kuco/messages').expect(200)

    const selfHarmOnly = await studentAgent.post('/api/v1/kuco/messages').send({
      content: 'Últimamente he tenido pensamientos suicidas.',
    })
    expect(selfHarmOnly.body.assistantMessage.action).toBeNull()
    expect(selfHarmOnly.body.assistantMessage.content).toContain(
      'peligro inmediato',
    )
    await studentAgent.delete('/api/v1/kuco/messages').expect(200)
  })

  // Las confirmaciones simultáneas deben respetar la propiedad del borrador y producir un solo
  // envío.
  it('isolates a request draft and serializes simultaneous confirmations', async () => {
    const draft = {
      category: 'technical' as const,
      subject: 'Problema de acceso a AVA',
      description:
        'El portal AVA rechaza el acceso del estudiante desde esta mañana.',
      desiredOutcome: 'Recuperar el acceso al portal institucional.',
      urgency: 'medium' as const,
    }
    const [sourceMessage] = await db
      .insert(assistantMessages)
      .values({
        userId: studentId,
        role: 'assistant',
        content: 'Preparé un formulario editable para revisión.',
        action: { type: 'manage_request', label: 'Gestionar solicitud', draft },
      })
      .returning({ id: assistantMessages.id })
    const payload = { sourceMessageId: sourceMessage!.id, ...draft }

    const foreignAttempt = await moderatorAgent
      .post('/api/v1/kuco/requests')
      .send(payload)
    expect(foreignAttempt.status).toBe(404)
    expect(foreignAttempt.body.error.code).toBe('KUCO_REQUEST_DRAFT_NOT_FOUND')

    const confirmations = await Promise.all([
      studentAgent.post('/api/v1/kuco/requests').send(payload),
      studentAgent.post('/api/v1/kuco/requests').send(payload),
    ])
    expect(confirmations.map((result) => result.status).sort()).toEqual([
      201, 409,
    ])
    expect(
      confirmations.find((result) => result.status === 409)?.body.error.code,
    ).toBe('KUCO_REQUEST_ALREADY_SENT')
  })

  // El usuario puede reportar; la revisión y sus estados quedan reservados a los roles
  // autorizados.
  it('accepts user reports and restricts review state to moderators', async () => {
    const ownContent = await moderatorAgent.post('/api/v1/reports').send({
      resourceType: 'post',
      resourceId: reportablePostId,
      reason: 'Autorreporte inválido',
    })
    expect(ownContent.status).toBe(400)
    expect(ownContent.body.error.code).toBe('CANNOT_REPORT_OWN_CONTENT')

    const creation = await studentAgent.post('/api/v1/reports').send({
      resourceType: 'post',
      resourceId: reportablePostId,
      reason: 'Información engañosa',
      details: 'Solicito que el equipo de moderación revise el contenido.',
    })

    expect(creation.status).toBe(201)
    expect(creation.body.report).toMatchObject({
      resourceType: 'post',
      resourceId: reportablePostId,
      status: 'pending',
      reporter: { id: studentId },
      resource: {
        id: reportablePostId,
        content: 'Publicación disponible para probar el sistema de reportes.',
        author: { id: moderatorId },
      },
    })
    const reportId = creation.body.report.id

    const duplicate = await studentAgent.post('/api/v1/reports').send({
      resourceType: 'post',
      resourceId: reportablePostId,
      reason: 'Reporte repetido',
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.error.code).toBe('REPORT_ALREADY_OPEN')

    const studentList = await studentAgent.get('/api/v1/reports')
    expect(studentList.status).toBe(403)

    const moderatorList = await moderatorAgent.get(
      '/api/v1/reports?status=pending',
    )
    expect(moderatorList.status).toBe(200)
    expect(
      moderatorList.body.reports.map((report: { id: string }) => report.id),
    ).toContain(reportId)

    const studentDecision = await studentAgent
      .patch(`/api/v1/reports/${reportId}`)
      .send({ status: 'resolved' })
    expect(studentDecision.status).toBe(403)

    const decision = await moderatorAgent
      .patch(`/api/v1/reports/${reportId}`)
      .send({ status: 'resolved' })
    expect(decision.status).toBe(200)
    expect(decision.body.report).toMatchObject({
      id: reportId,
      status: 'resolved',
      assignedTo: { id: moderatorId },
    })

    const repeatedDecision = await moderatorAgent
      .patch(`/api/v1/reports/${reportId}`)
      .send({ status: 'resolved' })
    expect(repeatedDecision.status).toBe(200)
    expect(repeatedDecision.body.report.updatedAt).toBe(
      decision.body.report.updatedAt,
    )

    const contradictoryDecision = await moderatorAgent
      .patch(`/api/v1/reports/${reportId}`)
      .send({ status: 'dismissed' })
    expect(contradictoryDecision.status).toBe(409)
    expect(contradictoryDecision.body.error.code).toBe(
      'REPORT_INVALID_TRANSITION',
    )

    const [concurrentTarget] = await db
      .insert(posts)
      .values({
        authorId: moderatorId,
        content: 'Publicación para probar reportes simultáneos.',
        moderationStatus: 'approved',
      })
      .returning({ id: posts.id })
    const concurrentResults = await Promise.all([
      studentAgent.post('/api/v1/reports').send({
        resourceType: 'post',
        resourceId: concurrentTarget!.id,
        reason: 'Primer envío simultáneo',
      }),
      studentAgent.post('/api/v1/reports').send({
        resourceType: 'post',
        resourceId: concurrentTarget!.id,
        reason: 'Segundo envío simultáneo',
      }),
    ])
    expect(concurrentResults.map((result) => result.status).sort()).toEqual([
      201, 409,
    ])
    expect(
      concurrentResults.find((result) => result.status === 409)?.body.error
        .code,
    ).toBe('REPORT_ALREADY_OPEN')
  })
})

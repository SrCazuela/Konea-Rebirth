// Las capturas sintéticas permiten probar reimportaciones, selecciones y datos faltantes sin
// acceder al campus virtual.

import { randomUUID } from 'node:crypto'
import { and, count, eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { closeDatabaseConnection, db } from '../db/client.js'
import {
  academicCourses,
  academicTasks,
  avaDomImports,
  users,
} from '../db/schema.js'

// Cada caso recibe credenciales sintéticas con identificadores únicos para no chocar con
// cuentas de otra ejecución.
function testAccount() {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
  return {
    email: `ava-import-${suffix}@konea.test`,
    password: 'CampusSeguro2026!',
    username: `ava_import_${suffix}`,
    displayName: `Importador AVA ${suffix}`,
  }
}

// Construimos una captura de AVA sintética y dejamos que cada caso cambie solo el dato que
// quiere comprobar.
function capture(suffix = 'one') {
  return {
    version: 1,
    source: {
      pageUrl: `https://campusvirtual.duoc.cl/ultra/activity?capture=${suffix}`,
      pageTitle: 'Actividad · Campus Virtual',
      capturedAt: '2030-03-01T12:00:00.000Z',
    },
    courses: [
      {
        clientId: `course_${suffix}_12345678`,
        name: `Arquitectura de Software ${suffix}`,
        code: 'ASY4131',
        section: '001D',
        term: 'Primer semestre 2030',
      },
    ],
    activities: [
      {
        clientId: `activity_${suffix}_12345678`,
        title: `Entrega de arquitectura ${suffix}`,
        description: 'Preparar la presentación del proyecto.',
        courseName: `Arquitectura de Software ${suffix}`,
        dueAt: '2030-03-20T23:59:00.000Z',
        sourceUrl: `https://campusvirtual.duoc.cl/ultra/courses/${suffix}?content=private`,
      },
    ],
  }
}

describe.sequential('AVA DOM import API', () => {
  const app = createApp()
  const studentAgent = request.agent(app)
  const account = testAccount()
  let userId = ''

  // Registramos cuentas de prueba con sesiones independientes antes de recorrer las rutas.
  beforeAll(async () => {
    const registration = await studentAgent
      .post('/api/v1/auth/register')
      .send(account)
    expect(registration.status).toBe(201)
    userId = registration.body.user.id
  })

  // Retiramos las cuentas creadas por la suite y cerramos su pool de conexiones.
  afterAll(async () => {
    await db.delete(users).where(eq(users.id, userId))
    await closeDatabaseConnection()
  })

  // La captura de AVA no debe importar datos sin una sesión de Konea.
  it('requires an authenticated Konea session', async () => {
    await request(app)
      .post('/api/v1/ava-imports/previews')
      .send(capture('anonymous'))
      .expect(401)
  })

  // Rechazamos capturas y enlaces que intenten introducir otro host en la importación.
  it('rejects captures and links outside campusvirtual.duoc.cl', async () => {
    const invalidPage = capture('invalid-page')
    invalidPage.source.pageUrl = 'https://campusvirtual.duoc.cl.evil.test/'
    await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(invalidPage)
      .expect(400)

    const invalidActivity = capture('invalid-activity')
    invalidActivity.activities[0]!.sourceUrl = 'javascript:alert(1)'
    await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(invalidActivity)
      .expect(400)
  })

  // La vista previa, confirmación y repetición del mismo archivo deben mantener una sola copia
  // de los datos.
  it('previews, confirms and repeats one capture without duplicating data', async () => {
    const payload = capture()
    const preview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
    expect(preview.status).toBe(201)
    expect(preview.body.import.status).toBe('draft')
    expect(preview.body.courses).toMatchObject([
      { clientId: payload.courses[0]!.clientId, existing: false },
    ])
    expect(preview.body.activities).toMatchObject([
      { clientId: payload.activities[0]!.clientId, existing: false },
    ])

    const invalidSelection = await studentAgent
      .post(`/api/v1/ava-imports/previews/${preview.body.import.id}/confirm`)
      .send({
        courseClientIds: ['course_not_from_capture'],
        activityClientIds: [],
      })
    expect(invalidSelection.status).toBe(400)
    expect(invalidSelection.body.error.code).toBe(
      'INVALID_AVA_IMPORT_SELECTION',
    )

    const confirmation = await studentAgent
      .post(`/api/v1/ava-imports/previews/${preview.body.import.id}/confirm`)
      .send({
        courseClientIds: [payload.courses[0]!.clientId],
        activityClientIds: [payload.activities[0]!.clientId],
      })
    expect(confirmation.status).toBe(200)
    expect(confirmation.body.result).toEqual({
      importedCourses: 1,
      reactivatedCourses: 0,
      importedTasks: 1,
      existingCourses: 0,
      existingTasks: 0,
    })

    const dashboard = await studentAgent.get('/api/v1/academic').expect(200)
    expect(dashboard.body.courses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: payload.courses[0]!.name,
          source: 'ava_extension',
          active: true,
        }),
      ]),
    )
    expect(dashboard.body.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: payload.activities[0]!.title,
          status: 'pending',
          externalSource: 'ava_extension',
        }),
      ]),
    )

    const repeatedPreview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(200)
    expect(repeatedPreview.body.import).toMatchObject({
      id: preview.body.import.id,
      status: 'confirmed',
    })
    expect(repeatedPreview.body.courses[0].existing).toBe(true)
    expect(repeatedPreview.body.activities[0].existing).toBe(true)

    const repeatedConfirmation = await studentAgent
      .post(`/api/v1/ava-imports/previews/${preview.body.import.id}/confirm`)
      .send({ courseClientIds: [], activityClientIds: [] })
      .expect(200)
    expect(repeatedConfirmation.body.result).toEqual(confirmation.body.result)

    const [taskTotal] = await db
      .select({ value: count() })
      .from(academicTasks)
      .where(
        and(
          eq(academicTasks.userId, userId),
          eq(academicTasks.externalSource, 'ava_extension'),
        ),
      )
    expect(taskTotal!.value).toBe(1)
  })

  // Reimportar una materia de la extensión debe permitir reactivarla cuando la selección lo
  // indica.
  it('reactivates an archived AVA extension course when importing the same capture again', async () => {
    const payload = capture('reactivate')
    const firstPreview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(201)
    await studentAgent
      .post(
        `/api/v1/ava-imports/previews/${firstPreview.body.import.id}/confirm`,
      )
      .send({
        courseClientIds: [payload.courses[0]!.clientId],
        activityClientIds: [],
      })
      .expect(200)

    const [storedCourse] = await db
      .select({ id: academicCourses.id })
      .from(academicCourses)
      .where(
        and(
          eq(academicCourses.userId, userId),
          eq(
            academicCourses.normalizedName,
            payload.courses[0]!.name.toLowerCase(),
          ),
        ),
      )
      .limit(1)
    expect(storedCourse).toBeDefined()
    await db
      .update(academicCourses)
      .set({ active: false, code: null })
      .where(eq(academicCourses.id, storedCourse!.id))

    const repeatedPreview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(200)
    expect(repeatedPreview.body.import).toMatchObject({
      id: firstPreview.body.import.id,
      status: 'draft',
      result: null,
    })
    expect(repeatedPreview.body.courses).toMatchObject([
      {
        clientId: payload.courses[0]!.clientId,
        existing: false,
        reactivatable: true,
        state: 'reactivatable',
      },
    ])

    const confirmation = await studentAgent
      .post(
        `/api/v1/ava-imports/previews/${repeatedPreview.body.import.id}/confirm`,
      )
      .send({
        courseClientIds: [payload.courses[0]!.clientId],
        activityClientIds: [],
      })
      .expect(200)
    expect(confirmation.body.result).toEqual({
      importedCourses: 0,
      reactivatedCourses: 1,
      importedTasks: 0,
      existingCourses: 0,
      existingTasks: 0,
    })

    const matchingCourses = await db
      .select({
        id: academicCourses.id,
        active: academicCourses.active,
        code: academicCourses.code,
      })
      .from(academicCourses)
      .where(
        and(
          eq(academicCourses.userId, userId),
          eq(
            academicCourses.normalizedName,
            payload.courses[0]!.name.toLowerCase(),
          ),
        ),
      )
    expect(matchingCourses).toEqual([
      {
        id: storedCourse!.id,
        active: true,
        code: payload.courses[0]!.code,
      },
    ])
  })

  // La coincidencia de nombre no autoriza a sobrescribir o reactivar una materia de origen
  // manual.
  it('does not reactivate or overwrite an archived manual course with the same name', async () => {
    const payload = capture('manual-conflict')
    const [manualCourse] = await db
      .insert(academicCourses)
      .values({
        userId,
        name: payload.courses[0]!.name,
        normalizedName: payload.courses[0]!.name.toLowerCase(),
        code: 'MANUAL-CODE',
        section: 'MANUAL-SECTION',
        term: 'Manual term',
        source: 'manual',
        active: false,
      })
      .returning({ id: academicCourses.id })

    const preview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(201)
    expect(preview.body.courses).toMatchObject([
      {
        clientId: payload.courses[0]!.clientId,
        existing: true,
        reactivatable: false,
        state: 'existing',
      },
    ])

    const confirmation = await studentAgent
      .post(`/api/v1/ava-imports/previews/${preview.body.import.id}/confirm`)
      .send({
        courseClientIds: [payload.courses[0]!.clientId],
        activityClientIds: [],
      })
      .expect(200)
    expect(confirmation.body.result).toEqual({
      importedCourses: 0,
      reactivatedCourses: 0,
      importedTasks: 0,
      existingCourses: 1,
      existingTasks: 0,
    })

    const [unchangedCourse] = await db
      .select({
        id: academicCourses.id,
        source: academicCourses.source,
        active: academicCourses.active,
        code: academicCourses.code,
        section: academicCourses.section,
        term: academicCourses.term,
      })
      .from(academicCourses)
      .where(eq(academicCourses.id, manualCourse!.id))
    expect(unchangedCourse).toEqual({
      id: manualCourse!.id,
      source: 'manual',
      active: false,
      code: 'MANUAL-CODE',
      section: 'MANUAL-SECTION',
      term: 'Manual term',
    })
  })

  // La vista previa debe mostrar diferencias y guardar solo las elegidas, sin duplicarlas al
  // reintentar.
  it('previews metadata changes and updates only selected active AVA courses idempotently', async () => {
    const payload = capture('metadata-update')
    // Aislamos el reintento de la materia: una actividad nueva sin seleccionar
    // haría que la captura volviera a ofrecer cambios, y eso sería correcto.
    payload.activities = []
    const firstPreview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(201)
    await studentAgent
      .post(
        `/api/v1/ava-imports/previews/${firstPreview.body.import.id}/confirm`,
      )
      .send({
        courseClientIds: [payload.courses[0]!.clientId],
        activityClientIds: [],
      })
      .expect(200)
    const [before] = await db
      .select()
      .from(academicCourses)
      .where(
        and(
          eq(academicCourses.userId, userId),
          eq(
            academicCourses.normalizedName,
            payload.courses[0]!.name.toLowerCase(),
          ),
        ),
      )

    const changed = structuredClone(payload)
    Object.assign(changed.courses[0]!, {
      code: 'ASY9999',
      section: '003D',
      term: 'Primer semestre 2031',
    })
    const preview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(changed)
      .expect(201)
    expect(preview.body.courses[0]).toMatchObject({
      existing: false,
      reactivatable: false,
      updatable: true,
      state: 'updatable',
      changes: [
        { field: 'code', from: 'ASY4131', to: 'ASY9999' },
        { field: 'section', from: '001D', to: '003D' },
        {
          field: 'term',
          from: 'Primer semestre 2030',
          to: 'Primer semestre 2031',
        },
      ],
    })
    const endpoint = `/api/v1/ava-imports/previews/${preview.body.import.id}/confirm`
    const selection = {
      courseClientIds: [changed.courses[0]!.clientId],
      activityClientIds: [],
    }
    const confirmations = await Promise.all([
      studentAgent.post(endpoint).send(selection),
      studentAgent.post(endpoint).send(selection),
    ])
    for (const confirmation of confirmations) {
      expect(confirmation.status).toBe(200)
      expect(confirmation.body.result).toEqual({
        importedCourses: 0,
        reactivatedCourses: 0,
        updatedCourses: 1,
        importedTasks: 0,
        existingCourses: 0,
        existingTasks: 0,
      })
    }
    const matching = await db
      .select()
      .from(academicCourses)
      .where(
        and(
          eq(academicCourses.userId, userId),
          eq(
            academicCourses.normalizedName,
            payload.courses[0]!.name.toLowerCase(),
          ),
        ),
      )
    expect(matching).toHaveLength(1)
    expect(matching[0]).toMatchObject({
      id: before!.id,
      source: 'ava_extension',
      active: true,
      code: 'ASY9999',
      section: '003D',
      term: 'Primer semestre 2031',
    })
    const repeat = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(changed)
      .expect(200)
    expect(repeat.body.import.status).toBe('confirmed')
    expect(repeat.body.courses[0]).toMatchObject({
      existing: true,
      updatable: false,
      changes: [],
    })
  })

  // Una actividad que quedó fuera de la selección debe seguir disponible en una importación
  // posterior.
  it('reopens a capture when an activity was intentionally left unselected', async () => {
    const payload = capture('partial-selection')
    const preview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(201)
    await studentAgent
      .post(`/api/v1/ava-imports/previews/${preview.body.import.id}/confirm`)
      .send({
        courseClientIds: [payload.courses[0]!.clientId],
        activityClientIds: [],
      })
      .expect(200)
    const repeated = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(200)
    expect(repeated.body.import.status).toBe('draft')
    expect(repeated.body.courses[0]).toMatchObject({
      existing: true,
      updatable: false,
      changes: [],
    })
    expect(repeated.body.activities[0].existing).toBe(false)
    const remaining = await studentAgent
      .post(`/api/v1/ava-imports/previews/${repeated.body.import.id}/confirm`)
      .send({
        courseClientIds: [],
        activityClientIds: [payload.activities[0]!.clientId],
      })
      .expect(200)
    expect(remaining.body.result).toMatchObject({
      importedCourses: 0,
      importedTasks: 1,
    })
    const complete = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(200)
    expect(complete.body.import.status).toBe('confirmed')
    expect(complete.body.activities[0].existing).toBe(true)
  })

  // Los campos omitidos o desmarcados no deben borrar metadatos útiles que ya estaban
  // guardados.
  it('preserves useful metadata when AVA omits fields and leaves unselected changes untouched', async () => {
    const payload = capture('metadata-omitted')
    const first = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(201)
    await studentAgent
      .post(`/api/v1/ava-imports/previews/${first.body.import.id}/confirm`)
      .send({
        courseClientIds: [payload.courses[0]!.clientId],
        activityClientIds: [],
      })
      .expect(200)
    const changed = structuredClone(payload)
    Object.assign(changed.courses[0]!, {
      code: null,
      section: '004D',
      term: null,
    })
    const preview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(changed)
      .expect(201)
    expect(preview.body.courses[0].changes).toEqual([
      { field: 'section', from: '001D', to: '004D' },
    ])
    await studentAgent
      .post(`/api/v1/ava-imports/previews/${preview.body.import.id}/confirm`)
      .send({
        courseClientIds: [],
        activityClientIds: [changed.activities[0]!.clientId],
      })
      .expect(200)
    const [unchanged] = await db
      .select()
      .from(academicCourses)
      .where(
        and(
          eq(academicCourses.userId, userId),
          eq(
            academicCourses.normalizedName,
            payload.courses[0]!.name.toLowerCase(),
          ),
        ),
      )
    expect(unchanged).toMatchObject({
      code: 'ASY4131',
      section: '001D',
      term: 'Primer semestre 2030',
    })
    const secondPreview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(changed)
      .expect(200)
    expect(secondPreview.body.import.status).toBe('draft')
    await studentAgent
      .post(
        `/api/v1/ava-imports/previews/${secondPreview.body.import.id}/confirm`,
      )
      .send({
        courseClientIds: [changed.courses[0]!.clientId],
        activityClientIds: [],
      })
      .expect(200)
    const [updated] = await db
      .select()
      .from(academicCourses)
      .where(eq(academicCourses.id, unchanged!.id))
    expect(updated).toMatchObject({
      code: 'ASY4131',
      section: '004D',
      term: 'Primer semestre 2030',
    })
  })

  // La importación no debe apropiarse de una materia manual activa por compartir su nombre.
  it('never overwrites an active manual course with metadata from AVA', async () => {
    const payload = capture('active-manual-conflict')
    const [manual] = await db
      .insert(academicCourses)
      .values({
        userId,
        name: payload.courses[0]!.name,
        normalizedName: payload.courses[0]!.name.toLowerCase(),
        code: 'MANUAL',
        section: '009D',
        term: 'Manual term',
        source: 'manual',
        active: true,
      })
      .returning()
    const preview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(payload)
      .expect(201)
    expect(preview.body.courses[0]).toMatchObject({
      existing: true,
      updatable: false,
      changes: [],
    })
    const confirmed = await studentAgent
      .post(`/api/v1/ava-imports/previews/${preview.body.import.id}/confirm`)
      .send({
        courseClientIds: [payload.courses[0]!.clientId],
        activityClientIds: [],
      })
      .expect(200)
    expect(confirmed.body.result.updatedCourses ?? 0).toBe(0)
    const [unchanged] = await db
      .select()
      .from(academicCourses)
      .where(eq(academicCourses.id, manual!.id))
    expect(unchanged).toMatchObject({
      source: 'manual',
      active: true,
      code: 'MANUAL',
      section: '009D',
      term: 'Manual term',
    })
  })

  // Una captura parcial no demuestra que una materia haya terminado; no debe archivarla por
  // ausencia.
  it('never deactivates courses missing from a later capture', async () => {
    const secondPayload = capture('two')
    const preview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(secondPayload)
      .expect(201)
    await studentAgent
      .post(`/api/v1/ava-imports/previews/${preview.body.import.id}/confirm`)
      .send({
        courseClientIds: [secondPayload.courses[0]!.clientId],
        activityClientIds: [],
      })
      .expect(200)

    const importedCourses = await db
      .select({ name: academicCourses.name, active: academicCourses.active })
      .from(academicCourses)
      .where(
        and(
          eq(academicCourses.userId, userId),
          eq(academicCourses.source, 'ava_extension'),
        ),
      )
    expect(importedCourses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: capture().courses[0]!.name,
          active: true,
        }),
        expect.objectContaining({
          name: secondPayload.courses[0]!.name,
          active: true,
        }),
      ]),
    )
  })

  // Descartar la vista previa debe retirar los datos capturados que ya no se necesitan.
  it('discards a draft and removes its captured academic contents', async () => {
    const preview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(capture('discard'))
      .expect(201)
    await studentAgent
      .delete(`/api/v1/ava-imports/previews/${preview.body.import.id}`)
      .expect(204)
    const [stored] = await db
      .select({ status: avaDomImports.status, payload: avaDomImports.payload })
      .from(avaDomImports)
      .where(eq(avaDomImports.id, preview.body.import.id))
    expect(stored!.status).toBe('discarded')
    expect(stored!.payload.courses).toEqual([])
    expect(stored!.payload.activities).toEqual([])
  })

  // Al preparar otra captura, también deben minimizarse los borradores vencidos.
  it('opportunistically minimizes expired drafts before a new preview', async () => {
    const expiredPreview = await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(capture('expired'))
      .expect(201)
    await db
      .update(avaDomImports)
      .set({ expiresAt: new Date('2000-01-01T00:00:00.000Z') })
      .where(eq(avaDomImports.id, expiredPreview.body.import.id))

    await studentAgent
      .post('/api/v1/ava-imports/previews')
      .send(capture('cleanup-trigger'))
      .expect(201)

    const [stored] = await db
      .select({ status: avaDomImports.status, payload: avaDomImports.payload })
      .from(avaDomImports)
      .where(eq(avaDomImports.id, expiredPreview.body.import.id))
    expect(stored!.status).toBe('discarded')
    expect(stored!.payload.courses).toEqual([])
    expect(stored!.payload.activities).toEqual([])
  })
})

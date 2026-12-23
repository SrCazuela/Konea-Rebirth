// Estos casos recorren la entrada de Express sin necesitar datos de negocio: salud, rutas
// desconocidas y cuerpos inválidos.

import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from './app.js'

describe('Konea API', () => {
  const app = createApp()

  // La sonda debe responder aunque no se consulte información de negocio.
  it('reports that the service is healthy', async () => {
    const response = await request(app).get('/api/v1/health')

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'konea-api',
    })
  })

  // Una ruta desconocida debe conservar el formato JSON que entiende el cliente.
  it('returns a structured response for unknown routes', async () => {
    const response = await request(app).get('/api/v1/unknown')

    expect(response.status).toBe(404)
    expect(response.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'El recurso solicitado no existe.',
      },
    })
  })

  // Un cuerpo JSON roto debe dar un error de entrada, sin convertirse en un fallo interno del
  // servidor.
  it('reports malformed JSON as a client error', async () => {
    const response = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":')

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('INVALID_JSON')
  })

  // Enviamos un cuerpo demasiado grande y comprobamos el límite antes de cualquier
  // procesamiento.
  it('rejects JSON bodies over the configured limit', async () => {
    const response = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ padding: 'x'.repeat(1_100_000) }))

    expect(response.status).toBe(413)
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE')
  })
})

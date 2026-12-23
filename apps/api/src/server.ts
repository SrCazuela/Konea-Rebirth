// El proceso normal de la API abre el puerto configurado y cierra HTTP y PostgreSQL cuando
// recibe una señal de salida.

import { createServer } from 'node:http'
import { createApp } from './app.js'
import { env } from './config/env.js'
import { closeDatabaseConnection } from './db/client.js'

const app = createApp()
const server = createServer(app)

server.listen(env.API_PORT, env.API_HOST, () => {
  console.log(`Konea API listening on http://${env.API_HOST}:${env.API_PORT}`)
})

// Dejamos de aceptar peticiones y cerramos PostgreSQL para que la salida del proceso sea
// ordenada.
async function shutdown(signal: NodeJS.Signals) {
  console.log(`${signal} received, shutting down gracefully`)

  server.close(async () => {
    await closeDatabaseConnection()
    process.exit(0)
  })

  setTimeout(() => process.exit(1), 10_000).unref()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

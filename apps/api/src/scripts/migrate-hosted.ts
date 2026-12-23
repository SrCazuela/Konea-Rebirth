// El contenedor alojado aplica migraciones antes de abrir la API; este paso no incorpora
// cuentas ni contenido de demostración.

import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { env } from '../config/env.js'
import { closeDatabaseConnection, db } from '../db/client.js'

// El contenedor alojado ejecuta este paso antes de abrir el puerto de la API.
// La base restaurada conserva sus cuentas y datos; aquí no se cargan seeds locales.
try {
  if (env.NODE_ENV !== 'production') {
    throw new Error('Hosted migration entry point requires production mode')
  }
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL('../../drizzle/', import.meta.url)),
  })
  console.log('Migraciones de Konea aplicadas.')
} catch {
  console.error(
    'No se pudieron aplicar las migraciones. Comprueba la conexión y el esquema del servidor; no se inició la API.',
  )
  process.exitCode = 1
} finally {
  await closeDatabaseConnection()
}

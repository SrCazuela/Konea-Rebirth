// Las pruebas de la API usan Node y comparten la configuración de entorno del proyecto.

import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Los procesos de las pruebas necesitan sus propios flags de Node; no heredan los del
    // comando principal.
    execArgv: process.platform === 'win32' ? ['--no-maglev'] : [],
    maxWorkers: 4,
    env: {
      NODE_ENV: 'test',
      KUCO_AI_PROVIDER: 'local',
    },
  },
})

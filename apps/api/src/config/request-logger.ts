// Los registros ayudan a investigar errores, pero no deben convertirse en una copia de cookies
// o credenciales.

import type { Options } from 'pino-http'

// Dejamos las credenciales fuera de los registros, tanto de entrada como de respuesta.
export const requestLoggerOptions: Options = {
  redact: [
    'req.headers.authorization',
    'req.headers.cookie',
    'req.headers["cf-access-jwt-assertion"]',
    'req.headers["x-konea-proxy-token"]',
    'res.headers["set-cookie"]',
  ],
}

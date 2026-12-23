// Aceptamos enlaces web y rutas de archivos de Konea por vías distintas, sin abrir esquemas
// como file: o javascript:.

import { z } from 'zod'

export const localUploadPathPattern =
  /^\/api\/v1\/uploads\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:gif|jpe?g|pdf|png|webp))$/

// Comprobamos el protocolo de la URL ya interpretada, sin aceptar otros esquemas por parecido
// textual.
function isHttpUrl(value: string) {
  try {
    const url = new URL(value)
    const isLocalHttp =
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (
      (url.protocol === 'https:' || isLocalHttp) &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

// Solo permitimos enlaces HTTP o HTTPS interpretables, sin abrir otros protocolos del
// navegador.
export const httpUrlSchema = z
  .string()
  .trim()
  .max(2_048)
  .refine(
    isHttpUrl,
    'Debe ser una URL HTTPS (HTTP solo se permite en localhost).',
  )

// Los archivos de Konea deben seguir su ruta exacta y el nombre generado por el servidor.
export const localUploadPathSchema = z
  .string()
  .trim()
  .regex(localUploadPathPattern, 'La ruta del archivo subido no es válida.')

// Un medio puede usar una URL web admitida o una carga de Konea; ambos casos se validan por
// separado.
export const httpOrLocalUploadUrlSchema = z.union([
  httpUrlSchema,
  localUploadPathSchema,
])

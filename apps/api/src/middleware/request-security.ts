// Las escrituras del navegador deben venir de un origen autorizado; los clientes nativos pueden
// no enviar Origin.

import type { RequestHandler } from 'express'

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS'])

// Bloqueamos las escrituras de otros sitios sin exigir Origin a clientes nativos que pueden
// omitirlo.
export function trustedWriteOrigin(
  allowedOrigins: readonly string[],
): RequestHandler {
  const allowed = new Set(allowedOrigins)

  return (request, response, next) => {
    if (safeMethods.has(request.method)) {
      next()
      return
    }

    const origin = request.get('origin')
    // Los clientes nativos y de servidor pueden omitir Origin. El navegador sí lo
    // envía en sus escrituras, así que comprobamos que pertenezca a Konea.
    if (!origin || allowed.has(origin)) {
      next()
      return
    }

    response.status(403).json({
      error: {
        code: 'UNTRUSTED_ORIGIN',
        message: 'El origen de la solicitud no está autorizado.',
      },
    })
  }
}

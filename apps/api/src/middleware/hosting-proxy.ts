// En el alojamiento, este control comprueba el secreto entre el proxy de Sites y la API; la
// sesión del usuario se valida por separado.

import { createHash, timingSafeEqual } from 'node:crypto'
import type { RequestHandler } from 'express'

// Comparamos el secreto del proxy en tiempo constante; la comprobación de salud conserva su
// excepción acotada.
export function hostingProxyGuard(secret: string | undefined): RequestHandler {
  const expected = secret ? createHash('sha256').update(secret).digest() : null

  return (request, response, next) => {
    if (
      !expected ||
      (['GET', 'HEAD'].includes(request.method) &&
        /^\/api\/v1\/health\/?$/.test(request.path))
    ) {
      next()
      return
    }

    const supplied = createHash('sha256')
      .update(request.get('x-konea-proxy-token') ?? '')
      .digest()
    if (!timingSafeEqual(expected, supplied)) {
      response.status(403).json({
        error: {
          code: 'HOSTING_PROXY_REQUIRED',
          message: 'Accede a Konea desde la dirección del sitio autorizado.',
        },
      })
      return
    }

    next()
  }
}

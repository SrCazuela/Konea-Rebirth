// Puente del sitio publicado hacia la API de Render.
// Solo reenvía las cabeceras necesarias y la cookie de sesión de Konea.
// Estas listas limitan las cabeceras que cruzan el puente en cada dirección.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'if-none-match',
  'if-modified-since',
  'range',
  'if-range',
]
const RESPONSE_HEADERS = [
  'content-type',
  'content-disposition',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
  'retry-after',
]

// Los fallos del puente usan el contrato JSON de la web y no se almacenan en cachés compartidas.
function jsonError(status, code, message) {
  return Response.json(
    { error: { code, message } },
    { status, headers: { 'Cache-Control': 'private, no-store' } },
  )
}

// El origen de la API viene de la configuración del servidor, no de una URL enviada por el visitante.
export function validateBackendOrigin(value) {
  const url = new URL(value)
  // El destino debe ser el servicio HTTPS de Render configurado.
  // Una dirección aportada por el visitante no puede elegir otra API o un servidor local.
  if (
    url.protocol !== 'https:' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*\.onrender\.com$/.test(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('KONEA_BACKEND_ORIGIN must be the HTTPS Render origin')
  }
  return url.origin
}

// Extraemos una sola cookie de Konea y rechazamos valores duplicados o con un formato inesperado.
export function sessionCookie(value) {
  const candidates = (value ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('konea_session='))
  if (candidates.length !== 1) return null
  return /^konea_session=[A-Za-z0-9_-]{1,256}$/.test(candidates[0])
    ? candidates[0]
    : null
}

// Validamos la petición y reenviamos al backend solo los datos necesarios para esa operación.
export async function proxyBackend(request, environment, fetcher = fetch) {
  const incoming = new URL(request.url)
  if (
    incoming.pathname !== '/api/v1' &&
    !incoming.pathname.startsWith('/api/v1/')
  ) {
    return jsonError(404, 'NOT_FOUND', 'El recurso solicitado no existe.')
  }

  let backendOrigin
  try {
    backendOrigin = validateBackendOrigin(environment.KONEA_BACKEND_ORIGIN)
    if (
      !/^[A-Za-z0-9_-]{32,256}$/.test(environment.SITES_BACKEND_TOKEN ?? '')
    ) {
      throw new Error('Missing backend access secret')
    }
  } catch {
    return jsonError(
      503,
      'HOSTING_NOT_CONFIGURED',
      'Estamos preparando el servidor de Konea. Intenta nuevamente más tarde.',
    )
  }

  // Las escrituras del navegador deben proceder del mismo sitio que recibe la petición.
  const origin = request.headers.get('origin')
  if (
    !SAFE_METHODS.has(request.method) &&
    origin &&
    origin !== incoming.origin
  ) {
    return jsonError(403, 'UNTRUSTED_ORIGIN', 'El origen no está autorizado.')
  }

  const headers = new Headers()
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  // La API recibe la cookie de Konea, las cabeceras permitidas y el token propio del puente.
  // Las credenciales de ChatGPT y otras cabeceras del visitante no se reenvían.
  const cookie = sessionCookie(request.headers.get('cookie'))
  if (cookie) headers.set('cookie', cookie)
  headers.set('origin', incoming.origin)
  headers.set('x-konea-proxy-token', environment.SITES_BACKEND_TOKEN)

  // El origen permanece fijo: resolver una ruta que empiece por // podría
  // interpretar esa parte como un servidor distinto.
  const upstreamUrl = `${backendOrigin}${incoming.pathname}${incoming.search}`
  let upstream
  const timeout = AbortSignal.timeout(115_000)
  try {
    const init = {
      method: request.method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.any([request.signal, timeout]),
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      init.body = request.body
      // Node necesita esta opción para transmitir el cuerpo como stream; Workers también la admite.
      init.duplex = 'half'
    }
    upstream = await fetcher(upstreamUrl, init)
  } catch {
    return jsonError(
      503,
      'BACKEND_UNAVAILABLE',
      'El servidor está iniciando o no está disponible. Reintenta en un minuto.',
    )
  }

  const contentType = (upstream.headers.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  const isJson =
    contentType === 'application/json' || contentType.endsWith('+json')
  if ([429, 502, 503, 504].includes(upstream.status) && !isJson) {
    // Mientras inicia Express, Render puede responder con una página HTML.
    // Liberamos ese cuerpo y avisamos de la espera sin repetir una escritura.
    await upstream.body?.cancel().catch(() => {})
    const response = jsonError(
      503,
      'BACKEND_STARTING',
      'El servidor de Konea está iniciando. Puede tardar hasta un minuto; espera un momento e inténtalo nuevamente.',
    )
    response.headers.set('Retry-After', '5')
    return request.method === 'HEAD'
      ? new Response(null, {
          status: response.status,
          headers: response.headers,
        })
      : response
  }

  // Una redirección de la API no debe llevar la sesión a otro origen.
  if (
    upstream.status >= 300 &&
    upstream.status < 400 &&
    upstream.status !== 304
  ) {
    return jsonError(
      502,
      'INVALID_BACKEND_RESPONSE',
      'El servidor no pudo responder.',
    )
  }
  // La respuesta mantiene las cabeceras útiles de archivos, con caché privada para datos de sesión.
  const responseHeaders = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  })
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name)
    if (value) responseHeaders.set(name, value)
  }
  // El navegador recibe la cookie desde el origen del sitio. Aceptamos solo
  // la cookie de Konea sin dominio añadido y con sus protecciones de seguridad.
  for (const value of upstream.headers.getSetCookie()) {
    if (
      value.startsWith('konea_session=') &&
      !/;\s*domain=/i.test(value) &&
      /;\s*httponly(?:;|$)/i.test(value) &&
      /;\s*secure(?:;|$)/i.test(value)
    ) {
      responseHeaders.append('set-cookie', value)
    }
  }
  return new Response(request.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  })
}

const { buildApiUrl, normalizeApiBaseUrl } = require('./api-url.cjs')

// La lista de operaciones es el contrato del puente; no exponemos un fetch o una ruta genéricos.
const DESKTOP_API_OPERATIONS = Object.freeze([
  'health.get',
  'auth.login',
  'auth.me',
  'auth.logout',
  'auth.account.update',
  'auth.password.change',
  'academic.dashboard',
  'academic.tasks.updateStatus',
  'study.overview',
  'study.sessions.list',
  'study.sessions.events',
  'study.sessions.start',
  'study.sessions.transition',
])

// Métodos, estados y acciones se validan antes de construir una petición a Konea.
const STUDY_METHODS = new Set([
  'pomodoro',
  'pomodoro_extended',
  'deep_work',
  'flowtime',
  'custom',
])
const STUDY_STATUSES = new Set(['active', 'paused', 'completed', 'cancelled'])
const STUDY_TRANSITIONS = new Set([
  'heartbeat',
  'pause',
  'resume',
  'complete',
  'cancel',
])
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const USERNAME_PATTERN = /^[a-z0-9._]{3,30}$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Distinguimos datos locales inválidos, respuestas HTTP fallidas y peticiones que vencieron.
class DesktopApiInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'DesktopApiInputError'
  }
}

class DesktopApiResponseError extends Error {
  constructor(status, body) {
    super('Konea API request failed')
    this.name = 'DesktopApiResponseError'
    this.status = status
    this.body = body
  }
}

class DesktopApiTimeoutError extends Error {}

// El puente recibe datos simples, no instancias ni listas con propiedades inesperadas.
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

// Las operaciones sin datos pueden omitir el objeto; las demás necesitan un cuerpo válido.
function objectInput(value, operation, { optional = false } = {}) {
  if (optional && (value === undefined || value === null)) return {}
  if (!isPlainObject(value)) {
    throw new DesktopApiInputError(
      `Los datos de ${operation} deben enviarse como un objeto.`,
    )
  }
  return value
}

// Rechazamos campos extra para que una operación no se convierta en una petición arbitraria.
function assertOnlyKeys(input, allowedKeys, operation) {
  const allowed = new Set(allowedKeys)
  const unknown = Object.keys(input).find((key) => !allowed.has(key))
  if (unknown) {
    throw new DesktopApiInputError(
      `Los datos de ${operation} contienen campos no permitidos.`,
    )
  }
}

// Normalizamos los textos de formularios y comprobamos sus longitudes antes de enviarlos.
function requiredString(value, label, { min = 1, max = 1_000 } = {}) {
  if (typeof value !== 'string') {
    throw new DesktopApiInputError(`${label} debe ser texto.`)
  }
  const normalized = value.trim()
  if (normalized.length < min || normalized.length > max) {
    throw new DesktopApiInputError(`${label} no tiene una longitud válida.`)
  }
  return normalized
}

// Las referencias deben ser UUID válidos; no aceptamos fragmentos de ruta como identificadores.
function uuid(value, label) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new DesktopApiInputError(`${label} debe ser un UUID válido.`)
  }
  return value.toLowerCase()
}

// Una asignatura o tarea opcional puede quedar vacía, pero no llevar un identificador mal formado.
function optionalUuid(value, label) {
  if (value === undefined || value === null || value === '') return null
  return uuid(value, label)
}

// Las duraciones y límites necesitan enteros dentro del rango de cada operación.
function integer(value, label, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new DesktopApiInputError(
      `${label} debe ser un entero entre ${minimum} y ${maximum}.`,
    )
  }
  return value
}

// Las consultas sin parámetros tampoco admiten campos ocultos en el objeto recibido.
function validateNoInput(value, operation) {
  const input = objectInput(value, operation, { optional: true })
  assertOnlyKeys(input, [], operation)
  return undefined
}

// El identificador se normaliza; la contraseña se conserva exactamente como se escribió.
function validateLogin(value) {
  const input = objectInput(value, 'inicio de sesión')
  assertOnlyKeys(input, ['identifier', 'password'], 'inicio de sesión')
  const identifier = requiredString(input.identifier, 'El identificador', {
    max: 320,
  }).toLowerCase()
  if (!USERNAME_PATTERN.test(identifier) && !EMAIL_PATTERN.test(identifier)) {
    throw new DesktopApiInputError(
      'El identificador debe ser un correo o nombre de usuario válido.',
    )
  }
  if (typeof input.password !== 'string') {
    throw new DesktopApiInputError('La contraseña debe ser texto.')
  }
  if (input.password.length < 1 || input.password.length > 128) {
    throw new DesktopApiInputError(
      'La contraseña no tiene una longitud válida.',
    )
  }
  return { identifier, password: input.password }
}

// El resumen usa una zona horaria explícita para agrupar los días de estudio.
function validateOverview(value) {
  const input = objectInput(value, 'resumen de estudio', { optional: true })
  assertOnlyKeys(input, ['timeZone'], 'resumen de estudio')
  return {
    timeZone:
      input.timeZone === undefined
        ? 'America/Santiago'
        : requiredString(input.timeZone, 'La zona horaria', { max: 100 }),
  }
}

// Las contraseñas se validan por longitud sin recortar espacios que podrían formar parte de ellas.
function password(value, label, minimum = 1) {
  if (
    typeof value !== 'string' ||
    value.length < minimum ||
    value.length > 128
  ) {
    throw new DesktopApiInputError(
      `${label} debe tener entre ${minimum} y 128 caracteres.`,
    )
  }
  return value
}

// Actualizar la cuenta requiere los campos previstos y la contraseña actual.
function validateAccountUpdate(value) {
  const input = objectInput(value, 'datos de cuenta')
  assertOnlyKeys(
    input,
    ['displayName', 'email', 'username', 'currentPassword'],
    'datos de cuenta',
  )
  const username = requiredString(input.username, 'El usuario', {
    min: 3,
    max: 30,
  }).toLowerCase()
  const email = requiredString(input.email, 'El correo', {
    max: 320,
  }).toLowerCase()
  if (!USERNAME_PATTERN.test(username) || !EMAIL_PATTERN.test(email)) {
    throw new DesktopApiInputError(
      'El correo o nombre de usuario no es válido.',
    )
  }
  return {
    displayName: requiredString(input.displayName, 'El nombre', {
      min: 2,
      max: 100,
    }),
    email,
    username,
    currentPassword: password(input.currentPassword, 'La contraseña actual'),
  }
}

// El cambio conserva la contraseña actual y exige la longitud mínima de la nueva.
function validatePasswordChange(value) {
  const input = objectInput(value, 'cambio de contraseña')
  assertOnlyKeys(
    input,
    ['currentPassword', 'newPassword'],
    'cambio de contraseña',
  )
  return {
    currentPassword: password(input.currentPassword, 'La contraseña actual'),
    newPassword: password(input.newPassword, 'La nueva contraseña', 10),
  }
}

// El escritorio solo puede cambiar un pendiente a uno de los estados conocidos.
function validateTaskStatus(value) {
  const input = objectInput(value, 'estado de pendiente')
  assertOnlyKeys(input, ['taskId', 'status'], 'estado de pendiente')
  if (!['pending', 'in_progress', 'completed'].includes(input.status))
    throw new DesktopApiInputError('El estado del pendiente no es válido.')
  return { taskId: uuid(input.taskId, 'El pendiente'), status: input.status }
}

// Acotamos la paginación del historial y exigimos una fecha con zona para el cursor.
function validateSessionList(value) {
  const input = objectInput(value, 'historial de estudio', { optional: true })
  assertOnlyKeys(input, ['limit', 'cursor', 'status'], 'historial de estudio')
  const result = {}
  if (input.limit !== undefined) {
    result.limit = integer(input.limit, 'El límite', 1, 100)
  }
  if (input.cursor !== undefined) {
    const cursor = requiredString(input.cursor, 'El cursor', { max: 100 })
    const parsed = new Date(cursor)
    if (
      !Number.isFinite(parsed.getTime()) ||
      !/[zZ]|[+-]\d\d:\d\d$/.test(cursor)
    ) {
      throw new DesktopApiInputError(
        'El cursor debe ser una fecha ISO con zona.',
      )
    }
    result.cursor = cursor
  }
  if (input.status !== undefined) {
    if (!STUDY_STATUSES.has(input.status)) {
      throw new DesktopApiInputError('El estado de estudio no es válido.')
    }
    result.status = input.status
  }
  return result
}

// Las consultas sobre una sesión necesitan únicamente su identificador.
function validateSessionReference(value, operation) {
  const input = objectInput(value, operation)
  assertOnlyKeys(input, ['sessionId'], operation)
  return { sessionId: uuid(input.sessionId, 'El identificador de sesión') }
}

// Antes de iniciar comprobamos método, duraciones y referencias, conservando el identificador de reintento.
function validateSessionStart(value) {
  const input = objectInput(value, 'inicio de sesión de estudio')
  assertOnlyKeys(
    input,
    [
      'clientRequestId',
      'method',
      'courseId',
      'taskId',
      'plannedDurationSeconds',
      'breakDurationSeconds',
    ],
    'inicio de sesión de estudio',
  )

  const clientRequestId = uuid(
    input.clientRequestId,
    'El identificador de solicitud',
  )
  if (!STUDY_METHODS.has(input.method)) {
    throw new DesktopApiInputError('El método de estudio no es válido.')
  }
  const plannedDurationSeconds = integer(
    input.plannedDurationSeconds,
    'La duración planificada',
    0,
    14_400,
  )
  if (input.method === 'flowtime' && plannedDurationSeconds !== 0) {
    throw new DesktopApiInputError(
      'Flowtime debe usar una duración planificada de 0 segundos.',
    )
  }
  if (input.method !== 'flowtime' && plannedDurationSeconds < 60) {
    throw new DesktopApiInputError(
      'La duración planificada debe ser de al menos 60 segundos.',
    )
  }

  return {
    clientRequestId,
    method: input.method,
    courseId: optionalUuid(input.courseId, 'La asignatura'),
    taskId: optionalUuid(input.taskId, 'La tarea'),
    plannedDurationSeconds,
    breakDurationSeconds:
      input.breakDurationSeconds === undefined
        ? 0
        : integer(input.breakDurationSeconds, 'La pausa', 0, 7_200),
  }
}

// Enviamos una acción permitida; el servidor calcula el tiempo y valida la transición.
function validateSessionTransition(value) {
  const input = objectInput(value, 'transición de estudio')
  assertOnlyKeys(input, ['sessionId', 'action'], 'transición de estudio')
  const sessionId = uuid(input.sessionId, 'El identificador de sesión')
  if (!STUDY_TRANSITIONS.has(input.action)) {
    throw new DesktopApiInputError('La transición de estudio no es válida.')
  }
  return { sessionId, action: input.action }
}

// Solo agregamos los parámetros presentes y dejamos que URLSearchParams los codifique.
function queryString(input) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) query.set(key, String(value))
  }
  const encoded = query.toString()
  return encoded ? `?${encoded}` : ''
}

// Cada capacidad fija su método, su ruta y el validador de los datos que admite.
const operationDefinitions = Object.freeze({
  // La comprobación de disponibilidad no acepta parámetros adicionales.
  'health.get': (value) => {
    validateNoInput(value, 'estado de la API')
    return { method: 'GET', path: '/health' }
  },
  // El ingreso envía únicamente el identificador normalizado y la contraseña.
  'auth.login': (value) => ({
    method: 'POST',
    path: '/auth/login',
    body: validateLogin(value),
  }),
  // La cuenta actual la determina la cookie de la sesión de Electron.
  'auth.me': (value) => {
    validateNoInput(value, 'consulta de sesión')
    return { method: 'GET', path: '/auth/me' }
  },
  // Cerrar sesión se solicita al servidor y no necesita un cuerpo libre.
  'auth.logout': (value) => {
    validateNoInput(value, 'cierre de sesión')
    return { method: 'POST', path: '/auth/logout' }
  },
  // Los datos de cuenta usan una operación propia con los campos permitidos.
  'auth.account.update': (value) => ({
    method: 'PATCH',
    path: '/auth/account',
    body: validateAccountUpdate(value),
  }),
  // El cambio de contraseña conserva un contrato separado del resto del perfil.
  'auth.password.change': (value) => ({
    method: 'POST',
    path: '/auth/password',
    body: validatePasswordChange(value),
  }),
  // Las materias y los pendientes se consultan juntos para preparar los selectores.
  'academic.dashboard': (value) => {
    validateNoInput(value, 'panel académico')
    return { method: 'GET', path: '/academic' }
  },
  // La ruta usa un UUID validado y el cuerpo contiene solo el estado del pendiente.
  'academic.tasks.updateStatus': (value) => {
    const input = validateTaskStatus(value)
    return {
      method: 'PATCH',
      path: `/academic/tasks/${encodeURIComponent(input.taskId)}`,
      body: { status: input.status },
    }
  },
  // La zona horaria forma parte del resumen con el que se dibujan las estadísticas.
  'study.overview': (value) => {
    const input = validateOverview(value)
    return {
      method: 'GET',
      path: `/study/overview${queryString(input)}`,
    }
  },
  // El historial permite filtros acotados, no consultas arbitrarias.
  'study.sessions.list': (value) => {
    const input = validateSessionList(value)
    return {
      method: 'GET',
      path: `/study/sessions${queryString(input)}`,
    }
  },
  // Los eventos se consultan para una sesión concreta cuyo identificador ya se validó.
  'study.sessions.events': (value) => {
    const input = validateSessionReference(value, 'eventos de estudio')
    return {
      method: 'GET',
      path: `/study/sessions/${encodeURIComponent(input.sessionId)}/events`,
    }
  },
  // El inicio incluye el identificador que mantiene seguros los reintentos.
  'study.sessions.start': (value) => ({
    method: 'POST',
    path: '/study/sessions',
    body: validateSessionStart(value),
  }),
  // La transición envía una acción; los segundos estudiados se calculan en la API.
  'study.sessions.transition': (value) => {
    const input = validateSessionTransition(value)
    return {
      method: 'PATCH',
      path: `/study/sessions/${encodeURIComponent(input.sessionId)}`,
      body: { action: input.action },
    }
  },
})

// Los mensajes que vuelven al renderer se acotan y se limpian de caracteres de control.
function cleanText(value, fallback, maximum = 300) {
  if (typeof value !== 'string') return fallback
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  return cleaned ? cleaned.slice(0, maximum) : fallback
}

// Un código de error solo se conserva si tiene el formato que entiende la interfaz.
function cleanCode(value, fallback) {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value)
    ? value
    : fallback
}

// Los errores de formulario tienen límites de campos, mensajes y longitud antes de cruzar el puente.
function cleanFields(value) {
  if (!isPlainObject(value)) return undefined
  const fields = {}
  for (const [key, messages] of Object.entries(value).slice(0, 25)) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key) || !Array.isArray(messages))
      continue
    const cleaned = messages
      .slice(0, 5)
      .map((message) => cleanText(message, '', 200))
      .filter(Boolean)
    if (cleaned.length > 0) fields[key] = cleaned
  }
  return Object.keys(fields).length > 0 ? fields : undefined
}

// Devolvemos errores serializables sin incluir objetos internos ni detalles de la conexión.
function sanitizedError(error) {
  if (error instanceof DesktopApiTimeoutError) {
    return {
      status: 0,
      code: 'REQUEST_TIMEOUT',
      message:
        'Konea tardó demasiado en responder. Comprueba la conexión y vuelve a intentarlo.',
    }
  }
  if (error instanceof DesktopApiInputError) {
    return {
      status: 0,
      code: 'INVALID_DESKTOP_API_INPUT',
      message: cleanText(error.message, 'La solicitud local no es válida.'),
    }
  }

  if (error instanceof DesktopApiResponseError) {
    const envelope = isPlainObject(error.body) ? error.body.error : undefined
    const apiError = isPlainObject(envelope) ? envelope : {}
    const fields = cleanFields(apiError.details?.fields)
    return {
      status:
        Number.isInteger(error.status) &&
        error.status >= 400 &&
        error.status <= 599
          ? error.status
          : 0,
      code: cleanCode(apiError.code, 'REQUEST_FAILED'),
      message: cleanText(
        apiError.message,
        'Konea no pudo completar la solicitud.',
      ),
      ...(fields ? { fields } : {}),
    }
  }

  return {
    status: 0,
    code: 'NETWORK_ERROR',
    message: 'No fue posible conectar con Konea.',
  }
}

// Un cierre sin contenido es válido; un éxito con JSON roto se trata como respuesta inválida.
async function parseResponseBody(response) {
  if (response.status === 204) return null
  try {
    return await response.json()
  } catch {
    if (response.ok) {
      throw new DesktopApiResponseError(502, {
        error: {
          code: 'INVALID_API_RESPONSE',
          message: 'Konea devolvió una respuesta no válida.',
        },
      })
    }
    return {}
  }
}

// El proceso principal usa el fetch de su sesión para conservar la cookie fuera del renderer.
function createDesktopApiClient({
  apiBaseUrl,
  fetchImpl,
  timeoutMs = 20_000,
} = {}) {
  const normalizedBase = normalizeApiBaseUrl(apiBaseUrl)
  if (typeof fetchImpl !== 'function') {
    throw new TypeError(
      'FocusBuddy requiere una implementación fetch asociada a su sesión.',
    )
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new TypeError('El tiempo límite de la API no es válido.')
  }

  // La operación elegida fija método y ruta; el renderer nunca aporta una URL libre.
  async function request(operation, payload) {
    const defineOperation = operationDefinitions[operation]
    if (!Object.hasOwn(operationDefinitions, operation) || !defineOperation) {
      throw new DesktopApiInputError(
        'La operación solicitada no está permitida.',
      )
    }
    const definition = defineOperation(payload)
    const hasBody = definition.body !== undefined
    const controller = new AbortController()
    let timeout
    // El tiempo límite cubre también implementaciones de fetch que no respetan la cancelación.
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        reject(new DesktopApiTimeoutError())
        controller.abort()
      }, timeoutMs)
    })
    // La cookie viaja con la petición y las redirecciones se rechazan para no enviarla a otro origen.
    const perform = async () => {
      const response = await fetchImpl(
        buildApiUrl(normalizedBase, definition.path),
        {
          method: definition.method,
          credentials: 'include',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(hasBody ? { body: JSON.stringify(definition.body) } : {}),
        },
      )
      if (
        !response ||
        typeof response.status !== 'number' ||
        typeof response.ok !== 'boolean' ||
        typeof response.json !== 'function'
      ) {
        throw new Error('Invalid fetch response')
      }
      const body = await parseResponseBody(response)
      if (!response.ok) throw new DesktopApiResponseError(response.status, body)
      return body
    }
    try {
      // El límite incluye la lectura del cuerpo y los fetch que ignoren abort.
      // No repetimos escrituras aquí: el renderer debe reconciliar su resultado.
      return await Promise.race([perform(), deadline])
    } finally {
      clearTimeout(timeout)
    }
  }

  // El resultado del puente se puede serializar y conserva separados los datos y los errores.
  return Object.freeze({
    operations: DESKTOP_API_OPERATIONS,
    async invoke(operation, payload) {
      try {
        return { ok: true, data: await request(operation, payload) }
      } catch (error) {
        return { ok: false, error: sanitizedError(error) }
      }
    },
  })
}

module.exports = {
  DESKTOP_API_OPERATIONS,
  createDesktopApiClient,
}

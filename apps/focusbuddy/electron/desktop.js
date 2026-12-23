'use strict'

// La interfaz usa capacidades del preload; las cookies y la red quedan en el proceso principal.
const bridge = window.focusBuddyDesktop
const api = bridge && typeof bridge === 'object' ? bridge.api : null

// Los métodos ofrecen un ritmo inicial; el bloque real se crea después de validar el formulario.
const METHODS = {
  pomodoro: {
    name: 'Pomodoro',
    focusMinutes: 25,
    breakMinutes: 5,
  },
  pomodoro_extended: {
    name: 'Pomodoro extendido',
    focusMinutes: 50,
    breakMinutes: 10,
  },
  deep_work: {
    name: 'Trabajo profundo',
    focusMinutes: 90,
    breakMinutes: 20,
  },
  flowtime: {
    name: 'Flowtime',
    focusMinutes: 0,
    breakMinutes: 0,
  },
  custom: {
    name: 'Personalizado',
    focusMinutes: 40,
    breakMinutes: 10,
  },
}

// El estado de la API conserva un nombre legible en temporizador e historial.
const STATUS_LABELS = {
  active: 'En curso',
  paused: 'En pausa',
  completed: 'Completada',
  cancelled: 'Cancelada',
}

// Estos valores permiten mostrar la interfaz mientras se leen los ajustes del proceso principal.
const DEFAULT_PREFERENCES = {
  companionEnabled: true,
  companionAlwaysOnTop: true,
  companionCharacter: 'chibi',
  companionCharacterVersion: 1,
  companionScale: 'medium',
  compactMode: false,
  closeToTray: true,
  launchAtLogin: false,
  notificationsEnabled: false,
  motionPreference: 'system',
  reducedMotion: false,
  companionPosition: null,
}

const KUCO_SPRITE_SHEET = './owl-shimeji-provisional.png'
const avatarLibrary = window.FocusBuddyAvatars
const avatarMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
let avatarAnimations = null
let avatarEntrances = null
const preloadDesktopScene = avatarLibrary.createScenePreloader(Image)

const PAGE_TITLES = {
  study: 'Tu espacio de concentración',
  progress: 'Tu progreso de estudio',
  settings: 'Personaliza FocusBuddy',
  account: 'Tu cuenta Konea',
}

const dateTimeFormatter = new Intl.DateTimeFormat('es-CL', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

// Este estado refleja lo último confirmado y las acciones locales todavía en curso.
const state = {
  user: null,
  overview: null,
  overviewReady: false,
  courses: [],
  tasks: [],
  selectedMethod: 'pomodoro',
  customFocusMinutes: 40,
  customBreakMinutes: 10,
  courseId: '',
  taskId: '',
  preferences: { ...DEFAULT_PREFERENCES },
  connectionInfo: null,
  connectionState: 'checking',
  connectionLabel: 'Comprobando Konea…',
  currentTab: 'study',
  sessionSnapshotAt: Date.now(),
  now: Date.now(),
  justCompletedUntil: 0,
  pendingStart: null,
  actionBusy: false,
  taskBusy: false,
  heartbeatBusy: false,
  heartbeatRetryTimer: null,
  syncInFlight: 0,
  lastSyncAt: 0,
  accountBusy: false,
  accountFormDirty: false,
  preferenceBusy: false,
  loadVersion: 0,
  sessionMutationVersion: 0,
  lastDesktopSnapshot: '',
  feedbackTimer: null,
  unsubscribePreferences: null,
}

// Centralizamos las referencias del HTML para no repetir búsquedas durante cada actualización.
function byId(id) {
  return document.getElementById(id)
}

// Concentramos las referencias del HTML para que las funciones de dibujo compartan los mismos controles.
const elements = {
  pageTitle: byId('page-title'),
  connectionPill: byId('connection-pill'),
  connectionLabel: byId('connection-label'),
  refreshButton: byId('refresh-button'),
  globalFeedback: byId('global-feedback'),
  startupOverlay: byId('startup-overlay'),
  startupLabel: byId('startup-label'),
  sidebarAvatar: byId('sidebar-avatar'),
  sidebarUserName: byId('sidebar-user-name'),
  sidebarUserHandle: byId('sidebar-user-handle'),
  sessionSetup: byId('session-setup'),
  sessionActive: byId('session-active'),
  sessionForm: byId('session-form'),
  customTimes: byId('custom-times'),
  customFocus: byId('custom-focus'),
  customBreak: byId('custom-break'),
  courseSelect: byId('course-select'),
  taskSelect: byId('task-select'),
  taskAction: byId('task-action'),
  taskActionLabel: byId('task-action-label'),
  taskCompleteButton: byId('task-complete-button'),
  previewFocus: byId('preview-focus'),
  previewBreak: byId('preview-break'),
  startButton: byId('start-button'),
  startButtonLabel: byId('start-button-label'),
  activeKicker: byId('active-kicker'),
  activeTitle: byId('active-title'),
  activeStatus: byId('active-status'),
  timerBlock: byId('timer-block'),
  timerValue: byId('timer-value'),
  timerCaption: byId('timer-caption'),
  activeMethod: byId('active-method'),
  activeCourse: byId('active-course'),
  activeBreak: byId('active-break'),
  completionHint: byId('completion-hint'),
  pauseButton: byId('pause-button'),
  resumeButton: byId('resume-button'),
  completeButton: byId('complete-button'),
  cancelButton: byId('cancel-button'),
  buddyCard: document.querySelector('.buddy-card'),
  buddyImage: byId('buddy-image'),
  buddyChibi: byId('buddy-chibi'),
  buddyName: byId('buddy-name'),
  buddyCopy: byId('buddy-copy'),
  quickToday: byId('quick-today'),
  quickWeek: byId('quick-week'),
  quickStreak: byId('quick-streak'),
  quickBestStreak: byId('quick-best-streak'),
  progressRefresh: byId('progress-refresh'),
  metricToday: byId('metric-today'),
  metricWeek: byId('metric-week'),
  metricTotal: byId('metric-total'),
  metricSessions: byId('metric-sessions'),
  metricCompleted: byId('metric-completed'),
  metricStreak: byId('metric-streak'),
  metricBest: byId('metric-best'),
  weekTotal: byId('week-total'),
  weekChart: byId('week-chart'),
  courseChart: byId('course-chart'),
  historyList: byId('history-list'),
  progressUnavailable: byId('progress-unavailable'),
  settingsStatus: byId('settings-status'),
  motionPreferenceHint: byId('motion-preference-hint'),
  connectionServer: byId('connection-server'),
  connectionEnvironment: byId('connection-environment'),
  connectionVersion: byId('connection-version'),
  loginCard: byId('login-card'),
  accountCard: byId('account-card'),
  loginForm: byId('login-form'),
  loginIdentifier: byId('login-identifier'),
  loginPassword: byId('login-password'),
  loginError: byId('login-error'),
  loginButton: byId('login-button'),
  logoutButton: byId('logout-button'),
  accountAvatar: byId('account-avatar'),
  accountName: byId('account-name'),
  accountHandle: byId('account-handle'),
  accountEmail: byId('account-email'),
  accountRole: byId('account-role'),
  accountSync: byId('account-sync'),
  accountForm: byId('account-form'),
  accountDisplayName: byId('account-display-name'),
  accountUsername: byId('account-username'),
  accountEmailInput: byId('account-email-input'),
  accountCurrentPassword: byId('account-current-password'),
  accountSave: byId('account-save'),
  accountFeedback: byId('account-feedback'),
  passwordForm: byId('password-form'),
  passwordCurrent: byId('password-current'),
  passwordNew: byId('password-new'),
  passwordConfirmation: byId('password-confirmation'),
  passwordSave: byId('password-save'),
  passwordFeedback: byId('password-feedback'),
  accountCharacter: byId('account-character'),
  accountChibi: byId('account-chibi'),
  avatarPreview: byId('avatar-preview'),
  avatarPreviewImage: byId('avatar-preview-image'),
  avatarPreviewScene: byId('avatar-preview-scene'),
}

// Los datos de cuenta y de la API se escriben como texto, sin interpretarlos como HTML.
function text(element, value) {
  if (!element) return
  element.textContent =
    value === null || value === undefined ? '' : String(value)
}

// Las cifras que faltan o no son válidas se muestran con un valor seguro.
function finiteNumber(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

// Un bloque de datos ausente no debe romper el dibujo de listas o estadísticas.
function asArray(value) {
  return Array.isArray(value) ? value : []
}

// Aceptamos el contenido directo o el sobre con nombre que usa la API para este recurso.
function unwrap(value, key) {
  if (value && typeof value === 'object' && key in value) return value[key]
  return value
}

// Extraemos el estado HTTP sin asumir que el error tenga todas sus propiedades.
function errorStatus(error) {
  const candidate = Number(error && (error.status ?? error.statusCode))
  return Number.isFinite(candidate) ? candidate : null
}

// El código permite distinguir conflictos de sesión de una caída de conexión.
function errorCode(error) {
  return typeof error?.code === 'string' ? error.code.toUpperCase() : ''
}

// Una sesión revocada debe limpiar la cuenta local aunque el puente haya reconstruido el error.
function isUnauthorized(error) {
  const code = errorCode(error)
  return (
    errorStatus(error) === 401 ||
    code === 'UNAUTHORIZED' ||
    code === 'SESSION_EXPIRED' ||
    code === 'AUTH_REQUIRED' ||
    code === 'AUTHENTICATION_REQUIRED' ||
    code === 'INVALID_SESSION'
  )
}

// Los fallos de transporte se muestran distintos de los errores de formulario o permisos.
function isConnectionError(error) {
  const status = errorStatus(error)
  const code = errorCode(error)
  if (code === 'INVALID_DESKTOP_API_INPUT') return false
  if (status === 0 || (status !== null && status >= 500)) return true
  if (
    code.includes('NETWORK') ||
    code.includes('OFFLINE') ||
    code.includes('TIMEOUT') ||
    code.includes('CONNECTION') ||
    code.includes('ECONN')
  ) {
    return true
  }
  return status === null
}

// Perder la respuesta no demuestra que el servidor rechazara el inicio de estudio.
function isAmbiguousStartError(error) {
  const status = errorStatus(error)
  if (errorCode(error) === 'INVALID_DESKTOP_API_INPUT') return false
  return (
    status === null ||
    status === 0 ||
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status >= 500
  )
}

// Usamos el mensaje recibido si es utilizable; en otro caso mostramos una explicación breve.
function readableError(error, fallback = 'No pudimos completar la acción.') {
  return error instanceof Error && error.message ? error.message : fallback
}

// El reloj se presenta en minutos y segundos sin alterar el tiempo guardado en Konea.
function formatTimer(totalSeconds) {
  const safeSeconds = Math.max(0, Math.floor(finiteNumber(totalSeconds)))
  const hours = Math.floor(safeSeconds / 3600)
  const minutes = Math.floor((safeSeconds % 3600) / 60)
  const seconds = safeSeconds % 60
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

// Las estadísticas usan una duración legible en lugar del contador de segundos.
function formatDuration(totalSeconds) {
  const minutes = Math.max(0, Math.round(finiteNumber(totalSeconds) / 60))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const remainder = minutes % 60
  return remainder ? `${hours} h ${remainder} min` : `${hours} h`
}

// El historial se muestra con la fecha local del equipo y el formato del alumno.
function formatSessionDate(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Fecha no disponible'
  return dateTimeFormatter.format(date)
}

// Las iniciales cubren las cuentas que aún no tienen foto de perfil.
function initials(user) {
  const source = String(user?.displayName || user?.username || '?').trim()
  const parts = source.split(/\s+/).filter(Boolean)
  return (
    parts
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('') || '?'
  )
}

// Este identificador permite reintentar un inicio sin crear dos sesiones.
function createClientRequestId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (value) =>
    value.toString(16).padStart(2, '0'),
  ).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// Solo consideramos actual una sesión activa o pausada del resumen recibido.
function currentSession() {
  const candidate = state.overview?.activeSession
  if (!candidate || !['active', 'paused'].includes(candidate.status))
    return null
  return candidate
}

// Estimamos el reloj entre respuestas; el tiempo definitivo sigue siendo el de la API.
function elapsedSeconds(session) {
  if (!session) return 0
  const atSnapshot = Math.max(
    0,
    finiteNumber(
      session.effectiveFocusedSeconds ??
        session.accumulatedFocusedSeconds ??
        session.focusedSeconds,
    ),
  )
  if (session.status !== 'active') return atSnapshot
  return (
    atSnapshot +
    Math.max(0, Math.floor((state.now - state.sessionSnapshotAt) / 1000))
  )
}

// Flowtime cuenta hacia arriba; los bloques con duración muestran cuánto falta.
function timerDetails(session) {
  if (!session) {
    return { value: 0, finished: false, flowtime: false }
  }
  const elapsed = elapsedSeconds(session)
  const flowtime = session.method === 'flowtime'
  const remaining = Math.max(
    0,
    finiteNumber(session.plannedDurationSeconds) - elapsed,
  )
  return {
    value: flowtime ? elapsed : remaining,
    finished: !flowtime && remaining === 0,
    flowtime,
  }
}

// Cada método conserva su nombre y ritmo predefinido para la vista de estudio.
function methodDefinition() {
  return METHODS[state.selectedMethod] || METHODS.pomodoro
}

// Tomamos los tiempos del método o del formulario personalizado, según la elección actual.
function selectedDurations() {
  const definition = methodDefinition()
  if (state.selectedMethod === 'custom') {
    return {
      focusMinutes: state.customFocusMinutes,
      breakMinutes: state.customBreakMinutes,
    }
  }
  return {
    focusMinutes: definition.focusMinutes,
    breakMinutes: definition.breakMinutes,
  }
}

// El renderer llama capacidades con nombre y reconstruye los errores del puente en su propio contexto.
async function callApi(name, ...args) {
  if (!api || typeof api[name] !== 'function') {
    const error = new Error(
      `La integración de escritorio no expone api.${name}.`,
    )
    error.code = 'DESKTOP_BRIDGE_UNAVAILABLE'
    throw error
  }
  const result = await api[name](...args)
  if (!result || typeof result !== 'object' || !Object.hasOwn(result, 'ok')) {
    return result
  }
  if (result.ok === true) return result.data

  // Crear Error aquí conserva status/code/fields en el mundo del renderer.
  // Un Error lanzado desde preload los perdería al atravesar contextBridge.
  const payload =
    result.error && typeof result.error === 'object' ? result.error : {}
  const error = new Error(
    typeof payload.message === 'string'
      ? payload.message
      : 'Konea no pudo completar la solicitud.',
  )
  if (Number.isInteger(payload.status)) error.status = payload.status
  if (typeof payload.code === 'string') error.code = payload.code
  if (payload.fields && typeof payload.fields === 'object') {
    error.fields = payload.fields
  }
  throw error
}

// El indicador distingue comprobación, conexión disponible y desconexión sin ocultar el estado actual.
function setConnection(connectionState, label) {
  state.connectionState = connectionState
  state.connectionLabel = label
  if (elements.connectionPill)
    elements.connectionPill.dataset.state = connectionState
  text(elements.connectionLabel, label)
  text(
    elements.accountSync,
    connectionState === 'online'
      ? 'Conectada'
      : connectionState === 'degraded'
        ? 'Con información parcial'
        : connectionState === 'checking'
          ? 'Comprobando'
          : 'Sin conexión',
  )
}

// Un aviso nuevo reemplaza al anterior y cancela su espera si era temporal.
function showFeedback(message, tone = 'info', options = {}) {
  if (state.feedbackTimer) {
    window.clearTimeout(state.feedbackTimer)
    state.feedbackTimer = null
  }
  text(elements.globalFeedback, message)
  elements.globalFeedback.dataset.tone = tone
  elements.globalFeedback.hidden = !message
  if (message && options.temporary) {
    state.feedbackTimer = window.setTimeout(() => {
      elements.globalFeedback.hidden = true
      state.feedbackTimer = null
    }, options.duration || 6000)
  }
}

// El compañero flotante recibe un resumen de presentación, sin formularios ni datos sensibles.
function desktopSnapshot(kind) {
  if (kind === 'offline') {
    return {
      status: 'offline',
      sessionId: null,
      title: 'Konea no está disponible',
      course: null,
      timerLabel: '--:--',
      timerFinished: false,
      avatarScene: 'idle',
    }
  }

  const session = currentSession()
  if (!state.user || !session) {
    return {
      status: kind === 'completed' ? 'completed' : 'idle',
      sessionId: null,
      title: kind === 'completed' ? 'Sesión completada' : 'Listo para estudiar',
      course: null,
      timerLabel: '--:--',
      timerFinished: false,
      avatarScene: kind === 'completed' ? currentAvatarScene() : 'idle',
    }
  }

  const timer = timerDetails(session)
  return {
    status: session.status,
    sessionId: typeof session.id === 'string' ? session.id : null,
    title: session.task?.title || session.course?.name || 'Sesión libre',
    course: session.course?.name || null,
    timerLabel: formatTimer(timer.value),
    timerFinished: timer.finished,
    avatarScene: currentAvatarScene(),
  }
}

// Solo notificamos cambios del resumen y aislamos un fallo del puente de la vista principal.
function sendDesktopSnapshot(kind, force = false) {
  if (!bridge || typeof bridge.updateSessionState !== 'function') return
  const snapshot = desktopSnapshot(kind)
  const serialized = JSON.stringify(snapshot)
  if (!force && serialized === state.lastDesktopSnapshot) return
  state.lastDesktopSnapshot = serialized
  try {
    const result = bridge.updateSessionState(snapshot)
    if (result && typeof result.catch === 'function') result.catch(() => {})
  } catch {
    // Si falta el preload esperado, el fallo del compañero no debe inutilizar esta ventana.
  }
}

// Conservamos el bloque conocido y avisamos que la conexión no permite confirmar cambios.
function markOffline(message) {
  state.overviewReady = false
  setConnection('offline', 'Konea sin conexión')
  sendDesktopSnapshot('offline', true)
  if (message) showFeedback(message, 'error')
  renderSession()
}

// Limpiamos cuenta, tareas y datos de estudio al perder o cerrar la sesión.
function clearSensitiveSession(options = {}) {
  clearHeartbeatRetry()
  state.user = null
  state.overview = null
  state.overviewReady = false
  state.courses = []
  state.tasks = []
  state.courseId = ''
  state.taskId = ''
  state.pendingStart = null
  state.justCompletedUntil = 0
  state.loadVersion += 1
  state.sessionMutationVersion += 1
  state.accountFormDirty = false
  for (const input of [
    elements.accountCurrentPassword,
    elements.passwordCurrent,
    elements.passwordNew,
    elements.passwordConfirmation,
  ]) {
    if (input) input.value = ''
  }
  text(elements.accountFeedback, '')
  text(elements.passwordFeedback, '')
  renderAccount()
  renderAcademicOptions()
  renderSession()
  renderProgress()
  sendDesktopSnapshot('idle', true)
  if (options.selectAccount !== false)
    selectTab('account', { allowUnauthenticated: true })
}

// Una sesión inválida devuelve a la cuenta y evita seguir mostrando datos del usuario anterior.
function expireSession() {
  clearSensitiveSession()
  setConnection('online', 'Sesión expirada')
  showFeedback(
    'Tu sesión de Konea expiró. Ingresa nuevamente para continuar.',
    'warning',
  )
}

// La respuesta decide si hay que pedir ingreso, marcar desconexión o mostrar un aviso recuperable.
function handleApiFailure(error, scope) {
  if (isUnauthorized(error)) {
    expireSession()
    return
  }
  if (scope === 'academic') {
    setConnection('degraded', 'Datos académicos pendientes')
    showFeedback(
      `No pudimos actualizar materias y tareas: ${readableError(error)}`,
      'warning',
    )
    return
  }
  if (isConnectionError(error) || scope === 'overview' || scope === 'health') {
    markOffline(`No pudimos conectar con Konea: ${readableError(error)}`)
    return
  }
  showFeedback(readableError(error), 'error')
}

// Las pestañas cambian el panel visible y sus estados accesibles, respetando si hace falta una cuenta.
function selectTab(tabName, options = {}) {
  const requested = PAGE_TITLES[tabName] ? tabName : 'study'
  const requiresAccount = requested === 'study' || requested === 'progress'
  const next =
    !state.user && requiresAccount && !options.allowUnauthenticated
      ? 'account'
      : requested
  state.currentTab = next

  for (const button of document.querySelectorAll('[data-tab]')) {
    const active = button.dataset.tab === next
    button.classList.toggle('is-active', active)
    button.setAttribute('aria-selected', active ? 'true' : 'false')
    button.tabIndex = active ? 0 : -1
  }
  for (const panel of document.querySelectorAll('[data-panel]')) {
    panel.hidden = panel.dataset.panel !== next
  }
  text(elements.pageTitle, PAGE_TITLES[next])

  if (next !== requested) {
    showFeedback(
      'Inicia sesión con tu cuenta Konea para abrir ese espacio.',
      'warning',
    )
  }
  if (next === 'progress') renderProgress()
  if (next === 'settings') renderPreferences()
  if (next === 'account') renderAccount()
  syncAvatarAnimations()
}

// Alternamos el ingreso y los datos de la cuenta según la sesión que Konea confirmó.
function renderAccount() {
  const user = state.user
  elements.loginCard.hidden = Boolean(user)
  elements.accountCard.hidden = !user

  if (!user) {
    text(elements.sidebarAvatar, '?')
    text(elements.sidebarUserName, 'Sin sesión')
    text(elements.sidebarUserHandle, 'Inicia sesión para estudiar')
    return
  }

  const displayName = user.displayName || user.username || 'Estudiante Konea'
  const username = user.username ? `@${user.username}` : 'Cuenta Konea'
  const userInitials = initials(user)
  text(elements.sidebarAvatar, userInitials)
  text(elements.sidebarUserName, displayName)
  text(elements.sidebarUserHandle, username)
  text(elements.accountAvatar, userInitials)
  text(elements.accountName, displayName)
  text(elements.accountHandle, username)
  text(elements.accountEmail, user.email || 'No disponible')
  text(elements.accountRole, roleLabel(user.role))
  if (!state.accountFormDirty) {
    if (elements.accountDisplayName)
      elements.accountDisplayName.value = user.displayName || ''
    if (elements.accountUsername)
      elements.accountUsername.value = user.username || ''
    if (elements.accountEmailInput)
      elements.accountEmailInput.value = user.email || ''
  }
  for (const form of [elements.accountForm, elements.passwordForm]) {
    if (!form) continue
    for (const input of form.querySelectorAll('input, button'))
      input.disabled = state.accountBusy || state.actionBusy
  }
  elements.logoutButton.disabled = state.accountBusy || state.actionBusy
}

// Convertimos los roles internos a las etiquetas que entiende el usuario.
function roleLabel(role) {
  if (role === 'admin') return 'Administración'
  if (role === 'moderator') return 'Moderación'
  return 'Estudiante'
}

// Solo ofrecemos asignaturas activas para vincular una nueva sesión de estudio.
function activeCourses() {
  return state.courses.filter((course) => course && course.active !== false)
}

// La selección muestra pendientes compatibles con la materia y omite los ya completados.
function availableTasks() {
  const activeIds = new Set(activeCourses().map((course) => course.id))
  return state.tasks.filter(
    (task) =>
      task &&
      task.status !== 'completed' &&
      (!task.courseId || activeIds.has(task.courseId)) &&
      (!state.courseId || !task.courseId || task.courseId === state.courseId),
  )
}

// Creamos las opciones con texto para que los nombres recibidos no se interpreten como HTML.
function createOption(value, label) {
  const option = document.createElement('option')
  option.value = value
  option.textContent = label
  return option
}

// Al actualizar materias y tareas conservamos una selección que siga siendo válida.
function renderAcademicOptions() {
  const courseOptions = [createOption('', 'Sesión libre')]
  for (const course of activeCourses()) {
    const suffix = course.section ? ` · ${course.section}` : ''
    courseOptions.push(
      createOption(course.id, `${course.name || 'Asignatura'}${suffix}`),
    )
  }
  elements.courseSelect.replaceChildren(...courseOptions)
  if (activeCourses().some((course) => course.id === state.courseId)) {
    elements.courseSelect.value = state.courseId
  } else {
    state.courseId = ''
    elements.courseSelect.value = ''
  }

  const taskOptions = [createOption('', 'Sin tarea vinculada')]
  const filteredTasks = availableTasks()
  for (const task of filteredTasks) {
    taskOptions.push(createOption(task.id, task.title || 'Tarea sin título'))
  }
  elements.taskSelect.replaceChildren(...taskOptions)
  if (filteredTasks.some((task) => task.id === state.taskId)) {
    elements.taskSelect.value = state.taskId
  } else {
    state.taskId = ''
    elements.taskSelect.value = ''
  }

  const academicAvailable = state.courses.length > 0 || state.tasks.length > 0
  elements.courseSelect.disabled = state.actionBusy || !state.user
  elements.taskSelect.disabled = state.actionBusy || !state.user
  elements.courseSelect.title = academicAvailable
    ? ''
    : 'No hay materias activas'
  elements.taskSelect.title = academicAvailable
    ? ''
    : 'No hay tareas pendientes'
}

// El formulario refleja el método escogido antes de iniciar un bloque real.
function renderMethodPreview() {
  const durations = selectedDurations()
  elements.customTimes.hidden = state.selectedMethod !== 'custom'
  if (state.selectedMethod === 'flowtime') {
    text(elements.previewFocus, 'Sin límite de tiempo')
    text(elements.previewBreak, 'Finaliza cuando pierdas el estado de flujo')
  } else {
    text(
      elements.previewFocus,
      Number.isFinite(durations.focusMinutes)
        ? `${durations.focusMinutes} min de enfoque`
        : 'Define la duración del enfoque',
    )
    text(
      elements.previewBreak,
      !Number.isFinite(durations.breakMinutes)
        ? 'Define la duración de la pausa'
        : durations.breakMinutes > 0
          ? `${durations.breakMinutes} min de pausa sugerida`
          : 'Sin pausa programada',
    )
  }
}

// El panel pasa del formulario al temporizador y habilita solo las acciones del estado actual.
function renderSession() {
  const session = currentSession()
  renderTaskAction()
  elements.sessionSetup.hidden = Boolean(session)
  elements.sessionActive.hidden = !session

  if (!session) {
    renderMethodPreview()
    const canStart =
      Boolean(state.user) &&
      state.overviewReady &&
      state.connectionState !== 'offline' &&
      !state.actionBusy &&
      !state.accountBusy
    elements.startButton.disabled = !canStart
    text(
      elements.startButtonLabel,
      state.actionBusy
        ? 'Iniciando…'
        : !state.user
          ? 'Inicia sesión para comenzar'
          : !state.overviewReady
            ? 'Comprueba tu sesión para comenzar'
            : 'Comenzar sesión',
    )
    renderAvatar()
    if (state.connectionState === 'offline') sendDesktopSnapshot('offline')
    else if (Date.now() < state.justCompletedUntil)
      sendDesktopSnapshot('completed')
    else sendDesktopSnapshot('idle')
    return
  }

  const timer = timerDetails(session)
  const paused = session.status === 'paused'
  text(
    elements.activeKicker,
    paused
      ? 'Sesión en pausa'
      : timer.finished
        ? 'Bloque cumplido'
        : 'Concentración en curso',
  )
  text(
    elements.activeTitle,
    session.task?.title || session.course?.name || 'Sesión libre',
  )
  text(elements.activeStatus, STATUS_LABELS[session.status] || 'En curso')
  elements.activeStatus.dataset.state = session.status
  text(elements.timerValue, formatTimer(timer.value))
  text(
    elements.timerCaption,
    timer.flowtime
      ? 'tiempo concentrado'
      : timer.finished
        ? 'objetivo alcanzado'
        : 'tiempo restante',
  )
  elements.timerBlock.classList.toggle('is-finished', timer.finished)
  elements.timerBlock.setAttribute(
    'aria-label',
    timer.flowtime
      ? `${formatDuration(timer.value)} transcurridos`
      : `${formatDuration(timer.value)} restantes`,
  )
  text(
    elements.activeMethod,
    METHODS[session.method]?.name || 'Método de estudio',
  )
  text(elements.activeCourse, session.course?.name || 'Sin asignatura')
  const breakSeconds = Math.max(0, finiteNumber(session.breakDurationSeconds))
  text(
    elements.activeBreak,
    breakSeconds > 0
      ? `Pausa sugerida: ${formatDuration(breakSeconds)}`
      : 'Sin pausa sugerida',
  )
  elements.activeBreak.hidden = breakSeconds === 0
  elements.completionHint.hidden = !timer.finished || paused
  elements.pauseButton.hidden = paused
  elements.resumeButton.hidden = !paused

  const disableControls =
    state.actionBusy || state.accountBusy || state.connectionState === 'offline'
  for (const control of [
    elements.pauseButton,
    elements.resumeButton,
    elements.completeButton,
    elements.cancelButton,
  ]) {
    control.disabled = disableControls
  }

  renderAvatar()
  if (state.connectionState === 'offline') sendDesktopSnapshot('offline')
  else sendDesktopSnapshot()
}

// La pose prioriza desconexión y celebración antes de reflejar el bloque de estudio.
function avatarMood() {
  if (state.connectionState === 'offline') return 'offline'
  if (Date.now() < state.justCompletedUntil) return 'completed'
  const session = currentSession()
  if (session?.status === 'active') return 'focus'
  if (session?.status === 'paused') return 'paused'
  return 'idle'
}

// La elección guardada permite usar el chibi o conservar a Kuco como alternativa.
function selectedCharacter() {
  return state.preferences.companionCharacter === 'kuco' ? 'kuco' : 'chibi'
}

// El tiempo y el método eligen la escena sin cambiar el avance de la sesión.
function currentAvatarScene() {
  const mood = avatarMood()
  if (mood === 'completed' && Date.now() > state.justCompletedUntil - 3_000)
    return 'clapping'
  const session = currentSession()
  return avatarLibrary.sceneForSession({
    mood,
    method: session?.method,
    focusedSeconds: elapsedSeconds(session),
  })
}

// Traducimos el frame del controlador a la imagen o al recorte del búho.
function drawAnimatedAvatar(container, image, snapshot) {
  const [character, mood] = snapshot.state.split(':')
  applyCharacterFrame(container, image, {
    character,
    mood,
    frameIndex: character === 'kuco' ? snapshot.frame : 0,
    chibiSource: character === 'chibi' ? snapshot.frame : null,
  })
  if (container) container.dataset.blinking = String(snapshot.blinking)
}

// Creamos un controlador por vista una sola vez, evitando reiniciar cada parpadeo.
function ensureAvatarAnimations() {
  if (avatarAnimations) return
  // Cada contenedor conserva su propio callback para dibujar el frame correspondiente.
  const create = (container, image) =>
    window.FocusBuddyAnimation.createAnimator({
      animations: avatarLibrary.animations,
      initialState: 'chibi:idle',
      onFrame: (snapshot) => drawAnimatedAvatar(container, image, snapshot),
    })
  avatarAnimations = {
    study: create(elements.buddyImage, elements.buddyChibi),
    account: create(elements.accountCharacter, elements.accountChibi),
    preview: create(elements.avatarPreview, elements.avatarPreviewImage),
  }
  avatarEntrances = Object.fromEntries(
    [
      ['study', elements.buddyImage, 'buddy'],
      ['account', elements.accountCharacter, 'account'],
      ['preview', elements.avatarPreview, 'preview'],
    ].map(([key, container, prefix]) => [
      key,
      window.FocusBuddyEntrance.createEntrance({
        element: byId(`${prefix}-entrance`),
        image: byId(`${prefix}-entrance-image`),
        frames: avatarLibrary.entranceFrames,
        onPhaseChange(snapshot) {
          container.dataset.entrance = snapshot.phase
          avatarAnimations[key].update({ enabled: !snapshot.playing })
        },
      }),
    ]),
  )
}

// Un cambio de preferencias reutiliza los controladores que ya están activos.
function syncAvatarAnimations() {
  renderAvatar()
}

// Las entradas y los parpadeos liberan sus temporizadores al cerrar la página.
function disposeAvatarAnimations() {
  for (const entrance of Object.values(avatarEntrances ?? {}))
    entrance.dispose()
  for (const animation of Object.values(avatarAnimations ?? {}))
    animation.dispose()
}

// Solo cambia la imagen cuando cambia el dibujo, manteniendo el nombre accesible del personaje.
function applyCharacterFrame(
  container,
  chibiImage,
  { character, mood, frameIndex, chibiSource, label },
) {
  if (!container) return
  container.dataset.character = character
  container.dataset.mood = mood
  container.dataset.frame = String(frameIndex % 4)
  if (label) container.setAttribute('aria-label', label)
  if (
    character === 'chibi' &&
    chibiImage &&
    chibiSource &&
    chibiImage.getAttribute('src') !== chibiSource
  ) {
    chibiImage.setAttribute('src', chibiSource)
  }
}

// Coordinamos escena, precarga y entrada con la pestaña visible y las preferencias de movimiento.
function renderAvatar() {
  ensureAvatarAnimations()
  const mood = avatarMood()
  const reduced = window.FocusBuddyMotion.resolveMotionPolicy(
    state.preferences,
    avatarMotionQuery.matches,
  )
  const character = selectedCharacter()
  const scene = currentAvatarScene()
  const visible = document.visibilityState !== 'hidden'
  const entranceVisible = visible && elements.startupOverlay.hidden
  const previewScene = elements.avatarPreviewScene.value
  let preloadScene = null
  if (visible) {
    if (state.currentTab === 'settings') preloadScene = previewScene
    else if (character === 'chibi' && state.currentTab === 'study')
      preloadScene = scene
    else if (character === 'chibi' && state.currentTab === 'account')
      preloadScene = 'idle'
  }
  preloadDesktopScene(preloadScene)
  elements.buddyCard.dataset.mood = mood

  const presentation = {
    idle: ['Estoy listo cuando tú lo estés.', 'está disponible y esperando'],
    focus: ['Modo concentración activado.', 'estudia durante la sesión activa'],
    paused: ['Respira. Retomamos cuando quieras.', 'descansa durante la pausa'],
    completed: [
      '¡Buen trabajo! Sumaste una nueva sesión.',
      'celebra la sesión completada',
    ],
    offline: [
      'No encuentro Konea. Tu bloque no se modificará.',
      'espera a que vuelva la conexión',
    ],
  }[mood]
  const characterName = character === 'kuco' ? 'Kuco' : 'FocusBuddy'

  avatarAnimations.study.update({
    state: character === 'kuco' ? 'kuco:idle' : `chibi:${scene}`,
    visible: visible && state.currentTab === 'study',
    reducedMotion: reduced,
  })
  elements.buddyImage.setAttribute(
    'aria-label',
    `${characterName} ${presentation[1]}`,
  )
  avatarAnimations.account.update({
    state: `${character}:idle`,
    visible: visible && state.currentTab === 'account',
    reducedMotion: reduced,
  })
  avatarAnimations.preview.update({
    state: `chibi:${previewScene}`,
    visible: visible && state.currentTab === 'settings',
    reducedMotion: reduced,
  })
  avatarEntrances.study.update({
    visible: entranceVisible && state.currentTab === 'study',
    enabled: character === 'chibi',
    reducedMotion: reduced,
  })
  avatarEntrances.account.update({
    visible: entranceVisible && state.currentTab === 'account',
    enabled: character === 'chibi',
    reducedMotion: reduced,
  })
  avatarEntrances.preview.update({
    visible: entranceVisible && state.currentTab === 'settings',
    reducedMotion: reduced,
  })

  text(elements.buddyName, characterName)
  text(elements.buddyCopy, presentation[0])
}

// Las tarjetas pequeñas usan el último resumen confirmado y muestran espera si aún falta.
function renderQuickMetrics() {
  const stats = state.overview?.stats
  if (!stats) {
    for (const element of [
      elements.quickToday,
      elements.quickWeek,
      elements.quickStreak,
    ]) {
      text(element, '—')
    }
    text(elements.quickBestStreak, 'Mejor: —')
    return
  }
  text(elements.quickToday, formatDuration(stats.todayFocusedSeconds))
  text(elements.quickWeek, formatDuration(stats.weekFocusedSeconds))
  text(elements.quickStreak, `${finiteNumber(stats.currentStreakDays)} días`)
  text(
    elements.quickBestStreak,
    `Mejor: ${finiteNumber(stats.bestStreakDays)} días`,
  )
}

// Un historial o gráfico vacío explica su estado sin fabricar estadísticas.
function emptyState(message) {
  const element = document.createElement('p')
  element.className = 'empty-state'
  element.textContent = message
  return element
}

// Las barras comparan los días del resumen y conservan un texto con su duración.
function renderWeekChart(days) {
  elements.weekChart.replaceChildren()
  if (!days.length) {
    elements.weekChart.replaceChildren(
      emptyState('Completa tu primera sesión para visualizar tu ritmo.'),
    )
    return
  }
  const maxSeconds = Math.max(
    1,
    ...days.map((day) => finiteNumber(day.focusedSeconds)),
  )
  const rows = []
  for (const day of days.slice(0, 7)) {
    const seconds = Math.max(0, finiteNumber(day.focusedSeconds))
    const height = Math.max(
      seconds > 0 ? 8 : 2,
      Math.round((seconds / maxSeconds) * 100),
    )
    const date = new Date(`${day.date}T12:00:00`)
    const weekday = Number.isNaN(date.getTime())
      ? 'día'
      : date.toLocaleDateString('es-CL', { weekday: 'short' }).replace('.', '')
    const weekdayLong = Number.isNaN(date.getTime())
      ? 'Día'
      : date.toLocaleDateString('es-CL', { weekday: 'long' })
    const row = document.createElement('div')
    row.className = 'week-bar'
    row.setAttribute(
      'aria-label',
      `${weekdayLong}: ${formatDuration(seconds)}, ${finiteNumber(day.sessions)} sesiones`,
    )
    const value = document.createElement('strong')
    value.textContent = seconds > 0 ? String(Math.round(seconds / 60)) : '–'
    const bar = document.createElement('i')
    bar.setAttribute('aria-hidden', 'true')
    bar.style.setProperty('--bar-height', `${height}%`)
    const label = document.createElement('span')
    label.textContent = weekday
    row.append(value, bar, label)
    rows.push(row)
  }
  elements.weekChart.replaceChildren(...rows)
}

// Mostramos qué asignaturas acumulan tiempo según el resumen de sesiones completadas.
function renderCourseChart(courses) {
  elements.courseChart.replaceChildren()
  if (!courses.length) {
    elements.courseChart.replaceChildren(
      emptyState('Vincula una asignatura para comparar el tiempo de estudio.'),
    )
    return
  }
  const selected = courses.slice(0, 6)
  const maxSeconds = Math.max(
    1,
    ...selected.map((course) => finiteNumber(course.focusedSeconds)),
  )
  const rows = []
  for (const course of selected) {
    const seconds = Math.max(0, finiteNumber(course.focusedSeconds))
    const width = Math.max(3, Math.round((seconds / maxSeconds) * 100))
    const row = document.createElement('div')
    row.className = 'course-row'
    const heading = document.createElement('p')
    const name = document.createElement('strong')
    name.textContent = course.courseName || 'Sin asignatura'
    const duration = document.createElement('span')
    duration.textContent = formatDuration(seconds)
    heading.append(name, duration)
    const track = document.createElement('span')
    track.className = 'course-track'
    const bar = document.createElement('i')
    bar.setAttribute('aria-hidden', 'true')
    bar.style.setProperty('--bar-width', `${width}%`)
    track.append(bar)
    const sessions = document.createElement('small')
    const count = finiteNumber(course.sessions)
    sessions.textContent = `${count} ${count === 1 ? 'sesión' : 'sesiones'}`
    row.append(heading, track, sessions)
    rows.push(row)
  }
  elements.courseChart.replaceChildren(...rows)
}

// Reconstruimos el historial con fechas, método y duración recibidos de Konea.
function renderHistory(sessions) {
  elements.historyList.replaceChildren()
  if (!sessions.length) {
    elements.historyList.replaceChildren(
      emptyState('Aún no tienes sesiones registradas.'),
    )
    return
  }
  const rows = []
  for (const session of sessions.slice(0, 8)) {
    const row = document.createElement('div')
    row.className = 'history-row'
    const mark = document.createElement('span')
    mark.className = 'history-mark'
    mark.dataset.state = session.status || 'unknown'
    mark.setAttribute('aria-hidden', 'true')
    mark.textContent = session.status === 'completed' ? '✓' : '•'

    const copy = document.createElement('div')
    copy.className = 'history-copy'
    const title = document.createElement('strong')
    title.textContent =
      session.task?.title || session.course?.name || 'Sin asignatura'
    const detail = document.createElement('small')
    detail.textContent = `${METHODS[session.method]?.name || 'Sesión'} · ${formatSessionDate(session.startedAt)}`
    copy.append(title, detail)

    const duration = document.createElement('span')
    duration.className = 'history-duration'
    duration.textContent = formatDuration(session.effectiveFocusedSeconds)
    const status = document.createElement('small')
    status.className = 'history-status'
    status.textContent = STATUS_LABELS[session.status] || 'Registrada'
    row.append(mark, copy, duration, status)
    rows.push(row)
  }
  elements.historyList.replaceChildren(...rows)
}

// Agrupamos tarjetas, gráficos e historial para que todos usen el mismo resumen.
function renderProgress() {
  const overview = state.overview
  const stats = overview?.stats
  elements.progressUnavailable.hidden = Boolean(overview)
  if (!overview || !stats) {
    for (const element of [
      elements.metricToday,
      elements.metricWeek,
      elements.metricTotal,
      elements.metricSessions,
      elements.metricStreak,
      elements.weekTotal,
    ]) {
      text(element, '—')
    }
    text(elements.metricCompleted, '— completadas')
    text(elements.metricBest, 'Mejor: —')
    renderWeekChart([])
    renderCourseChart([])
    renderHistory([])
    return
  }

  text(elements.metricToday, formatDuration(stats.todayFocusedSeconds))
  text(elements.metricWeek, formatDuration(stats.weekFocusedSeconds))
  text(elements.metricTotal, formatDuration(stats.totalFocusedSeconds))
  text(elements.metricSessions, finiteNumber(stats.totalSessions))
  text(
    elements.metricCompleted,
    `${finiteNumber(stats.completedSessions)} completadas`,
  )
  text(elements.metricStreak, `${finiteNumber(stats.currentStreakDays)} días`)
  text(elements.metricBest, `Mejor: ${finiteNumber(stats.bestStreakDays)} días`)
  text(elements.weekTotal, formatDuration(stats.weekFocusedSeconds))
  renderWeekChart(asArray(overview.byDay))
  renderCourseChart(asArray(overview.byCourse))
  renderHistory(asArray(overview.recentSessions))
}

// Las preferencias locales se acotan antes de reflejarlas en controles o animaciones.
function normalizePreferences(value) {
  const source = value && typeof value === 'object' ? value : {}
  const normalized = { ...DEFAULT_PREFERENCES }
  for (const key of [
    'companionEnabled',
    'companionAlwaysOnTop',
    'compactMode',
    'closeToTray',
    'launchAtLogin',
    'notificationsEnabled',
    'reducedMotion',
  ]) {
    if (typeof source[key] === 'boolean') normalized[key] = source[key]
  }
  normalized.motionPreference =
    window.FocusBuddyMotion.resolveMotionPreference(source)
  normalized.reducedMotion = normalized.motionPreference === 'reduced'
  if (['small', 'medium', 'large'].includes(source.companionScale)) {
    normalized.companionScale = source.companionScale
  }
  if (['kuco', 'chibi'].includes(source.companionCharacter)) {
    normalized.companionCharacter = source.companionCharacter
  }
  if (
    source.companionPosition &&
    typeof source.companionPosition === 'object'
  ) {
    normalized.companionPosition = source.companionPosition
  }
  return normalized
}

// Mostramos ajustes del dispositivo y aplicamos la política de movimiento elegida.
function renderPreferences() {
  for (const control of document.querySelectorAll('[data-preference]')) {
    const key = control.dataset.preference
    if (!(key in state.preferences)) continue
    if (control.type === 'checkbox')
      control.checked = Boolean(state.preferences[key])
    else control.value = String(state.preferences[key])
    control.disabled = state.preferenceBusy
  }
  document.body.dataset.motionPreference = state.preferences.motionPreference
  const reduced = window.FocusBuddyMotion.resolveMotionPolicy(
    state.preferences,
    avatarMotionQuery.matches,
  )
  document.body.classList.toggle('reduce-motion', reduced)
  text(
    elements.motionPreferenceHint,
    state.preferences.motionPreference === 'full'
      ? 'Flotación y parpadeo activados solo en FocusBuddy.'
      : state.preferences.motionPreference === 'reduced'
        ? 'Flotación y parpadeo desactivados en FocusBuddy.'
        : avatarMotionQuery.matches
          ? 'Windows reduce las animaciones. Elige Activadas para ver la flotación y el parpadeo en FocusBuddy.'
          : 'La flotación y el parpadeo siguen la preferencia de Windows.',
  )

  const info = state.connectionInfo || {}
  text(
    elements.connectionServer,
    info.apiBaseUrl ||
      info.appUrl ||
      info.url ||
      info.origin ||
      info.server ||
      'Configurado por Konea',
  )
  text(
    elements.connectionEnvironment,
    info.environment ||
      info.mode ||
      (info.isPackaged === false ? 'Desarrollo' : 'Aplicación instalada'),
  )
  text(
    elements.connectionVersion,
    info.version || info.appVersion || 'No disponible',
  )
}

// Después de una actualización completa, cada panel se dibuja desde el mismo estado local.
function renderAll() {
  renderAccount()
  renderAcademicOptions()
  renderSession()
  renderQuickMetrics()
  renderProgress()
  renderPreferences()
}

// Una sesión actualizada reemplaza su entrada del historial en vez de duplicarla.
function upsertRecent(session) {
  if (!state.overview || !session) return
  state.overview.recentSessions = [
    session,
    ...asArray(state.overview.recentSessions).filter(
      (item) => item.id !== session.id,
    ),
  ].slice(0, 8)
}

// Guardamos la respuesta del bloque como referencia para el reloj y el compañero.
function applySessionUpdate(session) {
  if (!state.overview || !session) return
  state.overview.activeSession = ['active', 'paused'].includes(session.status)
    ? session
    : null
  upsertRecent(session)
  state.sessionSnapshotAt = Date.now()
  state.now = Date.now()
  state.overviewReady = true
}

// Leemos los ajustes del dispositivo sin exigir que ya exista una cuenta conectada.
async function loadPreferences() {
  if (!bridge || typeof bridge.getPreferences !== 'function') return
  try {
    state.preferences = normalizePreferences(await bridge.getPreferences())
  } catch (error) {
    text(
      elements.settingsStatus,
      `No se pudieron leer los ajustes: ${readableError(error)}`,
    )
  }
}

// La pantalla identifica a qué entorno pertenece este cliente, sin exponer secretos.
async function loadConnectionInfo() {
  if (!bridge || typeof bridge.getConnectionInfo !== 'function') return
  try {
    const result = await bridge.getConnectionInfo()
    state.connectionInfo = result && typeof result === 'object' ? result : null
  } catch {
    state.connectionInfo = null
  }
}

// Reconciliamos sesiones, tareas y cuenta sin dejar que una respuesta antigua pise una acción reciente.
async function loadAuthenticatedData(options = {}) {
  if (!state.user || (state.syncInFlight > 0 && !options.force)) return
  const requestVersion = ++state.loadVersion
  const mutationVersion = state.sessionMutationVersion
  const userId = state.user.id
  state.syncInFlight += 1
  elements.refreshButton.disabled = true
  elements.progressRefresh.disabled = true
  if (!options.silent) setConnection('checking', 'Sincronizando progreso…')
  try {
    const timeZone =
      Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Santiago'
    // Un fallo de materias no obliga a perder un resumen de estudio que sí se pudo recuperar.
    const [overviewResult, academicResult, accountResult] =
      await Promise.allSettled([
        callApi('getOverview', timeZone),
        callApi('getAcademic'),
        options.checkAccount
          ? callApi('getCurrentUser')
          : Promise.resolve({ user: state.user }),
      ])
    // Una respuesta anterior al cambio de cuenta o a una escritura ya no puede reemplazar el estado nuevo.
    if (
      requestVersion !== state.loadVersion ||
      mutationVersion !== state.sessionMutationVersion ||
      state.user?.id !== userId
    )
      return
    const authFailure = [overviewResult, academicResult, accountResult].find(
      (result) => result.status === 'rejected' && isUnauthorized(result.reason),
    )
    if (authFailure) {
      expireSession()
      return
    }
    if (accountResult.status === 'fulfilled') {
      const user = unwrap(accountResult.value, 'user')
      if (!user || typeof user !== 'object' || user.id !== userId) {
        expireSession()
        return
      }
      state.user = user
    }

    if (overviewResult.status === 'fulfilled') {
      const overview = unwrap(overviewResult.value, 'overview')
      if (overview && typeof overview === 'object') {
        state.overview = overview
        state.overviewReady = true
        state.sessionSnapshotAt = Date.now()
        state.now = Date.now()
        if (currentSession()) state.pendingStart = null
        setConnection('online', 'Progreso sincronizado')
      } else {
        handleApiFailure(
          new Error('Konea devolvió un resumen vacío.'),
          'overview',
        )
      }
    } else {
      handleApiFailure(overviewResult.reason, 'overview')
    }

    if (academicResult.status === 'fulfilled') {
      const academic =
        unwrap(academicResult.value, 'academic') || academicResult.value || {}
      state.courses = asArray(academic.courses)
      state.tasks = asArray(academic.tasks)
    } else if (state.connectionState !== 'offline') {
      handleApiFailure(academicResult.reason, 'academic')
    }
    if (
      accountResult.status === 'rejected' &&
      state.connectionState !== 'offline'
    )
      handleApiFailure(accountResult.reason, 'account')
    renderAll()
  } finally {
    state.syncInFlight -= 1
    elements.refreshButton.disabled = false
    elements.progressRefresh.disabled = false
  }
}

// Las actualizaciones de fondo esperan si hay una escritura o una comprobación de sesión en curso.
async function refreshEverything(options = {}) {
  if (!state.user) {
    selectTab('account', { allowUnauthenticated: true })
    return
  }
  if (
    state.actionBusy ||
    state.accountBusy ||
    state.heartbeatBusy ||
    state.syncInFlight > 0
  )
    return
  state.lastSyncAt = Date.now()
  try {
    await loadAuthenticatedData({ ...options, checkAccount: true })
  } catch (error) {
    handleApiFailure(error, 'health')
  } finally {
    elements.refreshButton.disabled = false
    elements.progressRefresh.disabled = false
    renderAll()
  }
}

// La ventana visible se refresca con más frecuencia; oculta solo mantiene al compañero al día.
function refreshIfDue() {
  if (!state.user) return
  const visible = document.visibilityState === 'visible'
  const companionNeedsUpdate =
    state.preferences.companionEnabled &&
    Date.now() - state.lastSyncAt >= 30_000
  if (visible || companionNeedsUpdate)
    return refreshEverything({ silent: true })
}

// La misma combinación de método, materia, tarea y tiempos conserva su identificador de reintento.
function startFingerprint(input) {
  return JSON.stringify({
    method: input.method,
    courseId: input.courseId,
    taskId: input.taskId,
    plannedDurationSeconds: input.plannedDurationSeconds,
    breakDurationSeconds: input.breakDurationSeconds,
  })
}

// Comprobamos los tiempos del formulario antes de pedir una sesión; Flowtime no fija un final.
function validateStartInput() {
  const durations = selectedDurations()
  if (
    state.selectedMethod !== 'flowtime' &&
    (!Number.isFinite(durations.focusMinutes) ||
      !Number.isInteger(durations.focusMinutes) ||
      durations.focusMinutes < 1 ||
      durations.focusMinutes > 240)
  ) {
    throw new Error(
      'El bloque de concentración debe durar entre 1 y 240 minutos.',
    )
  }
  if (
    !Number.isFinite(durations.breakMinutes) ||
    !Number.isInteger(durations.breakMinutes) ||
    durations.breakMinutes < 0 ||
    durations.breakMinutes > 120
  ) {
    throw new Error('La pausa debe durar entre 0 y 120 minutos.')
  }
  return {
    method: state.selectedMethod,
    courseId: state.courseId || null,
    taskId: state.taskId || null,
    plannedDurationSeconds:
      state.selectedMethod === 'flowtime'
        ? 0
        : Math.round(durations.focusMinutes * 60),
    breakDurationSeconds: Math.round(durations.breakMinutes * 60),
  }
}

// El inicio mantiene su identificador mientras el resultado sea incierto para evitar bloques duplicados.
async function startSession(event) {
  event.preventDefault()
  if (state.actionBusy || state.accountBusy || currentSession()) return
  if (!state.user || !state.overviewReady) {
    showFeedback(
      'Primero debemos comprobar tu sesión actual con Konea.',
      'warning',
    )
    return
  }

  let draft
  try {
    draft = validateStartInput()
  } catch (error) {
    showFeedback(readableError(error), 'error')
    return
  }

  // Si el resultado de un inicio se perdió, reusamos su identificador mientras no cambie el formulario.
  const fingerprint = startFingerprint(draft)
  if (!state.pendingStart || state.pendingStart.fingerprint !== fingerprint) {
    state.pendingStart = {
      fingerprint,
      clientRequestId: createClientRequestId(),
    }
  }

  const request = {
    ...draft,
    clientRequestId: state.pendingStart.clientRequestId,
  }
  state.actionBusy = true
  state.sessionMutationVersion += 1
  state.loadVersion += 1
  renderAll()

  try {
    const result = await callApi('startSession', request)
    const session = unwrap(result, 'session')
    if (!session || typeof session !== 'object') {
      throw new Error('Konea no devolvió la sesión iniciada.')
    }
    state.pendingStart = null
    applySessionUpdate(session)
    setConnection('online', 'Progreso sincronizado')
    showFeedback(
      'Sesión iniciada. Tu avance se sincronizará con Konea.',
      'success',
      {
        temporary: true,
      },
    )
  } catch (error) {
    if (isUnauthorized(error)) {
      expireSession()
    } else if (errorStatus(error) === 409) {
      await loadAuthenticatedData({ silent: true, force: true })
      if (currentSession()) {
        state.pendingStart = null
        showFeedback('Recuperamos la sesión que ya estaba activa.', 'success', {
          temporary: true,
        })
      } else {
        state.pendingStart = null
        showFeedback(readableError(error), 'error')
      }
    } else if (isAmbiguousStartError(error)) {
      // No damos por rechazado un inicio cuya respuesta se perdió: el reintento conserva su idempotencia.
      if (isConnectionError(error))
        markOffline('Se perdió la respuesta de Konea.')
      showFeedback(
        'No sabemos si Konea recibió el inicio. Reintenta sin cambiar los datos: usaremos el mismo identificador para evitar duplicados.',
        'warning',
      )
    } else {
      state.pendingStart = null
      showFeedback(readableError(error), 'error')
    }
  } finally {
    state.actionBusy = false
    renderAll()
  }
}

// Pausar, reanudar, completar o cancelar siempre necesita la confirmación de la API.
async function transitionSession(action) {
  const session = currentSession()
  if (!session || state.actionBusy || state.accountBusy) return
  // Cancelar descarta el bloque para las estadísticas y necesita una decisión explícita.
  if (
    action === 'cancel' &&
    !window.confirm(
      '¿Cancelar esta sesión? El tiempo acumulado no se sumará a tus estadísticas.',
    )
  ) {
    return
  }

  state.actionBusy = true
  state.sessionMutationVersion += 1
  state.loadVersion += 1
  renderSession()
  try {
    const result = await callApi('transitionSession', session.id, action)
    const updated = unwrap(result, 'session')
    if (!updated || typeof updated !== 'object') {
      throw new Error('Konea no devolvió el estado actualizado.')
    }
    applySessionUpdate(updated)
    setConnection('online', 'Progreso sincronizado')
    // Al terminar o cancelar reconciliamos el resumen completo, además de actualizar la tarjeta local.
    if (action === 'complete' || action === 'cancel') {
      state.overview.activeSession = null
      if (action === 'complete') state.justCompletedUntil = Date.now() + 6000
      showFeedback(
        action === 'complete'
          ? `Sesión guardada: ${formatDuration(updated.effectiveFocusedSeconds)} de concentración.`
          : 'La sesión fue cancelada.',
        action === 'complete' ? 'success' : 'info',
        { temporary: true },
      )
      renderAll()
      sendDesktopSnapshot(action === 'complete' ? 'completed' : 'idle', true)
      void loadAuthenticatedData({ silent: true, force: true })
    } else {
      showFeedback(
        action === 'pause' ? 'Sesión pausada.' : 'Sesión reanudada.',
        'success',
        {
          temporary: true,
        },
      )
    }
  } catch (error) {
    if (isUnauthorized(error)) expireSession()
    else if (errorStatus(error) === 409) {
      await loadAuthenticatedData({
        silent: true,
        checkAccount: true,
        force: true,
      })
      if (state.user && state.overviewReady)
        showFeedback(
          'El bloque cambió desde Konea. Ya recuperamos su estado actual.',
          'info',
          { temporary: true },
        )
    } else if (isConnectionError(error)) markOffline(readableError(error))
    else showFeedback(readableError(error), 'error')
  } finally {
    state.actionBusy = false
    renderAll()
  }
}

// No dejamos un reintento pendiente cuando el bloque ya no lo necesita.
function clearHeartbeatRetry() {
  if (state.heartbeatRetryTimer !== null) {
    window.clearTimeout(state.heartbeatRetryTimer)
    state.heartbeatRetryTimer = null
  }
}

// Si hay una sincronización lenta, dejamos un solo reintento del aviso de actividad.
function queueHeartbeatRetry() {
  if (state.heartbeatRetryTimer !== null) return
  state.heartbeatRetryTimer = window.setTimeout(() => {
    state.heartbeatRetryTimer = null
    void heartbeat()
  }, 1000)
}

// La sesión activa envía actividad sin solapar escrituras ni recuperar un bloque que ya cambió.
async function heartbeat() {
  const session = currentSession()
  if (
    !state.user ||
    !session ||
    session.status !== 'active' ||
    state.heartbeatBusy
  ) {
    clearHeartbeatRetry()
    return
  }
  if (state.actionBusy || state.accountBusy || state.syncInFlight > 0) {
    // Una lectura lenta aplaza el heartbeat; no debe perder todos sus avisos.
    // El único reintento pendiente volverá a comprobar la sesión actual.
    queueHeartbeatRetry()
    return
  }
  clearHeartbeatRetry()
  const version = state.sessionMutationVersion
  const sessionId = session.id
  state.heartbeatBusy = true
  try {
    const result = await callApi('transitionSession', sessionId, 'heartbeat')
    // Un heartbeat tardío no debe recuperar una sesión que el alumno ya terminó desde otra vista.
    if (
      version !== state.sessionMutationVersion ||
      currentSession()?.id !== sessionId
    )
      return
    const updated = unwrap(result, 'session')
    if (!updated || typeof updated !== 'object') return
    applySessionUpdate(updated)
    setConnection('online', 'Progreso sincronizado')
    if (updated.status === 'paused') {
      showFeedback(
        'La sesión se pausó automáticamente porque FocusBuddy perdió conexión. Puedes reanudarla cuando quieras.',
        'warning',
      )
    }
    renderAll()
  } catch (error) {
    if (version !== state.sessionMutationVersion) return
    if (isUnauthorized(error)) expireSession()
    else if (errorStatus(error) === 409) {
      await loadAuthenticatedData({
        silent: true,
        checkAccount: true,
        force: true,
      })
    } else if (isConnectionError(error))
      markOffline(`No pudimos sincronizar el bloque: ${readableError(error)}`)
    else showFeedback(readableError(error), 'warning')
  } finally {
    state.heartbeatBusy = false
  }
}

// Solo mostramos la cuenta como conectada cuando la API confirma el ingreso.
async function login(event) {
  event.preventDefault()
  const identifier = elements.loginIdentifier.value.trim()
  const password = elements.loginPassword.value
  elements.loginError.hidden = true
  if (!identifier || !password) {
    text(elements.loginError, 'Ingresa tu correo o usuario y tu contraseña.')
    elements.loginError.hidden = false
    return
  }

  elements.loginButton.disabled = true
  text(elements.loginButton, 'Ingresando…')
  try {
    const result = await callApi('login', { identifier, password })
    const user = unwrap(result, 'user')
    if (!user || typeof user !== 'object')
      throw new Error('Konea no devolvió la cuenta autenticada.')
    state.user = user
    elements.loginPassword.value = ''
    renderAccount()
    await loadAuthenticatedData()
    selectTab('study')
    showFeedback('Cuenta conectada. Bienvenido a FocusBuddy.', 'success', {
      temporary: true,
    })
  } catch (error) {
    text(
      elements.loginError,
      readableError(error, 'No pudimos ingresar a Konea.'),
    )
    elements.loginError.hidden = false
    if (isConnectionError(error)) {
      setConnection('offline', 'Konea sin conexión')
      sendDesktopSnapshot('offline', true)
    }
  } finally {
    elements.loginButton.disabled = false
    text(elements.loginButton, 'Ingresar a Konea')
  }
}

// La vista local se protege de inmediato y el aviso distingue si el servidor confirmó la salida.
async function logout() {
  if (state.actionBusy || state.accountBusy) return
  state.actionBusy = true
  clearSensitiveSession({ selectAccount: true })
  showFeedback('Cerrando tu sesión de Konea…', 'info')
  try {
    await callApi('logout')
    setConnection('online', 'Conectado a Konea')
    showFeedback('Sesión cerrada en este equipo.', 'success', {
      temporary: true,
    })
  } catch (error) {
    if (isConnectionError(error)) {
      setConnection('offline', 'Konea sin conexión')
      sendDesktopSnapshot('idle', true)
      showFeedback(
        'La vista local quedó protegida, pero Konea no confirmó el cierre remoto. Reintenta al recuperar conexión.',
        'warning',
      )
    } else {
      showFeedback(readableError(error), 'error')
    }
  } finally {
    state.actionBusy = false
  }
}

// Los conflictos de correo, usuario y contraseña se muestran junto al formulario correcto.
function accountErrorMessage(error) {
  const detail =
    error?.fields && typeof error.fields === 'object'
      ? Object.values(error.fields)
          .flat()
          .find((value) => typeof value === 'string')
      : null
  return detail || readableError(error)
}

// Actualizar datos de cuenta requiere la contraseña actual y bloquea envíos simultáneos.
async function saveAccount(event) {
  event.preventDefault()
  if (!state.user || state.accountBusy || state.actionBusy) return
  state.accountBusy = true
  state.loadVersion += 1
  state.sessionMutationVersion += 1
  renderAccount()
  text(elements.accountFeedback, 'Guardando datos en Konea…')
  elements.accountFeedback.dataset.tone = 'info'
  try {
    const result = await callApi('updateAccount', {
      displayName: elements.accountDisplayName.value,
      username: elements.accountUsername.value,
      email: elements.accountEmailInput.value,
      currentPassword: elements.accountCurrentPassword.value,
    })
    const user = unwrap(result, 'user')
    if (!user || typeof user !== 'object' || user.id !== state.user?.id)
      throw new Error('No pudimos comprobar la cuenta actualizada.')
    state.user = user
    state.accountFormDirty = false
    text(
      elements.accountFeedback,
      'Datos guardados en Konea. Se cerraron las otras sesiones; esta permanece activa.',
    )
    elements.accountFeedback.dataset.tone = 'success'
  } catch (error) {
    if (isUnauthorized(error)) expireSession()
    text(elements.accountFeedback, accountErrorMessage(error))
    elements.accountFeedback.dataset.tone = 'error'
  } finally {
    elements.accountCurrentPassword.value = ''
    state.accountBusy = false
    renderAccount()
  }
}

// La contraseña nueva se confirma antes del envío y se limpian los campos al terminar correctamente.
async function savePassword(event) {
  event.preventDefault()
  if (!state.user || state.accountBusy || state.actionBusy) return
  elements.passwordFeedback.dataset.tone = 'error'
  if (elements.passwordNew.value !== elements.passwordConfirmation.value) {
    text(elements.passwordFeedback, 'Las contraseñas nuevas no coinciden.')
    elements.passwordConfirmation.focus()
    return
  }
  state.accountBusy = true
  state.loadVersion += 1
  state.sessionMutationVersion += 1
  renderAccount()
  text(elements.passwordFeedback, 'Actualizando contraseña…')
  elements.passwordFeedback.dataset.tone = 'info'
  try {
    await callApi('changePassword', {
      currentPassword: elements.passwordCurrent.value,
      newPassword: elements.passwordNew.value,
    })
    elements.passwordNew.value = ''
    elements.passwordConfirmation.value = ''
    text(
      elements.passwordFeedback,
      'Contraseña actualizada. Se cerraron las otras sesiones; esta permanece activa.',
    )
    elements.passwordFeedback.dataset.tone = 'success'
  } catch (error) {
    if (isUnauthorized(error)) expireSession()
    text(elements.passwordFeedback, accountErrorMessage(error))
    elements.passwordFeedback.dataset.tone = 'error'
  } finally {
    elements.passwordCurrent.value = ''
    state.accountBusy = false
    renderAccount()
  }
}

// El botón de pendiente usa la tarea seleccionada y comprueba si todavía puede completarse.
function taskForCompletion() {
  const session = currentSession()
  const taskId = session?.task?.id || session?.taskId || state.taskId
  return (
    state.tasks.find(
      (task) => task.id === taskId && task.status !== 'completed',
    ) || null
  )
}

// La acción de completar una tarea se mantiene separada de finalizar la sesión de estudio.
function renderTaskAction() {
  const task = taskForCompletion()
  elements.taskAction.hidden = !state.user || !task
  text(elements.taskActionLabel, task ? `Pendiente: ${task.title}` : '')
  elements.taskCompleteButton.disabled =
    state.actionBusy || state.accountBusy || state.connectionState === 'offline'
  text(
    elements.taskCompleteButton,
    state.taskBusy ? 'Guardando…' : 'Marcar como completada',
  )
}

// El alumno confirma el pendiente; estudiar un bloque no lo marca como entregado automáticamente.
async function completeSelectedTask() {
  const task = taskForCompletion()
  if (!state.user || !task || state.actionBusy || state.accountBusy) return
  if (
    !window.confirm(
      `¿Marcar como completada la tarea «${task.title}»? Se actualizará también en Konea.`,
    )
  )
    return
  state.actionBusy = true
  state.taskBusy = true
  state.sessionMutationVersion += 1
  state.loadVersion += 1
  renderAll()
  try {
    await callApi('updateTaskStatus', task.id, 'completed')
    await loadAuthenticatedData({
      silent: true,
      force: true,
      checkAccount: true,
    })
    if (state.user)
      showFeedback(
        'Pendiente completado en Konea. Finalizar una sesión de estudio no completa tareas automáticamente.',
        'success',
        { temporary: true },
      )
  } catch (error) {
    if (isUnauthorized(error)) expireSession()
    else showFeedback(readableError(error), 'error')
  } finally {
    state.actionBusy = false
    state.taskBusy = false
    renderAll()
  }
}

// Los ajustes cambian en el proceso principal y la vista adopta la versión normalizada que devuelve.
async function updatePreference(control) {
  if (
    !bridge ||
    typeof bridge.updatePreferences !== 'function' ||
    state.preferenceBusy
  ) {
    text(
      elements.settingsStatus,
      'La integración de escritorio no permite cambiar preferencias.',
    )
    renderPreferences()
    return
  }
  const key = control.dataset.preference
  const value = control.type === 'checkbox' ? control.checked : control.value
  const previous = { ...state.preferences }
  state.preferences = normalizePreferences({
    ...state.preferences,
    [key]: value,
  })
  state.preferenceBusy = true
  renderPreferences()
  text(elements.settingsStatus, 'Guardando ajuste…')
  try {
    const result = await bridge.updatePreferences({ [key]: value })
    if (result && typeof result === 'object')
      state.preferences = normalizePreferences(result)
    text(elements.settingsStatus, 'Ajuste guardado en este equipo.')
  } catch (error) {
    state.preferences = previous
    text(elements.settingsStatus, `No se pudo guardar: ${readableError(error)}`)
  } finally {
    state.preferenceBusy = false
    renderPreferences()
    syncAvatarAnimations()
  }
}

// Los cambios hechos desde la bandeja también actualizan los controles de esta ventana.
function installPreferenceSubscription() {
  if (!bridge || typeof bridge.onPreferences !== 'function') return
  try {
    const unsubscribe = bridge.onPreferences((preferences) => {
      state.preferences = normalizePreferences(preferences)
      renderPreferences()
      syncAvatarAnimations()
    })
    if (typeof unsubscribe === 'function')
      state.unsubscribePreferences = unsubscribe
  } catch {
    // Si falla la suscripción, los ajustes aún se pueden leer y guardar explícitamente.
  }
}

// Conectamos formularios, navegación y botones con sus acciones una sola vez.
function installEvents() {
  // La vista previa cambia de pose sin crear una sesión ni un animador nuevo.
  elements.avatarPreviewScene.addEventListener('change', syncAvatarAnimations)
  // Un cambio de accesibilidad del sistema se refleja sin reiniciar la aplicación.
  avatarMotionQuery.addEventListener('change', () => {
    renderPreferences()
    syncAvatarAnimations()
  })
  // Flechas y clic recorren las mismas pestañas, con foco y panel sincronizados.
  for (const tab of document.querySelectorAll('[data-tab]')) {
    tab.addEventListener('click', () => selectTab(tab.dataset.tab))
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
      const tabs = Array.from(document.querySelectorAll('[data-tab]'))
      const index = tabs.indexOf(tab)
      const direction = event.key === 'ArrowRight' ? 1 : -1
      const next = tabs[(index + direction + tabs.length) % tabs.length]
      event.preventDefault()
      next.focus()
      selectTab(next.dataset.tab)
    })
  }

  // Elegir otro método solo prepara los tiempos de la próxima sesión.
  for (const radio of document.querySelectorAll('input[name="study-method"]')) {
    radio.addEventListener('change', () => {
      if (!radio.checked || !METHODS[radio.value]) return
      state.selectedMethod = radio.value
      renderMethodPreview()
    })
  }

  // El resumen previo refleja los cambios de duración mientras se escribe.
  elements.customFocus.addEventListener('input', () => {
    state.customFocusMinutes = elements.customFocus.valueAsNumber
    renderMethodPreview()
  })
  elements.customBreak.addEventListener('input', () => {
    state.customBreakMinutes = elements.customBreak.valueAsNumber
    renderMethodPreview()
  })
  // Si la materia cambia, retiramos una tarea que haya quedado ligada a otra.
  elements.courseSelect.addEventListener('change', () => {
    state.courseId = elements.courseSelect.value
    const selectedTask = state.tasks.find((task) => task.id === state.taskId)
    if (selectedTask?.courseId && selectedTask.courseId !== state.courseId)
      state.taskId = ''
    renderAcademicOptions()
  })
  // Elegir una tarea puede completar su materia para mantener ambas referencias coherentes.
  elements.taskSelect.addEventListener('change', () => {
    state.taskId = elements.taskSelect.value
    const selectedTask = state.tasks.find((task) => task.id === state.taskId)
    if (selectedTask?.courseId) state.courseId = selectedTask.courseId
    renderAcademicOptions()
  })

  // El envío inicia el bloque; los botones siguientes solicitan sus transiciones.
  elements.sessionForm.addEventListener('submit', startSession)
  // Completar el pendiente conserva su propia confirmación, aparte del estudio.
  elements.taskCompleteButton.addEventListener(
    'click',
    () => void completeSelectedTask(),
  )
  elements.pauseButton.addEventListener(
    'click',
    () => void transitionSession('pause'),
  )
  elements.resumeButton.addEventListener(
    'click',
    () => void transitionSession('resume'),
  )
  elements.completeButton.addEventListener(
    'click',
    () => void transitionSession('complete'),
  )
  elements.cancelButton.addEventListener(
    'click',
    () => void transitionSession('cancel'),
  )
  // Ingreso, salida y cambios de cuenta conservan sus formularios y validaciones separados.
  elements.loginForm.addEventListener('submit', login)
  elements.accountForm.addEventListener(
    'submit',
    (event) => void saveAccount(event),
  )
  elements.passwordForm.addEventListener(
    'submit',
    (event) => void savePassword(event),
  )
  // Una lectura de fondo no debe pisar un formulario que el alumno está editando.
  elements.accountForm.addEventListener('input', () => {
    state.accountFormDirty = true
  })
  elements.logoutButton.addEventListener('click', () => void logout())
  elements.refreshButton.addEventListener(
    'click',
    () => void refreshEverything(),
  )
  elements.progressRefresh.addEventListener(
    'click',
    () => void refreshEverything(),
  )

  // Todos los ajustes locales pasan por la misma validación del proceso principal.
  for (const control of document.querySelectorAll('[data-preference]')) {
    control.addEventListener('change', () => void updatePreference(control))
  }

  // Al volver a la ventana reconciliamos cambios hechos desde la web u otro cliente.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.user)
      void refreshEverything({ silent: true })
    syncAvatarAnimations()
  })
  window.addEventListener('focus', () => {
    if (state.user) void refreshEverything({ silent: true })
  })
  // La página que se cierra deja de enviar actividad y limpia sus suscripciones.
  window.addEventListener('pagehide', () => {
    clearHeartbeatRetry()
    disposeAvatarAnimations()
    sendDesktopSnapshot('idle', true)
    if (state.unsubscribePreferences) state.unsubscribePreferences()
  })
}

// Adelantamos la hoja de Kuco para que no aparezca vacía al elegir el búho.
function preloadAvatarAssets() {
  const image = new Image()
  image.src = KUCO_SPRITE_SHEET
}

// La bienvenida se retira cuando ya podemos mostrar el ingreso o la cuenta.
function hideStartupOverlay() {
  elements.startupOverlay.classList.add('is-leaving')
  window.setTimeout(() => {
    elements.startupOverlay.hidden = true
    syncAvatarAnimations()
  }, 240)
}

// Arrancamos con los ajustes locales y comprobamos si la API conserva una sesión válida.
async function initialize() {
  installEvents()
  preloadAvatarAssets()
  installPreferenceSubscription()
  await Promise.allSettled([loadPreferences(), loadConnectionInfo()])
  renderPreferences()
  syncAvatarAnimations()

  if (!bridge || !api) {
    markOffline('FocusBuddy no encontró el bridge seguro de la aplicación.')
    clearSensitiveSession({ selectAccount: true })
    text(
      elements.loginError,
      'La integración local no está disponible. Reinicia FocusBuddy.',
    )
    elements.loginError.hidden = false
    hideStartupOverlay()
    return
  }

  try {
    text(elements.startupLabel, 'Conectando con Konea…')
    await callApi('health')
    setConnection('online', 'Conectado a Konea')
    const result = await callApi('getCurrentUser')
    const user = unwrap(result, 'user')
    state.user = user && typeof user === 'object' ? user : null
    renderAccount()
    if (state.user) {
      text(elements.startupLabel, 'Recuperando tu sesión…')
      await loadAuthenticatedData({ silent: true })
    } else {
      sendDesktopSnapshot('idle', true)
      selectTab('account', { allowUnauthenticated: true })
    }
  } catch (error) {
    if (isUnauthorized(error)) {
      clearSensitiveSession({ selectAccount: true })
      setConnection('online', 'Conectado a Konea')
    } else {
      markOffline(`No pudimos iniciar FocusBuddy: ${readableError(error)}`)
      clearSensitiveSession({ selectAccount: true })
      sendDesktopSnapshot('offline', true)
    }
  } finally {
    renderAll()
    hideStartupOverlay()
  }
}

// El reloj visible avanza cada segundo entre las respuestas del servidor.
window.setInterval(() => {
  state.now = Date.now()
  renderSession()
  renderAvatar()
}, 1000)

// La API recibe actividad cada treinta segundos mientras el bloque sigue activo.
window.setInterval(() => {
  void heartbeat()
}, 30000)

// El resumen se revisa periódicamente; refreshIfDue decide si corresponde consultar.
window.setInterval(() => {
  void refreshIfDue()
}, 10000)

// Abrimos la interfaz con los ajustes y la cuenta comprobados por el inicio.
void initialize()

// La ventana flotante depende de su puente local y de un resumen de la sesión principal.
const bridge = window.focusBuddyDesktop
const root = document.querySelector('.companion')
const title = document.querySelector('#session-title')
const course = document.querySelector('#session-course')
const timer = document.querySelector('#session-timer')
const avatar = document.querySelector('#companion-avatar')
const chibi = document.querySelector('#companion-chibi')
const library = window.FocusBuddyAvatars
const preloadScene = library.createScenePreloader(Image)
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
// Las poses y los nombres accesibles usan los mismos estados que la sesión de estudio.
const STATUS_MOODS = Object.freeze({
  idle: 'idle',
  active: 'focus',
  paused: 'paused',
  completed: 'completed',
  offline: 'offline',
})
const STATUS_LABELS = Object.freeze({
  idle: 'listo para estudiar',
  active: 'estudiando durante la sesión activa',
  paused: 'descansando durante la pausa',
  completed: 'celebrando la sesión completada',
  offline: 'esperando a que vuelva la conexión',
})
let currentStatus = 'idle'
let currentScene = 'idle'
let currentCharacter = 'chibi'
let motionPreferences = {}
let entrancePreferencesReady = false
let entrance = null
let appearanceActive = false
let nativeDropRequested = false
let entranceMotionAvailable = true

// El parpadeo y los cambios de pose siguen funcionando después de la entrada inicial.
const animator = window.FocusBuddyAnimation.createAnimator({
  animations: library.animations,
  initialState: 'chibi:idle',
  onFrame(snapshot) {
    if (!avatar) return
    const [character, scene] = snapshot.state.split(':')
    avatar.dataset.character = character
    avatar.dataset.mood =
      character === 'kuco' ? scene : STATUS_MOODS[currentStatus]
    avatar.dataset.frame = character === 'kuco' ? String(snapshot.frame) : '0'
    avatar.dataset.blinking = String(snapshot.blinking)
    avatar.setAttribute(
      'aria-label',
      (character === 'kuco' ? 'Kuco' : 'FocusBuddy') +
        ' ' +
        STATUS_LABELS[currentStatus],
    )
    if (
      character === 'chibi' &&
      chibi &&
      chibi.getAttribute('src') !== snapshot.frame
    )
      chibi.setAttribute('src', snapshot.frame)
  },
})
// Si se interrumpe el dibujo, también detenemos el movimiento de su ventana.
function cancelScreenDrop() {
  void Promise.resolve(bridge?.cancelCompanionDrop?.()).catch(() => {})
}
// La entrada se prepara por aparición y pide al proceso principal la caída por el monitor.
function createCompanionEntrance() {
  nativeDropRequested = false
  return window.FocusBuddyEntrance.createEntrance({
    element: document.querySelector('#companion-entrance'),
    image: document.querySelector('#companion-entrance-image'),
    frames: library.entranceFrames,
    flightMode: 'screen',
    beforeFlight() {
      nativeDropRequested = true
      return (
        bridge?.startCompanionDrop?.() ?? Promise.resolve({ started: false })
      )
    },
    onPhaseChange(snapshot) {
      avatar.dataset.entrance = snapshot.phase
      root.dataset.entrance = snapshot.phase
      animator.update({ enabled: !snapshot.playing })
    },
    onFinish(snapshot) {
      nativeDropRequested = false
      if (snapshot.reason !== 'completed') cancelScreenDrop()
    },
  })
}
entrance = createCompanionEntrance()
// Coordinamos pose, visibilidad y preferencias sin confundir una oclusión con un cierre real.
function syncAnimation() {
  const companionEnabled = motionPreferences.companionEnabled !== false
  // Electron puede informar que el documento está visible aunque show sea false.
  // Por eso también miramos la preferencia de visibilidad. Salir por arriba
  // del monitor puede ocultar el dibujo sin cerrar la ventana: esa caída
  // solo la cancela el proceso principal cuando corresponde.
  const visible =
    entrancePreferencesReady &&
    companionEnabled &&
    (document.visibilityState !== 'hidden' || nativeDropRequested)
  if (visible && !appearanceActive) {
    entrance.dispose()
    entrance = createCompanionEntrance()
  }
  appearanceActive = visible
  const reduced = window.FocusBuddyMotion.resolveMotionPolicy(
    motionPreferences,
    motionQuery.matches,
  )
  document.documentElement.dataset.motionPreference =
    window.FocusBuddyMotion.resolveMotionPreference(motionPreferences)
  document.documentElement.classList.toggle('reduce-motion', reduced)
  preloadScene(visible && currentCharacter === 'chibi' ? currentScene : null)
  animator.update({
    state:
      currentCharacter === 'kuco'
        ? 'kuco:' + STATUS_MOODS[currentStatus]
        : 'chibi:' + currentScene,
    visible,
    reducedMotion: reduced,
  })
  entrance.update({
    visible,
    enabled: companionEnabled && currentCharacter === 'chibi',
    reducedMotion:
      reduced ||
      !entranceMotionAvailable ||
      typeof bridge?.startCompanionDrop !== 'function',
  })
}
// La burbuja usa un resumen acotado de la sesión, sin copiar datos privados de la cuenta.
function renderSession(state) {
  if (!state || !root || !title || !course || !timer) return
  currentStatus = Object.hasOwn(STATUS_MOODS, state.status)
    ? state.status
    : 'idle'
  currentScene = Object.hasOwn(library.chibi, state.avatarScene)
    ? state.avatarScene
    : library.sceneForSession({ mood: STATUS_MOODS[currentStatus] })
  root.dataset.status = currentStatus
  title.textContent = state.title
  course.textContent = state.course ?? ''
  course.hidden = !state.course
  timer.textContent = state.timerLabel
  syncAnimation()
}
// Esperamos la elección guardada del alumno antes de decidir si el chibi debe aparecer.
function renderPreferences(preferences) {
  entranceMotionAvailable = true
  entrancePreferencesReady = true
  motionPreferences = preferences ?? {}
  currentCharacter =
    preferences?.companionCharacter === 'kuco' ? 'kuco' : 'chibi'
  root.dataset.character = currentCharacter
  syncAnimation()
}

// La misma coordinación decide si hay una nueva aparición o sigue el vuelo actual.
function handleVisibilityChange() {
  syncAnimation()
}
// Abrir y Mini actúan sobre la ventana principal sin cambiar la sesión de estudio.
document.querySelector('#open-button')?.addEventListener('click', () => {
  void bridge?.openMain()
})
document.querySelector('#compact-button')?.addEventListener('click', () => {
  void bridge?.toggleCompact()
})
// Ocultar primero detiene la entrada para que no quede un movimiento nativo pendiente.
document.querySelector('#hide-button')?.addEventListener('click', () => {
  entrance.update({ enabled: false })
  cancelScreenDrop()
  void bridge?.hideCompanion()
})
// Si el usuario intenta agarrarlo mientras cae, dejamos de animar antes de permitir el arrastre.
document.addEventListener(
  'pointerdown',
  () => {
    if (entrance.isPlaying()) entrance.update({ enabled: false })
  },
  true,
)
void bridge
  ?.getSessionState()
  .then(renderSession)
  .catch(() => {})
if (bridge) {
  void bridge
    .getPreferences()
    .then(renderPreferences)
    .catch(() => {
      // Si no pudimos leer los ajustes, mantenemos el compañero disponible
      // sin arriesgar una animación contraria a la preferencia del usuario.
      entranceMotionAvailable = false
      entrancePreferencesReady = true
      syncAnimation()
    })
} else {
  // Una vista previa del HTML no tiene una ventana nativa que pueda moverse.
  entrancePreferencesReady = true
  entrance.update({ reducedMotion: true })
}
bridge?.onSessionState(renderSession)
bridge?.onPreferences(renderPreferences)
// El proceso principal puede cancelar por arrastre, cambio de monitor o nuevas preferencias.
const unsubscribeDropEnded = bridge?.onCompanionDropEnded?.(({ reason }) => {
  if (reason !== 'completed' && nativeDropRequested) {
    nativeDropRequested = false
    entrance.update({ enabled: false })
    syncAnimation()
  }
})
motionQuery.addEventListener('change', syncAnimation)
document.addEventListener('visibilitychange', handleVisibilityChange)
// Al cerrar la página retiramos la suscripción y cancelamos tanto el vuelo como el parpadeo.
window.addEventListener(
  'beforeunload',
  () => {
    unsubscribeDropEnded?.()
    cancelScreenDrop()
    entrance.dispose()
    animator.dispose()
  },
  { once: true },
)
syncAnimation()

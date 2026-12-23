const {
  resolveMotionPreference,
  resolveMotionPolicy,
} = require('./motion-policy.js')

const COMPANION_SCALES = new Set(['small', 'medium', 'large'])
const COMPANION_CHARACTERS = new Set(['kuco', 'chibi'])
const COMPANION_CHARACTER_VERSION = 1

// Los valores iniciales eligen el chibi y dejan el movimiento sujeto a la preferencia del sistema.
const DEFAULT_PREFERENCES = Object.freeze({
  companionEnabled: true,
  companionAlwaysOnTop: true,
  companionCharacter: 'chibi',
  companionCharacterVersion: COMPANION_CHARACTER_VERSION,
  companionScale: 'medium',
  compactMode: false,
  closeToTray: true,
  launchAtLogin: false,
  notificationsEnabled: false,
  motionPreference: 'system',
  reducedMotion: false,
  companionPosition: null,
})

// Las posiciones se guardan como enteros y se descartan los números que no se pueden usar.
function finiteInteger(value) {
  return Number.isFinite(value) ? Math.round(value) : null
}

// Una posición necesita ambas coordenadas; un valor incompleto deja actuar al destino por defecto.
function normalizePosition(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const x = finiteInteger(value.x)
  const y = finiteInteger(value.y)
  return x === null || y === null ? null : { x, y }
}

// Solo recuperamos opciones conocidas y conservamos las elecciones de accesibilidad al migrar.
function normalizePreferences(value) {
  const candidate =
    value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  // La migración conserva la elección de accesibilidad que ya existía.
  // Un modo explícito tiene prioridad sobre el booleano de compatibilidad.
  const motionPreference = resolveMotionPreference(candidate)

  return {
    companionEnabled:
      typeof candidate.companionEnabled === 'boolean'
        ? candidate.companionEnabled
        : DEFAULT_PREFERENCES.companionEnabled,
    companionAlwaysOnTop:
      typeof candidate.companionAlwaysOnTop === 'boolean'
        ? candidate.companionAlwaysOnTop
        : DEFAULT_PREFERENCES.companionAlwaysOnTop,
    // Los archivos antiguos guardaban Kuco aunque nadie lo hubiera elegido.
    // La migración ocurre una vez y después respeta cada selección explícita.
    companionCharacter:
      candidate.companionCharacterVersion === COMPANION_CHARACTER_VERSION &&
      COMPANION_CHARACTERS.has(candidate.companionCharacter)
        ? candidate.companionCharacter
        : DEFAULT_PREFERENCES.companionCharacter,
    companionCharacterVersion: COMPANION_CHARACTER_VERSION,
    companionScale: COMPANION_SCALES.has(candidate.companionScale)
      ? candidate.companionScale
      : DEFAULT_PREFERENCES.companionScale,
    compactMode:
      typeof candidate.compactMode === 'boolean'
        ? candidate.compactMode
        : DEFAULT_PREFERENCES.compactMode,
    closeToTray:
      typeof candidate.closeToTray === 'boolean'
        ? candidate.closeToTray
        : DEFAULT_PREFERENCES.closeToTray,
    launchAtLogin:
      typeof candidate.launchAtLogin === 'boolean'
        ? candidate.launchAtLogin
        : DEFAULT_PREFERENCES.launchAtLogin,
    notificationsEnabled:
      typeof candidate.notificationsEnabled === 'boolean'
        ? candidate.notificationsEnabled
        : DEFAULT_PREFERENCES.notificationsEnabled,
    motionPreference,
    reducedMotion: motionPreference === 'reduced',
    companionPosition: normalizePosition(candidate.companionPosition),
  }
}

// Un cambio parcial no debe borrar el resto de ajustes ni permitir modificar la versión de migración.
function mergePreferences(current, patch) {
  const safeCurrent = normalizePreferences(current)
  const safePatch =
    patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {}
  const allowedPatch = {}

  // El parche solo puede modificar ajustes conocidos; los metadatos de migración los controla la aplicación.
  for (const key of Object.keys(DEFAULT_PREFERENCES)) {
    if (key !== 'companionCharacterVersion' && Object.hasOwn(safePatch, key))
      allowedPatch[key] = safePatch[key]
  }

  if (
    resolveMotionPreference({
      motionPreference: allowedPatch.motionPreference,
    }) !== allowedPatch.motionPreference
  ) {
    // Los clientes antiguos solo envían reducedMotion. Aceptamos ese cambio,
    // sin permitir que un parche ajeno o inválido reinicie el modo actual.
    allowedPatch.motionPreference =
      typeof allowedPatch.reducedMotion === 'boolean'
        ? allowedPatch.reducedMotion
          ? 'reduced'
          : 'system'
        : safeCurrent.motionPreference
  }

  return normalizePreferences({ ...safeCurrent, ...allowedPatch })
}

module.exports = {
  DEFAULT_PREFERENCES,
  mergePreferences,
  normalizePreferences,
  resolveMotionPolicy,
}

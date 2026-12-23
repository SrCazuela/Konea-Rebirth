// La ventana recorre la pantalla en un segundo, con pasos cercanos a 60 fps.
const FLIGHT_MS = 1_000
const FRAME_MS = 16

// Solo aceptamos rectángulos válidos antes de pedirle a Electron que mueva nada.
function rectangle(value) {
  if (
    !value ||
    !['x', 'y', 'width', 'height'].every((key) =>
      Number.isFinite(value[key]),
    ) ||
    value.width <= 0 ||
    value.height <= 0
  ) {
    return null
  }
  // Electron trabaja aquí con píxeles lógicos; no multiplicamos por el escalado.
  return Object.fromEntries(
    ['x', 'y', 'width', 'height'].map((key) => [key, Math.round(value[key])]),
  )
}

/** Mueve la pequeña ventana del compañero, sin crear una capa sobre toda la pantalla. */
function createCompanionDrop(options) {
  // El proceso principal aporta la ventana, el destino y la política de movimiento.
  if (
    !options ||
    !['getWindow', 'getTargetBounds', 'getDisplayBounds', 'isAllowed'].every(
      (key) => typeof options[key] === 'function',
    )
  ) {
    throw new TypeError(
      'A companion drop needs window, display and policy callbacks',
    )
  }

  // El reloj se puede sustituir en pruebas para recorrer la caída sin esperar un segundo.
  const setTimer = options.setTimeout ?? setTimeout
  const clearTimer = options.clearTimeout ?? clearTimeout
  const now = options.now ?? (() => performance.now())
  // Estos datos pertenecen a una sola caída y se sueltan cuando acaba.
  let active = false
  let disposed = false
  let timer = null
  let window = null
  let target = null
  let startedAt = 0
  let startY = 0

  // El usuario puede cerrar la aplicación mientras hay un movimiento pendiente.
  function available() {
    return Boolean(window && !window.isDestroyed())
  }

  // Solo programamos el siguiente paso, así que basta con cancelar una espera.
  function clearScheduledFrame() {
    if (timer !== null) clearTimer(timer)
    timer = null
  }

  // Al interrumpir podemos aterrizar de inmediato o dejar la ventana donde se arrastró.
  function finish(reason, snapToTarget) {
    if (!active) return
    clearScheduledFrame()
    const finishedTarget = target
    // Mantenemos active hasta moverla por última vez. Así esos eventos no se
    // confunden con un arrastre del usuario ni se guardan como nueva posición.
    if (snapToTarget && available()) {
      try {
        window.setBounds({ ...target }, false)
      } catch {
        reason = 'error'
      }
    }
    // Liberamos el estado antes de avisar a quien coordina los frames del personaje.
    active = false
    window = null
    target = null
    options.onFinish?.({ reason, target: finishedTarget })
  }

  // Calculamos cada paso desde el tiempo real, sin acumular retrasos entre frames.
  function tick() {
    timer = null
    if (!active || disposed) return
    try {
      if (!available()) {
        finish('unavailable', false)
        return
      }
      // Cambiar de personaje o activar movimiento reducido también corta la caída.
      if (!options.isAllowed()) {
        finish('cancelled', true)
        return
      }
      // El progreso al cuadrado hace que gane velocidad conforme se acerca al suelo.
      const elapsed = Math.max(0, now() - startedAt)
      const progress = Math.min(1, elapsed / FLIGHT_MS)
      if (progress >= 1) {
        finish('completed', true)
        return
      }
      const y = Math.round(startY + (target.y - startY) * progress ** 2)
      // Fijamos también el tamaño: con el escalado de Windows, setPosition
      // puede acumular redondeos y agrandar la ventana poco a poco.
      window.setBounds({ ...target, y }, false)
      // El último paso no debe esperar más de lo que queda para llegar al destino.
      timer = setTimer(tick, Math.min(FRAME_MS, FLIGHT_MS - elapsed))
    } catch {
      finish('error', true)
    }
  }

  // Repetir la petición durante el vuelo devuelve la misma caída, sin reiniciarla.
  function start() {
    if (active) return { started: true, flightMs: FLIGHT_MS }
    if (disposed) return { started: false, flightMs: FLIGHT_MS }
    try {
      if (!options.isAllowed()) return { started: false, flightMs: FLIGHT_MS }
      // Leemos el monitor y la posición guardada al empezar, por si cambiaron antes.
      const candidateWindow = options.getWindow()
      const requested = rectangle(options.getTargetBounds())
      const display =
        requested && rectangle(options.getDisplayBounds(requested))
      if (
        !candidateWindow ||
        candidateWindow.isDestroyed() ||
        !requested ||
        !display
      ) {
        return { started: false, flightMs: FLIGHT_MS }
      }
      window = candidateWindow
      // Una posición antigua puede quedar fuera de un monitor que se desconectó.
      // Limitamos el destino al monitor actual para no perder al compañero.
      target = {
        ...requested,
        x: Math.max(
          display.x,
          Math.min(
            requested.x,
            display.x + Math.max(0, display.width - requested.width),
          ),
        ),
        y: Math.max(
          display.y,
          Math.min(
            requested.y,
            display.y + Math.max(0, display.height - requested.height),
          ),
        ),
      }
      // Arranca justo por encima del monitor, manteniendo la misma columna de caída.
      startY = display.y - target.height
      startedAt = now()
      active = true
      window.setBounds({ ...target, y: startY }, false)
      timer = setTimer(tick, FRAME_MS)
      return { started: true, flightMs: FLIGHT_MS }
    } catch {
      finish('error', true)
      return { started: false, flightMs: FLIGHT_MS }
    }
  }

  // Al cancelar por arrastre se puede conservar el punto donde lo agarró el usuario.
  function cancel({ snapToTarget = true } = {}) {
    finish('cancelled', snapToTarget)
  }

  // Cerrar la aplicación cancela el vuelo y deja el controlador fuera de uso.
  function dispose() {
    if (disposed) return
    disposed = true
    finish('cancelled', true)
    clearScheduledFrame()
  }

  return Object.freeze({ start, cancel, isActive: () => active, dispose })
}

module.exports = { createCompanionDrop }

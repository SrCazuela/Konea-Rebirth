// Compartimos el controlador entre la web, Electron y las pruebas de Node.
;(function installAvatarEntrance(root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  if (typeof window === 'object' || typeof module === 'undefined')
    root.FocusBuddyEntrance = api
})(typeof globalThis === 'object' ? globalThis : this, function entranceApi() {
  'use strict'

  // La caída y el rebote llevan ritmos distintos; la carga tiene su propio límite.
  const FLIGHT_MS = 620
  const LANDING_MS = 820
  const LOAD_TIMEOUT_MS = 5_000
  const FLIGHT_FRAMES_MS = [0, 110, 230, 350, 470]

  // En las tarjetas hacemos caer una capa dentro del espacio del avatar.
  // El dibujo se apoya en los pies para que el aterrizaje no lo desplace de sitio.
  const FLIGHT = [
    {
      transform: 'translateY(-160%) scale(0.94, 1.06) rotate(-4deg)',
      offset: 0,
    },
    {
      transform: 'translateY(-145%) scale(0.98, 1.03) rotate(-2deg)',
      offset: 0.35,
    },
    { transform: 'translateY(0) scale(0.98, 1.08) rotate(0deg)', offset: 1 },
  ]
  // En el escritorio ya se mueve la ventana entera. Aquí solo inclinamos el
  // dibujo: desplazarlo también haría que cayese dos veces y se recortara.
  const SCREEN_FLIGHT = [
    { transform: 'translateY(0) scale(0.94, 0.98) rotate(-2deg)', offset: 0 },
    {
      transform: 'translateY(0) scale(0.96, 0.98) rotate(1.2deg)',
      offset: 0.35,
    },
    { transform: 'translateY(0) scale(0.98, 1) rotate(0deg)', offset: 1 },
  ]
  // Primero se comprime, luego rebota y acaba asentándose. Estas escalas dejan
  // espacio para el pelo y las manos del sexto frame, que es más ancho que idle.
  const LANDING = [
    { transform: 'translateY(0) scale(1.43, 1.6) rotate(0deg)', offset: 0 },
    {
      transform: 'translateY(0) scale(1.44, 1.18) rotate(-1deg)',
      offset: 0.12,
    },
    {
      transform: 'translateY(-3%) scale(1.25, 1.5) rotate(1deg)',
      offset: 0.3,
    },
    {
      transform: 'translateY(0) scale(1.43, 1.4) rotate(-0.6deg)',
      offset: 0.46,
    },
    {
      transform: 'translateY(-1%) scale(1.33, 1.55) rotate(0.4deg)',
      offset: 0.62,
    },
    {
      transform: 'translateY(0) scale(1.43, 1.56) rotate(0deg)',
      offset: 0.8,
    },
    { transform: 'translateY(0) scale(1.43, 1.6) rotate(0deg)', offset: 1 },
  ]

  // Cada avatar conserva su propia entrada; no se reinicia al cambiar de escena.
  function createEntrance(options) {
    // Sin la capa, la imagen y los seis dibujos no hay una secuencia que mostrar.
    if (
      !options?.element ||
      !options.image ||
      !Array.isArray(options.frames) ||
      options.frames.length !== 6 ||
      options.frames.some((source) => typeof source !== 'string' || !source)
    ) {
      throw new TypeError(
        'A chibi entrance needs a layer, image and six frames',
      )
    }

    // Las pruebas pueden sustituir las imágenes y el reloj sin abrir un navegador.
    const { element, image } = options
    const frames = [...options.frames]
    const screenFlight = options.flightMode === 'screen'
    const ImageConstructor = options.ImageConstructor ?? globalThis.Image
    const setTimer =
      options.setTimeout ??
      ((callback, delay) => globalThis.setTimeout(callback, delay))
    const clearTimer =
      options.clearTimeout ?? ((timer) => globalThis.clearTimeout(timer))
    // Guardamos lo que queda pendiente para poder cancelarlo todo de una vez.
    const timers = new Set()
    const animations = new Set()
    // Separamos carga, visibilidad y reproducción: tener los dibujos listos no
    // significa que el usuario esté viendo al compañero todavía.
    let preloaded = []
    let phase = 'waiting'
    let visible = false
    let enabled = true
    let reducedMotion = false
    let loaded = false
    let loading = false
    let finished = false
    let disposed = false
    let played = false
    let reason = null
    // Al cancelar, cambia esta marca y las respuestas antiguas dejan de servir.
    let generation = 0
    let loadTimer = null
    let preparingFlight = false
    let beforeFlightCalled = false

    // Quien usa el controlador puede consultar su estado sin modificarlo.
    function getSnapshot() {
      return Object.freeze({
        phase,
        playing: phase === 'playing',
        finished,
        played,
        visible,
        enabled,
        reducedMotion,
        reason,
      })
    }

    // La interfaz usa esta fase para ocultar el avatar normal y su burbuja.
    function publishPhase(nextPhase) {
      phase = nextPhase
      element.dataset.entrancePhase = phase
      element.hidden = phase !== 'playing'
      options.onPhaseChange?.(getSnapshot())
    }

    // Cada espera se registra aquí para no dejar temporizadores sueltos al salir.
    function later(callback, delay) {
      const timer = setTimer(() => {
        timers.delete(timer)
        callback()
      }, delay)
      timers.add(timer)
      return timer
    }

    // Soltamos efectos, cargas e imágenes tanto al terminar como al interrumpir.
    function stopResources() {
      for (const timer of timers) clearTimer(timer)
      timers.clear()
      loadTimer = null
      // Quitamos los callbacks antes de cancelar para no disparar otra salida.
      for (const animation of animations) {
        animation.onfinish = null
        animation.oncancel = null
        animation.cancel()
      }
      animations.clear()
      for (const picture of preloaded) {
        picture.onload = null
        picture.onerror = null
        // Si aún se estaba preparando una imagen, ya no necesitamos su carga.
        if (typeof picture.removeAttribute === 'function')
          picture.removeAttribute('src')
      }
      preloaded = []
      if (typeof image.removeAttribute === 'function')
        image.removeAttribute('src')
      loading = false
      loaded = false
      preparingFlight = false
    }

    // La salida se comunica una sola vez, incluso si coinciden varias cancelaciones.
    function finish(finishReason) {
      if (finished || disposed) return
      finished = true
      reason = finishReason
      // Una carga o respuesta de Electron que llegue tarde ya no podrá arrancar.
      generation += 1
      stopResources()
      delete element.dataset.entranceFrame
      delete element.dataset.entranceStage
      publishPhase('done')
      options.onFinish?.(getSnapshot())
    }

    // El número visible en el DOM empieza en uno, igual que los archivos del artista.
    function renderFrame(index) {
      image.setAttribute('src', frames[index])
      element.dataset.entranceFrame = String(index + 1)
    }

    // Encadenamos caída y aterrizaje sin conservar el efecto anterior sobre la capa.
    function playAnimation(keyframes, timing, onFinish) {
      const activeGeneration = generation
      const animation = element.animate(keyframes, {
        ...timing,
        fill: 'forwards',
      })
      animations.add(animation)
      // Solo una cancelación de esta reproducción puede cerrar la entrada actual.
      animation.oncancel = () => {
        if (generation === activeGeneration) finish('cancelled')
      }
      // Retiramos el efecto acabado antes de entregar el control a la siguiente fase.
      animation.onfinish = () => {
        if (generation !== activeGeneration || phase !== 'playing') return
        animation.onfinish = null
        animation.oncancel = null
        animation.cancel()
        animations.delete(animation)
        onFinish()
      }
    }

    // La duración puede venir de Electron para que ventana y dibujos caigan a la vez.
    function play(flightMs = FLIGHT_MS) {
      if (finished || disposed || !loaded || !visible || !enabled) return
      played = true
      renderFrame(0)
      element.dataset.entranceStage = 'fall'
      publishPhase('playing')
      try {
        playAnimation(
          screenFlight ? SCREEN_FLIGHT : FLIGHT,
          {
            duration: flightMs,
            easing: screenFlight
              ? 'linear'
              : 'cubic-bezier(0.45, 0, 0.8, 0.55)',
          },
          () => {
            try {
              // Al tocar suelo pasamos a la pose sentada y empieza el rebote.
              options.onFlightComplete?.()
              renderFrame(5)
              element.dataset.entranceStage = 'landing'
              playAnimation(
                LANDING,
                { duration: LANDING_MS, easing: 'ease-in-out' },
                () => finish('completed'),
              )
            } catch {
              finish('error')
            }
          },
        )
        // Repartimos las cinco poses de vuelo según lo que dure esta caída.
        for (let index = 1; index < FLIGHT_FRAMES_MS.length; index += 1) {
          later(
            () => {
              if (
                phase === 'playing' &&
                element.dataset.entranceStage === 'fall'
              )
                renderFrame(index)
            },
            Math.round((FLIGHT_FRAMES_MS[index] / FLIGHT_MS) * flightMs),
          )
        }
      } catch {
        finish('error')
      }
    }

    // En la web basta con animar la capa; el compañero flotante pide mover su ventana.
    function prepareFlight() {
      if (finished || disposed || preparingFlight || phase === 'playing') return
      if (!screenFlight) {
        play()
        return
      }
      // Los avisos repetidos de visibilidad no deben pedir una segunda caída.
      if (beforeFlightCalled) return
      beforeFlightCalled = true
      if (typeof options.beforeFlight !== 'function') {
        finish('skipped')
        return
      }
      preparingFlight = true
      const activeGeneration = generation
      publishPhase('loading')
      // Si el proceso principal no responde, recuperamos el avatar normal.
      const preparationTimer = later(
        () => finish('flight-timeout'),
        LOAD_TIMEOUT_MS,
      )
      void (async () => {
        try {
          // Los seis dibujos ya están listos. Electron decide las coordenadas
          // del monitor; esta capa solo espera el permiso y la duración.
          const result = await options.beforeFlight()
          if (generation !== activeGeneration) return
          clearTimer(preparationTimer)
          timers.delete(preparationTimer)
          preparingFlight = false
          if (result?.started !== true) {
            finish('skipped')
            return
          }
          // Acotamos el tiempo recibido para no dejar una entrada interminable.
          const flightMs =
            Number.isFinite(result.flightMs) &&
            result.flightMs >= 100 &&
            result.flightMs <= 10_000
              ? Math.round(result.flightMs)
              : 1_000
          play(flightMs)
        } catch {
          if (generation === activeGeneration) finish('error')
        }
      })()
    }

    // Preparamos cada dibujo antes de usarlo para evitar destellos entre frames.
    function decode(source) {
      const picture = new ImageConstructor()
      picture.decoding = 'async'
      preloaded.push(picture)
      if (typeof picture.decode === 'function') {
        picture.src = source
        return picture.decode()
      }
      // También funciona si el navegador solo ofrece los eventos clásicos de carga.
      return new Promise((resolve, reject) => {
        picture.onload = resolve
        picture.onerror = reject
        picture.src = source
        if (picture.complete && picture.naturalWidth > 0) resolve()
      })
    }

    // La precarga empieza al aparecer el avatar y se comparte entre los avisos de estado.
    function preload() {
      if (loading || loaded || finished || disposed) return
      // Un entorno sin animaciones sigue mostrando el personaje estático.
      if (typeof ImageConstructor !== 'function' || !element.animate) {
        finish('unsupported')
        return
      }
      loading = true
      const activeGeneration = generation
      publishPhase('loading')
      loadTimer = later(() => finish('load-timeout'), LOAD_TIMEOUT_MS)
      // Cargamos en orden y esperamos la secuencia completa. Estas imágenes
      // solo se conservan durante la entrada, no durante toda la sesión.
      void (async () => {
        for (const source of frames) {
          if (generation !== activeGeneration) return
          await decode(source)
        }
        if (generation !== activeGeneration) return
        // La carga ya acabó; su límite no debe cancelar la animación más adelante.
        if (loadTimer !== null) {
          clearTimer(loadTimer)
          timers.delete(loadTimer)
          loadTimer = null
        }
        loading = false
        loaded = true
        // Si se ocultó mientras cargaba, dejamos todo preparado hasta que vuelva.
        if (visible && enabled) prepareFlight()
        else publishPhase('waiting')
      })().catch(() => {
        if (generation === activeGeneration) finish('error')
      })
    }

    // Aplicamos solo los campos recibidos y mantenemos los demás valores actuales.
    function update(next = {}) {
      if (disposed) return getSnapshot()
      if (Object.hasOwn(next, 'visible')) visible = next.visible === true
      if (Object.hasOwn(next, 'enabled')) enabled = next.enabled !== false
      if (Object.hasOwn(next, 'reducedMotion'))
        reducedMotion = next.reducedMotion === true
      if (finished) return getSnapshot()
      // La preferencia de movimiento reducido tiene prioridad sobre la entrada.
      if (reducedMotion) {
        finish('reduced-motion')
      } else if (
        (phase === 'playing' || preparingFlight) &&
        (!visible || !enabled)
      ) {
        // Ocultar o desactivar un personaje que ya estaba cayendo termina esa entrada.
        finish(visible ? 'disabled' : 'hidden')
      } else if (visible && enabled && phase !== 'playing') {
        if (loaded) prepareFlight()
        else preload()
      }
      return getSnapshot()
    }

    // Al desmontar la vista no dejamos cargas ni respuestas capaces de reactivarla.
    function dispose() {
      if (disposed) return
      disposed = true
      generation += 1
      stopResources()
      delete element.dataset.entranceFrame
      delete element.dataset.entranceStage
      publishPhase('disposed')
    }

    // La interfaz conoce el estado inicial antes de recibir su primer update.
    publishPhase('waiting')
    return Object.freeze({
      update,
      getSnapshot,
      isPlaying: () => phase === 'playing',
      dispose,
    })
  }

  return Object.freeze({ createEntrance })
})

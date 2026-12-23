const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createEntrance } = require('./avatar-entrance.js')

// Avanzamos el reloj a mano para comprobar tiempos y cancelaciones sin esperas reales.
function fakeClock() {
  let now = 0
  let sequence = 0
  const pending = new Map()
  return {
    setTimeout(callback, delay) {
      const timer = ++sequence
      pending.set(timer, { at: now + delay, callback })
      return timer
    },
    clearTimeout(timer) {
      pending.delete(timer)
    },
    advance(milliseconds) {
      const end = now + milliseconds
      while (pending.size) {
        const [timer, job] = [...pending.entries()].sort(
          (left, right) => left[1].at - right[1].at || left[0] - right[0],
        )[0]
        if (job.at > end) break
        now = job.at
        pending.delete(timer)
        job.callback()
      }
      now = end
    },
    pendingCount: () => pending.size,
  }
}

// Dejamos resolver las promesas de carga antes de comprobar qué hizo el controlador.
async function flushDecodes() {
  for (let index = 0; index < 16; index += 1) await Promise.resolve()
}

// Preparamos los dobles de prueba y su estado inicial para observar cada cambio de forma aislada.
function fixture({
  decoding = () => Promise.resolve(),
  animate,
  ...entranceOptions
} = {}) {
  const clock = fakeClock()
  const playedAnimations = []
  const decoded = []
  const phases = []
  const finished = []
  const shownFrames = []
  const image = {
    setAttribute(name, value) {
      if (name === 'src') shownFrames.push(value)
    },
  }
  const element = {
    hidden: false,
    dataset: {},
    animate:
      animate ??
      ((frames, timing) => {
        const animation = {
          frames,
          timing,
          onfinish: null,
          oncancel: null,
          cancelled: false,
          finish() {
            animation.onfinish?.()
          },
          cancel() {
            animation.cancelled = true
            animation.oncancel?.()
          },
        }
        playedAnimations.push(animation)
        return animation
      }),
  }
  class FakeImage {
    decode() {
      decoded.push(this.src)
      return decoding(this.src)
    }
    removeAttribute(name) {
      if (name === 'src') this.src = ''
    }
  }
  const entrance = createEntrance({
    element,
    image,
    frames: Array.from({ length: 6 }, (_, index) => `moving-${index + 1}.png`),
    ImageConstructor: FakeImage,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    onPhaseChange: (snapshot) => phases.push(snapshot.phase),
    onFinish: (snapshot) => finished.push(snapshot),
    ...entranceOptions,
  })
  return {
    entrance,
    clock,
    playedAnimations,
    decoded,
    phases,
    finished,
    shownFrames,
    element,
  }
}

// Esperamos los seis dibujos y una aparición visible antes de reproducir una sola caída.
test('waits for visibility, decodes all drawings and plays flight then slime landing once', async () => {
  const f = fixture()
  assert.equal(f.element.hidden, true)
  assert.deepEqual(f.decoded, [])
  f.entrance.update({ visible: false })
  assert.equal(f.entrance.getSnapshot().phase, 'waiting')
  f.entrance.update({ visible: true })
  assert.equal(f.entrance.getSnapshot().phase, 'loading')
  assert.equal(f.element.hidden, true)
  await flushDecodes()
  assert.deepEqual(f.decoded, [
    'moving-1.png',
    'moving-2.png',
    'moving-3.png',
    'moving-4.png',
    'moving-5.png',
    'moving-6.png',
  ])
  assert.equal(f.entrance.isPlaying(), true)
  assert.equal(f.element.hidden, false)
  f.clock.advance(470)
  assert.deepEqual(f.shownFrames, f.decoded.slice(0, 5))
  for (let index = 0; index < 20; index += 1)
    f.entrance.update({ visible: true, reducedMotion: false, enabled: true })
  assert.equal(f.playedAnimations.length, 1)
  f.playedAnimations[0].finish()
  assert.equal(f.element.dataset.entranceStage, 'landing')
  assert.equal(f.shownFrames.at(-1), 'moving-6.png')
  assert.equal(f.playedAnimations.length, 2)
  const landingScales = f.playedAnimations[1].frames.map(({ transform }) =>
    transform
      .match(/scale\(([\d.]+), ([\d.]+)\)/)
      .slice(1)
      .map(Number),
  )
  // El aterrizaje debe dejar espacio al pelo y a los brazos más anchos de la pose sentada.
  assert.ok(landingScales.every(([x, y]) => x <= 1.44 && y <= 1.6))
  assert.ok(landingScales[1][1] < landingScales[0][1])
  assert.ok(landingScales[2][1] > landingScales[1][1])
  f.playedAnimations[1].finish()
  assert.equal(f.entrance.getSnapshot().reason, 'completed')
  assert.equal(f.element.hidden, true)
  assert.equal(f.clock.pendingCount(), 0)
  assert.equal(f.finished.length, 1)
  assert.ok(f.playedAnimations.every((animation) => animation.cancelled))
  f.entrance.update({ visible: false })
  f.entrance.update({ visible: true })
  assert.equal(f.playedAnimations.length, 2)
})

// Movimiento reducido evita tanto la animación como su precarga de imágenes.
test('reduced motion skips entry permanently without decoding or animating', async () => {
  const f = fixture()
  f.entrance.update({ visible: true, reducedMotion: true })
  f.entrance.update({ reducedMotion: false })
  await flushDecodes()
  assert.equal(f.entrance.getSnapshot().reason, 'reduced-motion')
  assert.equal(f.finished.length, 1)
  assert.equal(f.clock.pendingCount(), 0)
  assert.deepEqual(f.decoded, [])
  assert.deepEqual(f.playedAnimations, [])
})

// Ocultarse durante la carga conserva lo preparado para la siguiente aparición.
test('temporarily hiding while decoding waits until visible without replaying preload', async () => {
  const f = fixture()
  f.entrance.update({ visible: true })
  f.entrance.update({ visible: false })
  await flushDecodes()
  assert.equal(f.entrance.getSnapshot().phase, 'waiting')
  assert.equal(f.playedAnimations.length, 0)
  assert.equal(f.decoded.length, 6)
  f.entrance.update({ visible: true })
  assert.equal(f.playedAnimations.length, 1)
  assert.equal(f.decoded.length, 6)
  f.entrance.dispose()
})

// Una entrada interrumpida libera sus efectos y no vuelve a arrancar con el mismo controlador.
test('hiding a playing entry releases effects and timers and does not restart on return', async () => {
  const f = fixture()
  f.entrance.update({ visible: true })
  await flushDecodes()
  f.entrance.update({ visible: false })
  assert.equal(f.entrance.getSnapshot().reason, 'hidden')
  assert.equal(f.playedAnimations[0].cancelled, true)
  assert.equal(f.clock.pendingCount(), 0)
  assert.equal(f.element.hidden, true)
  f.entrance.update({ visible: true })
  f.clock.advance(10_000)
  assert.equal(f.playedAnimations.length, 1)
  assert.equal(f.finished.length, 1)
})

// Desactivar antes de aparecer permite esperar; cambiar de personaje durante el vuelo lo cancela.
test('disabled before display waits; switching character during entry cancels it', async () => {
  const f = fixture()
  f.entrance.update({ visible: true, enabled: false })
  assert.equal(f.entrance.getSnapshot().phase, 'waiting')
  assert.deepEqual(f.decoded, [])
  f.entrance.update({ enabled: true })
  await flushDecodes()
  f.entrance.update({ enabled: false })
  assert.equal(f.entrance.getSnapshot().reason, 'disabled')
  assert.equal(f.clock.pendingCount(), 0)
})

// Una imagen que termina de cargar después del cierre ya no puede mostrar la capa.
test('disposing during decoding prevents a late resolution from displaying the layer', async () => {
  let resolveDecode
  const f = fixture({
    decoding: () =>
      new Promise((resolve) => {
        resolveDecode = resolve
      }),
  })
  f.entrance.update({ visible: true })
  f.entrance.dispose()
  resolveDecode()
  await flushDecodes()
  assert.equal(f.entrance.getSnapshot().phase, 'disposed')
  assert.equal(f.element.hidden, true)
  assert.equal(f.clock.pendingCount(), 0)
  assert.equal(f.playedAnimations.length, 0)
  assert.equal(f.finished.length, 0)
})

// Si falla la carga o vence su espera, vuelve el avatar normal y se avisa una sola vez.
test('decode failure or timeout gracefully keeps the normal avatar and finishes once', async () => {
  const failed = fixture({
    decoding: () => Promise.reject(new Error('missing')),
  })
  failed.entrance.update({ visible: true })
  await flushDecodes()
  assert.equal(failed.entrance.getSnapshot().reason, 'error')
  assert.equal(failed.element.hidden, true)
  assert.equal(failed.clock.pendingCount(), 0)
  const stalled = fixture({ decoding: () => new Promise(() => {}) })
  stalled.entrance.update({ visible: true })
  stalled.clock.advance(5_000)
  assert.equal(stalled.entrance.getSnapshot().reason, 'load-timeout')
  assert.equal(stalled.finished.length, 1)
  assert.equal(stalled.clock.pendingCount(), 0)
})

// Los fallos del navegador al crear o cancelar un efecto no deben dejar trabajo pendiente.
test('animation creation errors and externally cancelled effects leave no pending work', async () => {
  const failed = fixture({
    animate: () => {
      throw new Error('unsupported')
    },
  })
  failed.entrance.update({ visible: true })
  await flushDecodes()
  assert.equal(failed.entrance.getSnapshot().reason, 'error')
  assert.equal(failed.clock.pendingCount(), 0)
  const cancelled = fixture()
  cancelled.entrance.update({ visible: true })
  await flushDecodes()
  cancelled.playedAnimations[0].cancel()
  assert.equal(cancelled.entrance.getSnapshot().reason, 'cancelled')
  assert.equal(cancelled.clock.pendingCount(), 0)
})

// El vuelo nativo espera la autorización y usa su duración sin desplazar otra vez la imagen.
test('screen flight waits for decoded assets and one native handshake, then uses its duration without a second fall', async () => {
  let resolveFlight
  let nativeStarts = 0
  let nativeCompletions = 0
  const f = fixture({
    flightMode: 'screen',
    beforeFlight() {
      nativeStarts += 1
      assert.equal(f.decoded.length, 6)
      return new Promise((resolve) => {
        resolveFlight = resolve
      })
    },
    onFlightComplete() {
      nativeCompletions += 1
    },
  })
  f.entrance.update({ visible: true })
  await flushDecodes()
  assert.equal(nativeStarts, 1)
  assert.equal(f.entrance.getSnapshot().phase, 'loading')
  assert.equal(f.element.hidden, true)
  for (let index = 0; index < 10; index += 1)
    f.entrance.update({ visible: true, enabled: true })
  assert.equal(nativeStarts, 1)
  assert.equal(f.playedAnimations.length, 0)
  resolveFlight({ started: true, flightMs: 1_000 })
  await flushDecodes()
  assert.equal(f.playedAnimations[0].timing.duration, 1_000)
  assert.ok(
    f.playedAnimations[0].frames.every(({ transform }) =>
      transform.startsWith('translateY(0)'),
    ),
  )
  f.clock.advance(758)
  assert.deepEqual(f.shownFrames, f.decoded.slice(0, 5))
  f.playedAnimations[0].finish()
  assert.equal(nativeCompletions, 1)
  assert.equal(f.shownFrames.at(-1), 'moving-6.png')
  f.playedAnimations[1].finish()
  assert.equal(f.entrance.getSnapshot().reason, 'completed')
  assert.equal(f.clock.pendingCount(), 0)
  f.entrance.update({ visible: true })
  assert.equal(nativeStarts, 1)
})

// Sin un inicio nativo confirmado se recupera el personaje estático, no una caída local de reemplazo.
test('declined, missing or rejected native handshakes restore the static avatar without a local fall', async () => {
  for (const beforeFlight of [
    undefined,
    () => Promise.resolve({ started: false, flightMs: 0 }),
    () => Promise.reject(new Error('native drop unavailable')),
  ]) {
    const f = fixture({ flightMode: 'screen', beforeFlight })
    f.entrance.update({ visible: true })
    await flushDecodes()
    assert.equal(f.element.hidden, true)
    assert.equal(f.finished.length, 1)
    assert.equal(f.playedAnimations.length, 0)
    assert.equal(f.clock.pendingCount(), 0)
    assert.ok(['skipped', 'error'].includes(f.entrance.getSnapshot().reason))
  }
})

// Una respuesta tardía de Electron no puede resucitar una entrada cancelada o desmontada.
test('cancelled or disposed native handshakes cannot start a late animation', async () => {
  for (const cancel of [
    (entrance) => entrance.update({ reducedMotion: true }),
    (entrance) => entrance.update({ visible: false }),
    (entrance) => entrance.update({ enabled: false }),
    (entrance) => entrance.dispose(),
  ]) {
    let resolveFlight
    const f = fixture({
      flightMode: 'screen',
      beforeFlight: () =>
        new Promise((resolve) => {
          resolveFlight = resolve
        }),
    })
    f.entrance.update({ visible: true })
    await flushDecodes()
    cancel(f.entrance)
    resolveFlight({ started: true, flightMs: 1_000 })
    await flushDecodes()
    assert.equal(f.element.hidden, true)
    assert.equal(f.playedAnimations.length, 0)
    assert.equal(f.clock.pendingCount(), 0)
    assert.ok(['done', 'disposed'].includes(f.entrance.getSnapshot().phase))
  }
})

// La espera del puente tiene un límite y una duración recibida fuera de rango no se usa tal cual.
test('a stalled native handshake times out and invalid native durations remain bounded', async () => {
  const stalled = fixture({
    flightMode: 'screen',
    beforeFlight: () => new Promise(() => {}),
  })
  stalled.entrance.update({ visible: true })
  await flushDecodes()
  stalled.clock.advance(5_000)
  assert.equal(stalled.entrance.getSnapshot().reason, 'flight-timeout')
  assert.equal(stalled.finished.length, 1)
  assert.equal(stalled.clock.pendingCount(), 0)
  const malformed = fixture({
    flightMode: 'screen',
    beforeFlight: () => Promise.resolve({ started: true, flightMs: Infinity }),
  })
  malformed.entrance.update({ visible: true })
  await flushDecodes()
  assert.equal(malformed.playedAnimations[0].timing.duration, 1_000)
  malformed.entrance.dispose()
  assert.equal(malformed.clock.pendingCount(), 0)
})

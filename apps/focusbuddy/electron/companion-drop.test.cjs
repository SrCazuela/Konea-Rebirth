const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createCompanionDrop } = require('./companion-drop.cjs')

// Preparamos los dobles de prueba y su estado inicial para observar cada cambio de forma aislada.
function fixture(overrides = {}) {
  let time = 0
  let sequence = 0
  let allowed = true
  let destroyed = false
  const pending = new Map()
  const positions = []
  const finished = []
  const target = { x: 1670, y: 730, width: 230, height: 290 }
  const display = { x: 0, y: 0, width: 1920, height: 1080 }
  const window = {
    isDestroyed: () => destroyed,
    setBounds(bounds, animate) {
      positions.push({ ...bounds, animate, active: drop.isActive() })
    },
  }
  const drop = createCompanionDrop({
    getWindow: () => window,
    getTargetBounds: () => target,
    getDisplayBounds: () => display,
    isAllowed: () => allowed,
    onFinish: (value) => finished.push(value),
    now: () => time,
    setTimeout(callback, delay) {
      const id = ++sequence
      pending.set(id, { at: time + delay, callback })
      return id
    },
    clearTimeout: (id) => pending.delete(id),
    ...overrides,
  })
  // Ejecutamos en orden los pasos del reloj falso hasta alcanzar el instante solicitado.
  function advance(milliseconds) {
    const until = time + milliseconds
    while (pending.size) {
      const [id, job] = [...pending].sort((a, b) => a[1].at - b[1].at)[0]
      if (job.at > until) break
      pending.delete(id)
      time = job.at
      job.callback()
    }
    time = until
  }
  return {
    drop,
    target,
    display,
    window,
    positions,
    finished,
    advance,
    pendingCount: () => pending.size,
    setAllowed: (value) => {
      allowed = value
    },
    destroy: () => {
      destroyed = true
    },
  }
}

// La caída debe recorrer el monitor y acabar en el destino sin cambiar su columna ni su tamaño.
test('travels from above the monitor to the saved destination without changing horizontal position or size', () => {
  const f = fixture()
  const started = f.drop.start()
  assert.equal(started.started, true)
  assert.equal(f.positions[0].y, -f.target.height)
  f.advance(started.flightMs / 2)
  assert.ok(f.positions.at(-1).y < f.target.y)
  f.advance(started.flightMs)
  assert.equal(f.drop.isActive(), false)
  assert.equal(f.positions.at(-1).y, f.target.y)
  assert.ok(
    f.positions.every(
      ({ x, width, height, animate, active }) =>
        x === f.target.x &&
        width === f.target.width &&
        height === f.target.height &&
        animate === false &&
        active,
    ),
  )
  assert.ok(
    f.positions.every(
      (position, index) =>
        index === 0 || position.y >= f.positions[index - 1].y,
    ),
  )
  assert.equal(f.finished[0].reason, 'completed')
  assert.equal(f.pendingCount(), 0)
})

// Un monitor colocado arriba o a la izquierda también usa coordenadas lógicas válidas.
test('retains logical coordinates for a secondary monitor above and left of the primary display', () => {
  const display = { x: -1920, y: -1080, width: 1920, height: 1080 }
  const target = { x: -300, y: -340, width: 230, height: 290 }
  const f = fixture({
    getTargetBounds: () => target,
    getDisplayBounds: () => display,
  })
  const { flightMs } = f.drop.start()
  assert.equal(f.positions[0].y, display.y - target.height)
  f.advance(flightMs)
  assert.equal(f.positions.at(-1).x, target.x)
  assert.equal(f.positions.at(-1).y, target.y)
})

// Pedir el vuelo dos veces no lo reinicia, aunque otra aparición posterior sí puede iniciarlo.
test('duplicate start requests do not restart the flight, and a later reveal may start a new flight', () => {
  const f = fixture()
  const first = f.drop.start()
  f.advance(300)
  const count = f.positions.length
  assert.deepEqual(f.drop.start(), first)
  assert.equal(f.positions.length, count)
  f.advance(first.flightMs)
  assert.equal(f.finished.length, 1)
  assert.equal(f.drop.start().started, true)
  assert.equal(f.positions.at(-1).y, -f.target.height)
  f.drop.cancel()
})

// Ocultar o cambiar la política de movimiento cancela y devuelve la ventana a su destino.
test('hiding or switching motion policy cancels and restores the saved destination', () => {
  const f = fixture()
  f.setAllowed(false)
  assert.equal(f.drop.start().started, false)
  assert.equal(f.positions.length, 0)
  f.setAllowed(true)
  f.drop.start()
  f.advance(200)
  f.setAllowed(false)
  f.advance(20)
  assert.equal(f.positions.at(-1).y, f.target.y)
  assert.equal(f.drop.isActive(), false)
  assert.equal(f.pendingCount(), 0)
  assert.equal(f.finished.at(-1).reason, 'cancelled')
})

// Al agarrar el compañero conservamos el punto del arrastre, sin devolverlo al destino anterior.
test('a user drag can cancel without snapping the native window back to its old destination', () => {
  const f = fixture()
  f.drop.start()
  f.advance(200)
  const count = f.positions.length
  f.drop.cancel({ snapToTarget: false })
  f.advance(2000)
  assert.equal(f.positions.length, count)
  assert.equal(f.pendingCount(), 0)
  assert.equal(f.finished[0].reason, 'cancelled')
})

// Una ventana destruida o un rectángulo inválido no deben dejar temporizadores activos.
test('destroyed windows and invalid geometry never leave work scheduled', () => {
  const f = fixture()
  f.destroy()
  assert.equal(f.drop.start().started, false)
  assert.equal(f.pendingCount(), 0)
  for (const bounds of [
    null,
    { x: NaN, y: 0, width: 230, height: 290 },
    { x: 0, y: 0, width: 0, height: 290 },
  ]) {
    const invalid = fixture({ getTargetBounds: () => bounds })
    assert.equal(invalid.drop.start().started, false)
    assert.equal(invalid.pendingCount(), 0)
  }
  const active = fixture()
  active.drop.start()
  active.destroy()
  active.advance(20)
  assert.equal(active.drop.isActive(), false)
  assert.equal(active.finished[0].reason, 'unavailable')
})

// Una posición guardada en otra distribución de monitores queda limitada al monitor actual.
test('outdated saved positions are bounded to the current monitor', () => {
  const f = fixture({
    getTargetBounds: () => ({ x: 9000, y: 9000, width: 230, height: 290 }),
  })
  const { flightMs } = f.drop.start()
  f.advance(flightMs)
  assert.equal(f.positions.at(-1).x, 1920 - 230)
  assert.equal(f.positions.at(-1).y, 1080 - 290)
})

// Los errores nativos y el cierre limpian el vuelo y evitan que el controlador se use de nuevo.
test('native movement errors and disposal restore safely, clear timers and prohibit later starts', () => {
  const failed = fixture({
    getWindow: () => ({
      isDestroyed: () => false,
      setBounds: () => {
        throw new Error('Native move failed')
      },
    }),
  })
  assert.equal(failed.drop.start().started, false)
  assert.equal(failed.drop.isActive(), false)
  assert.equal(failed.pendingCount(), 0)
  assert.equal(failed.finished[0].reason, 'error')
  const f = fixture()
  f.drop.start()
  f.advance(200)
  f.drop.dispose()
  assert.equal(f.positions.at(-1).y, f.target.y)
  assert.equal(f.pendingCount(), 0)
  f.drop.dispose()
  assert.equal(f.drop.start().started, false)
})

// Ni un callback ejecutado al cerrar debe poder volver a iniciar el controlador destruido.
test('disposal cannot be restarted by a synchronous completion callback', () => {
  let restarted
  const f = fixture({
    onFinish: () => {
      restarted = f.drop.start()
    },
  })
  f.drop.start()
  f.drop.dispose()
  assert.equal(restarted.started, false)
  assert.equal(f.drop.isActive(), false)
  assert.equal(f.pendingCount(), 0)
})

// Con Windows al 125 %, cada paso fija el tamaño original para no acumular redondeos.
test('pins requested dimensions on every frame so 125% Windows scaling cannot accumulate size drift', () => {
  const requested = { x: 1600, y: 650, width: 290, height: 350 }
  const frames = []
  const measured = []
  let positionOnlyCalls = 0
  const window = {
    isDestroyed: () => false,
    setPosition() {
      positionOnlyCalls += 1
      throw new Error(
        'Position-only updates must not carry rounded sizes forward',
      )
    },
    setBounds(bounds) {
      frames.push(bounds)
      // Con Windows al 125 %, los píxeles físicos pueden volver como medidas lógicas fraccionarias.
      measured.push({
        width: Math.ceil(bounds.width * 1.25) / 1.25,
        height: Math.ceil(bounds.height * 1.25) / 1.25,
      })
    },
  }
  const f = fixture({
    getWindow: () => window,
    getTargetBounds: () => requested,
  })
  const { flightMs } = f.drop.start()
  f.advance(flightMs)
  assert.ok(frames.length > 2)
  assert.equal(positionOnlyCalls, 0)
  assert.ok(
    frames.every(
      ({ width, height }) =>
        width === requested.width && height === requested.height,
    ),
  )
  assert.equal(
    new Set(measured.map(({ width, height }) => `${width}:${height}`)).size,
    1,
  )
  assert.ok(
    measured.every(
      ({ width, height }) =>
        Math.abs(width - requested.width) <= 1 &&
        Math.abs(height - requested.height) <= 1,
    ),
  )
  assert.deepEqual(frames.at(-1), requested)
})

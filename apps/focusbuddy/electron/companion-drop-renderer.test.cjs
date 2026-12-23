const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')

const rendererSource = readFileSync(
  path.join(__dirname, 'companion.js'),
  'utf8',
)

// El preload ofrece acciones concretas y filtra eventos; no deja elegir coordenadas de ventana.
test('companion preload exposes argument-free drop capabilities without exposing window coordinates', async () => {
  const calls = []
  const listeners = new Map()
  let bridge
  vm.runInNewContext(
    readFileSync(path.join(__dirname, 'companion-preload.cjs'), 'utf8'),
    {
      require(name) {
        assert.equal(name, 'electron')
        return {
          contextBridge: {
            exposeInMainWorld(_name, value) {
              bridge = value
            },
          },
          ipcRenderer: {
            invoke: async (channel, ...args) => {
              calls.push({ channel, args })
              return { started: true, flightMs: 1_000 }
            },
            on: (channel, listener) => listeners.set(channel, listener),
            removeListener(channel, listener) {
              if (listeners.get(channel) === listener) listeners.delete(channel)
            },
          },
        }
      },
    },
  )
  assert.equal(Object.isFrozen(bridge), true)
  await bridge.startCompanionDrop({ x: 9999, y: -9999 })
  await bridge.cancelCompanionDrop('arbitrary-channel')
  assert.deepEqual(calls, [
    { channel: 'focusbuddy:start-companion-drop', args: [] },
    { channel: 'focusbuddy:cancel-companion-drop', args: [] },
  ])
  for (const forbidden of ['ipcRenderer', 'setPosition', 'setBounds', 'send'])
    assert.equal(Object.hasOwn(bridge, forbidden), false)
  const events = []
  const unsubscribe = bridge.onCompanionDropEnded((value) => events.push(value))
  const listener = listeners.get('focusbuddy:companion-drop-ended')
  for (const invalid of [null, 'cancelled', {}, { reason: 'arbitrary' }])
    listener({}, invalid)
  assert.equal(events.length, 0)
  listener({}, { reason: 'cancelled', target: { x: 123, y: 456 } })
  assert.equal(events.length, 1)
  assert.equal(events[0].reason, 'cancelled')
  assert.deepEqual(Object.keys(events[0]), ['reason'])
  unsubscribe()
  assert.equal(listeners.has('focusbuddy:companion-drop-ended'), false)
  assert.doesNotThrow(() => bridge.onCompanionDropEnded(null)())
})

// Simulamos DOM, puente y eventos para reproducir el ciclo de vida de la ventana.
function rendererFixture({ withBridge = true } = {}) {
  const nodes = new Map()
  const documentEvents = new Map()
  const windowEvents = new Map()
  const subscriptions = {}
  const entrances = []
  let preferenceResolver
  let startCalls = 0
  let cancelCalls = 0
  // El nodo simulado conserva los listeners y valores que necesita el escenario.
  const node = (selector) => {
    if (!nodes.has(selector))
      nodes.set(selector, {
        dataset: {},
        hidden: false,
        setAttribute() {},
        getAttribute() {},
        addEventListener() {},
      })
    return nodes.get(selector)
  }
  const document = {
    visibilityState: 'visible',
    querySelector: node,
    documentElement: { dataset: {}, classList: { toggle() {} } },
    addEventListener: (name, callback) => documentEvents.set(name, callback),
  }
  const bridge = {
    getPreferences: () =>
      new Promise((resolve) => {
        preferenceResolver = resolve
      }),
    getSessionState: async () => ({ status: 'idle', title: 'Listo' }),
    onPreferences: (callback) => (subscriptions.preferences = callback),
    onSessionState: (callback) => (subscriptions.session = callback),
    onCompanionDropEnded(callback) {
      subscriptions.dropEnded = callback
      return () => {
        subscriptions.dropEnded = null
      }
    },
    startCompanionDrop: async () => {
      startCalls += 1
      return { started: true, flightMs: 1_000 }
    },
    cancelCompanionDrop: async () => {
      cancelCalls += 1
    },
  }
  const context = {
    document,
    Image: class {},
    window: {
      focusBuddyDesktop: withBridge ? bridge : undefined,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener: (name, callback) => windowEvents.set(name, callback),
      FocusBuddyMotion: {
        resolveMotionPolicy: (preferences) => !!preferences.reducedMotion,
        resolveMotionPreference: () => 'system',
      },
      FocusBuddyAvatars: {
        animations: {},
        entranceFrames: Array.from({ length: 6 }, (_, index) => `${index}.png`),
        chibi: { idle: {}, typing: {} },
        createScenePreloader: () => () => {},
        sceneForSession: () => 'idle',
      },
      FocusBuddyAnimation: {
        createAnimator: () => ({ update() {}, dispose() {} }),
      },
      FocusBuddyEntrance: {
        createEntrance(options) {
          const entrance = {
            options,
            updates: [],
            playing: false,
            disposed: false,
            update(update) {
              this.updates.push(update)
            },
            isPlaying() {
              return this.playing
            },
            dispose() {
              this.disposed = true
            },
          }
          entrances.push(entrance)
          options.onPhaseChange({ phase: 'waiting', playing: false })
          return entrance
        },
      },
    },
  }
  vm.runInNewContext(rendererSource, context)
  return {
    document,
    documentEvents,
    windowEvents,
    nodes,
    subscriptions,
    entrances,
    resolvePreferences: (value) => preferenceResolver(value),
    startCalls: () => startCalls,
    cancelCalls: () => cancelCalls,
  }
}

// Las preferencias habilitan la entrada y los avisos repetidos de sesión no la vuelven a crear.
test('companion waits for saved preferences, keeps session refreshes from replaying and rearms on a new appearance', async () => {
  const fixture = rendererFixture()
  assert.equal(fixture.entrances[0].options.flightMode, 'screen')
  assert.equal(fixture.entrances[0].updates.at(-1).visible, false)
  fixture.resolvePreferences({ companionCharacter: 'chibi' })
  await Promise.resolve()
  await Promise.resolve()
  const first = fixture.entrances.at(-1)
  assert.equal(first.updates.at(-1).visible, true)
  assert.equal(fixture.startCalls(), 0)
  for (let index = 0; index < 8; index += 1)
    fixture.subscriptions.session({ status: 'active', title: 'Sesión' })
  assert.equal(fixture.entrances.length, 2)
  fixture.document.visibilityState = 'hidden'
  fixture.documentEvents.get('visibilitychange')()
  assert.equal(first.updates.at(-1).visible, false)
  fixture.document.visibilityState = 'visible'
  fixture.documentEvents.get('visibilitychange')()
  assert.equal(first.disposed, true)
  assert.equal(fixture.entrances.length, 3)
  assert.equal(fixture.entrances.at(-1).updates.at(-1).visible, true)
})

// Interrumpir o cerrar cancela el vuelo y mantiene a la burbuja coordinada con la animación.
test('companion cancels the native drop for interruption and unload and keeps the bubble aware of the animation phase', async () => {
  const fixture = rendererFixture()
  const entrance = fixture.entrances[0]
  await entrance.options.beforeFlight()
  const updatesBeforeNativeEnd = entrance.updates.length
  fixture.subscriptions.dropEnded({ reason: 'completed' })
  assert.equal(entrance.updates.length, updatesBeforeNativeEnd)
  fixture.subscriptions.dropEnded({ reason: 'cancelled' })
  assert.ok(entrance.updates.some((update) => update.enabled === false))
  entrance.options.onPhaseChange({ phase: 'playing', playing: true })
  assert.equal(fixture.nodes.get('.companion').dataset.entrance, 'playing')
  entrance.playing = true
  fixture.documentEvents.get('pointerdown')()
  assert.equal(entrance.updates.at(-1).enabled, false)
  entrance.options.onFinish({ reason: 'disabled' })
  await Promise.resolve()
  assert.equal(fixture.cancelCalls(), 1)
  entrance.options.onFinish({ reason: 'completed' })
  await Promise.resolve()
  assert.equal(fixture.cancelCalls(), 1)
  fixture.windowEvents.get('beforeunload')()
  await Promise.resolve()
  assert.equal(fixture.cancelCalls(), 2)
  assert.equal(entrance.disposed, true)
  assert.equal(fixture.subscriptions.dropEnded, null)
})

// Una vista HTML sin proceso principal sigue mostrando el personaje sin intentar mover una ventana.
test('a standalone companion preview skips native motion and restores its ordinary avatar', () => {
  const fixture = rendererFixture({ withBridge: false })
  assert.ok(
    fixture.entrances[0].updates.some(
      (update) => update.reducedMotion === true,
    ),
  )
  assert.equal(fixture.startCalls(), 0)
})

// Electron puede informar visible aunque show sea false; la preferencia desactivada debe impedir el vuelo.
test('a disabled show:false companion with a visible document does not consume its entrance before enabling', async () => {
  const fixture = rendererFixture()
  fixture.resolvePreferences({
    companionCharacter: 'chibi',
    companionEnabled: false,
  })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(fixture.document.visibilityState, 'visible')
  const initial = fixture.entrances.at(-1)
  assert.equal(initial.updates.at(-1).visible, false)
  assert.equal(initial.updates.at(-1).enabled, false)
  for (let index = 0; index < 5; index += 1)
    fixture.subscriptions.session({ status: 'idle', title: 'Esperando' })
  assert.equal(fixture.entrances.length, 1)
  assert.equal(fixture.startCalls(), 0)
  fixture.subscriptions.preferences({
    companionCharacter: 'chibi',
    companionEnabled: true,
  })
  assert.equal(initial.disposed, true)
  assert.equal(fixture.entrances.length, 2)
  const shown = fixture.entrances.at(-1)
  assert.equal(shown.updates.at(-1).visible, true)
  assert.equal(shown.updates.at(-1).enabled, true)
  fixture.documentEvents.get('visibilitychange')()
  fixture.subscriptions.preferences({
    companionCharacter: 'chibi',
    companionEnabled: true,
  })
  assert.equal(fixture.entrances.length, 2)
  await shown.options.beforeFlight()
  assert.equal(fixture.startCalls(), 1)
})

// Salir por encima del monitor no equivale a ocultar el compañero, pero una cancelación nativa sí debe asentarlo.
test('native offscreen occlusion neither cancels nor rearms flight while an actual native cancellation still settles it', async () => {
  const fixture = rendererFixture()
  fixture.resolvePreferences({
    companionCharacter: 'chibi',
    companionEnabled: true,
  })
  await Promise.resolve()
  await Promise.resolve()
  const falling = fixture.entrances.at(-1)
  await falling.options.beforeFlight()
  fixture.document.visibilityState = 'hidden'
  fixture.documentEvents.get('visibilitychange')()
  assert.equal(falling.updates.at(-1).visible, true)
  assert.equal(fixture.entrances.length, 2)
  assert.equal(fixture.cancelCalls(), 0)
  fixture.document.visibilityState = 'visible'
  fixture.documentEvents.get('visibilitychange')()
  assert.equal(fixture.entrances.length, 2)
  fixture.document.visibilityState = 'hidden'
  fixture.documentEvents.get('visibilitychange')()
  fixture.subscriptions.dropEnded({ reason: 'cancelled' })
  assert.equal(falling.updates.at(-1).visible, false)
  fixture.document.visibilityState = 'visible'
  fixture.documentEvents.get('visibilitychange')()
  assert.equal(falling.disposed, true)
  assert.equal(fixture.entrances.length, 3)
})

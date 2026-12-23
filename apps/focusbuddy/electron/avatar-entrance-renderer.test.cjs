const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')

const source = readFileSync(path.join(__dirname, 'desktop.js'), 'utf8')
// Extraemos la función del renderer real para comprobarla con dependencias controladas.
function rendererFunction(name) {
  const match = source.match(
    new RegExp(`function ${name}\\([^]*?(?=\\n(?:async )?function \\w)`),
  )
  assert.ok(match, `Missing renderer function ${name}`)
  return match[0]
}

// Preparamos los dobles de prueba y su estado inicial para observar cada cambio de forma aislada.
function fixture() {
  const entrances = []
  const animations = []
  // Los elementos simulados guardan los atributos y cambios que realiza el renderer.
  const element = () => ({ dataset: {}, setAttribute() {} })
  const elements = {
    startupOverlay: { hidden: false },
    buddyImage: element(),
    buddyChibi: element(),
    accountCharacter: element(),
    accountChibi: element(),
    avatarPreview: element(),
    avatarPreviewImage: element(),
    avatarPreviewScene: { value: 'idle' },
    buddyCard: element(),
  }
  const state = {
    currentTab: 'study',
    preferences: { companionCharacter: 'chibi', reducedMotion: false },
  }
  const document = { visibilityState: 'visible' }
  const context = vm.createContext({
    avatarAnimations: null,
    avatarEntrances: null,
    avatarLibrary: { entranceFrames: ['moving-1.png', 'moving-6.png'] },
    avatarMotionQuery: { matches: false },
    state,
    elements,
    document,
    byId: element,
    drawAnimatedAvatar() {},
    preloadDesktopScene() {},
    avatarMood: () => 'idle',
    currentAvatarScene: () => 'idle',
    selectedCharacter: () => state.preferences.companionCharacter,
    text() {},
    window: {
      FocusBuddyMotion: {
        resolveMotionPolicy: (preferences) => preferences.reducedMotion,
      },
      FocusBuddyAnimation: {
        createAnimator() {
          const instance = {
            updates: [],
            disposed: false,
            update(value) {
              this.updates.push(value)
            },
            dispose() {
              this.disposed = true
            },
          }
          animations.push(instance)
          return instance
        },
      },
      FocusBuddyEntrance: {
        createEntrance(options) {
          const instance = {
            options,
            updates: [],
            disposed: false,
            update(value) {
              this.updates.push(value)
            },
            dispose() {
              this.disposed = true
            },
          }
          entrances.push(instance)
          return instance
        },
      },
    },
  })
  vm.runInContext(
    ['ensureAvatarAnimations', 'renderAvatar', 'disposeAvatarAnimations']
      .map(rendererFunction)
      .join('\n'),
    context,
  )
  return { context, elements, state, entrances, animations, document }
}

// La carga inicial no debe consumir la entrada ni crear controladores nuevos en cada actualización.
test('desktop entrance waits until startup ends and reuses controllers across session snapshots', () => {
  const { context, elements, state, entrances, document } = fixture()
  context.renderAvatar()
  assert.equal(entrances.length, 3)
  assert.equal(entrances[0].updates.at(-1).visible, false)
  elements.startupOverlay.hidden = true
  for (let index = 0; index < 10; index += 1) context.renderAvatar()
  assert.equal(entrances.length, 3)
  assert.equal(entrances[0].updates.at(-1).visible, true)
  assert.equal(entrances[1].updates.at(-1).visible, false)
  state.currentTab = 'account'
  context.renderAvatar()
  assert.equal(entrances[0].updates.at(-1).visible, false)
  assert.equal(entrances[1].updates.at(-1).visible, true)
  document.visibilityState = 'hidden'
  context.renderAvatar()
  assert.ok(entrances.every((entry) => !entry.updates.at(-1).visible))
})

// Cambiar de personaje o reducir movimiento debe recuperar el animador normal al terminar la entrada.
test('desktop entrance propagates character and motion policy and restores ordinary animation', () => {
  const { context, state, elements, entrances, animations } = fixture()
  context.renderAvatar()
  state.preferences.companionCharacter = 'kuco'
  state.preferences.reducedMotion = true
  context.renderAvatar()
  assert.equal(entrances[0].updates.at(-1).enabled, false)
  assert.equal(entrances[1].updates.at(-1).enabled, false)
  assert.ok(entrances.every((entry) => entry.updates.at(-1).reducedMotion))
  entrances[0].options.onPhaseChange({ phase: 'playing', playing: true })
  assert.equal(elements.buddyImage.dataset.entrance, 'playing')
  assert.equal(animations[0].updates.at(-1).enabled, false)
  entrances[0].options.onPhaseChange({ phase: 'done', playing: false })
  assert.equal(elements.buddyImage.dataset.entrance, 'done')
  assert.equal(animations[0].updates.at(-1).enabled, true)
  context.disposeAvatarAnimations()
  assert.ok(entrances.every((entry) => entry.disposed))
  assert.ok(animations.every((entry) => entry.disposed))
})

// Web y escritorio comparten el catálogo y los controladores de animación del personaje.

import '../../../focusbuddy/electron/avatar-animation.js'
import '../../../focusbuddy/electron/avatar-entrance.js'
import '../../../focusbuddy/electron/avatar-library.js'

type AnimationFrame = { frame: string | number; durationMs: number }
type Animation = {
  frames: AnimationFrame[]
  blink?: { frames: AnimationFrame[] }
}
type Animator = {
  update: (options: {
    state?: string
    visible?: boolean
    reducedMotion?: boolean
  }) => void
  dispose: () => void
}
type EntranceSnapshot = {
  phase: 'waiting' | 'loading' | 'playing' | 'done' | 'disposed'
  playing: boolean
  finished: boolean
}
type Entrance = {
  update: (options: {
    visible: boolean
    reducedMotion: boolean
    enabled?: boolean
  }) => void
  dispose: () => void
}

const runtime = globalThis as typeof globalThis & {
  FocusBuddyAnimation: {
    createAnimator: (options: {
      animations: Record<string, Animation>
      initialState: string
      onFrame: (snapshot: { frame: string | number; blinking: boolean }) => void
    }) => Animator
  }
  FocusBuddyAvatars: {
    chibi: Record<string, Animation>
    entranceFrames: readonly string[]
    sceneForSession: (options: {
      mood: string
      method?: string
      focusedSeconds?: number
    }) => string
    sourcesForScene: (scene: string) => string[]
  }
  FocusBuddyEntrance: {
    createEntrance: (options: {
      element: HTMLElement
      image: HTMLImageElement
      frames: string[]
      onPhaseChange?: (snapshot: EntranceSnapshot) => void
    }) => Entrance
  }
}

// Reutilizamos los dibujos originales del escritorio. Vite prepara sus URLs
// para producción y los bytes se cargan cuando una escena los necesita.
const imports = import.meta.glob<string>(
  '../../../focusbuddy/electron/assets/avatar-hq/*.png',
  { eager: true, import: 'default', query: '?url' },
)
const sources = new Map(
  Object.entries(imports).map(([file, url]) => [file.split('/').pop(), url]),
)

export const avatarLibrary = runtime.FocusBuddyAvatars
export const createAvatarAnimator = runtime.FocusBuddyAnimation.createAnimator
export const createAvatarEntrance = runtime.FocusBuddyEntrance.createEntrance

// Buscamos el PNG incluido por Vite y usamos la pose en reposo si falta la referencia.
export function chibiImageUrl(frame: string | number) {
  const name = typeof frame === 'string' ? frame.split('/').pop() : undefined
  return sources.get(name) ?? sources.get('idle-1.png')!
}

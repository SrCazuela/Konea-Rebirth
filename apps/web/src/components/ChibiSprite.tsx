// La llegada y el parpadeo usan controladores distintos para conservar sus ciclos de vida.

import { useEffect, useRef } from 'react'
import {
  avatarLibrary,
  chibiImageUrl,
  createAvatarAnimator,
  createAvatarEntrance,
} from './focus-avatar-runtime'
import './ChibiSprite.css'

// El personaje comparte dibujos con escritorio y separa su llegada del parpadeo habitual.
export function ChibiSprite({
  scene = 'idle',
  className = '',
  label = 'Tu compañero de concentración',
  animated = true,
}: {
  scene?: string
  className?: string
  label?: string
  animated?: boolean
}) {
  const containerRef = useRef<HTMLSpanElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const entranceLayerRef = useRef<HTMLSpanElement>(null)
  const entranceImageRef = useRef<HTMLImageElement>(null)
  const safeScene = Object.hasOwn(avatarLibrary.chibi, scene) ? scene : 'idle'
  const initialFrame = avatarLibrary.chibi[safeScene]!.frames[0]!.frame
  const sceneRef = useRef(safeScene)
  const animatedRef = useRef(animated)
  const syncRef = useRef<(() => void) | null>(null)

  // Los observadores y la entrada pertenecen al personaje que está montado.
  // Cambiar su pose o refrescar la sesión no debe repetir ni cortar la llegada.
  useEffect(() => {
    const container = containerRef.current
    const normalImage = imageRef.current
    const element = entranceLayerRef.current
    const image = entranceImageRef.current
    if (!container || !normalImage || !element || !image) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let inViewport = false
    let preloaded: HTMLImageElement[] = []
    let preloadedScene = ''
    const entrance = createAvatarEntrance({
      element,
      image,
      frames: avatarLibrary.entranceFrames.map(chibiImageUrl),
      // La fase se refleja en el contenedor para alternar la entrada y la imagen normal desde CSS.
      onPhaseChange(snapshot) {
        container.dataset.entrance = snapshot.phase
      },
    })
    const animator = createAvatarAnimator({
      animations: avatarLibrary.chibi,
      initialState: sceneRef.current,
      // Sólo cambiamos el PNG cuando varía el fotograma; el estado del parpadeo queda disponible para la vista.
      onFrame(snapshot) {
        const source = chibiImageUrl(snapshot.frame)
        if (normalImage.getAttribute('src') !== source)
          normalImage.setAttribute('src', source)
        container.dataset.blinking = String(snapshot.blinking)
      },
    })
    // La visibilidad y las preferencias de movimiento se aplican a los dos animadores del personaje.
    const sync = () => {
      const visible = inViewport && document.visibilityState !== 'hidden'
      const reducedMotion =
        !animatedRef.current ||
        motion.matches ||
        Boolean(container.closest('[data-motion="off"]'))
      container.dataset.reducedMotion = String(reducedMotion)
      if (
        visible &&
        (preloadedScene !== sceneRef.current || preloaded.length === 0)
      ) {
        preloadedScene = sceneRef.current
        preloaded = avatarLibrary
          .sourcesForScene(preloadedScene)
          .map((frame) => {
            const picture = new Image()
            picture.decoding = 'async'
            picture.src = chibiImageUrl(frame)
            return picture
          })
      } else if (!visible) {
        preloaded = []
        preloadedScene = ''
      }
      animator.update({
        state: sceneRef.current,
        visible,
        reducedMotion,
      })
      entrance.update({ visible, reducedMotion })
    }
    syncRef.current = sync
    const observer = new IntersectionObserver(([entry]) => {
      inViewport = entry?.isIntersecting ?? false
      sync()
    })
    observer.observe(container)
    const motionContainer = container.closest('[data-motion]')
    const preferenceObserver = new MutationObserver(sync)
    if (motionContainer)
      preferenceObserver.observe(motionContainer, {
        attributes: true,
        attributeFilter: ['data-motion'],
      })
    motion.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    sync()
    return () => {
      observer.disconnect()
      preferenceObserver.disconnect()
      motion.removeEventListener('change', sync)
      document.removeEventListener('visibilitychange', sync)
      syncRef.current = null
      entrance.dispose()
      animator.dispose()
      preloaded = []
    }
  }, [])

  // Los cambios de escena o movimiento llegan al controlador sin reinstalar sus observadores.
  useEffect(() => {
    sceneRef.current = safeScene
    animatedRef.current = animated
    syncRef.current?.()
  }, [safeScene, animated])

  return (
    <span
      ref={containerRef}
      className={`chibi-sprite ${className}`}
      role="img"
      aria-label={label}
      data-scene={safeScene}
      data-animated={animated}
      data-entrance="waiting"
    >
      <span className="chibi-sprite__viewport">
        <img
          ref={imageRef}
          className="chibi-sprite__image"
          src={chibiImageUrl(initialFrame)}
          alt=""
          decoding="async"
          draggable={false}
        />
        <span
          ref={entranceLayerRef}
          className="chibi-sprite__entrance"
          aria-hidden="true"
          hidden
        >
          <img
            ref={entranceImageRef}
            className="chibi-sprite__entrance-image"
            alt=""
            decoding="async"
            draggable={false}
          />
        </span>
      </span>
    </span>
  )
}

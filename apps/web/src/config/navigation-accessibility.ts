/** El desplazamiento respeta las preferencias de la app y del sistema operativo. */
export function navigationScrollBehavior(
  enabled: boolean,
  systemReduced: boolean,
  smoothRequested = true,
): ScrollBehavior {
  return enabled && !systemReduced && smoothRequested ? 'smooth' : 'instant'
}

/** La preferencia se lee al desplazar, aunque la acción haya quedado pendiente. */
export function portalScrollBehavior(): ScrollBehavior {
  return navigationScrollBehavior(
    document.querySelector('.portal-shell')?.getAttribute('data-motion') !==
      'off',
    window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
}

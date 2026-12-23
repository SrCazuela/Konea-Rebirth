// Las pruebas de navigation-accessibility comprueban el contrato del cliente sin necesitar cuentas ni servicios reales.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  navigationScrollBehavior,
  portalScrollBehavior,
} from './navigation-accessibility'

// Restauramos los cambios de prueba para que no afecten al caso siguiente.
afterEach(() => vi.unstubAllGlobals())

// Las preferencias de desplazamiento deben respetarse en toda la navegación.
describe('accessible section navigation', () => {
  // La preferencia del sistema impide animar un desplazamiento explícito.
  it('never animates explicit scrolling when Windows requests reduced motion', () => {
    expect(navigationScrollBehavior(true, true)).toBe('instant')
    expect(navigationScrollBehavior(false, true)).toBe('instant')
  })

  // La pausa de la app funciona aunque el sistema permita animaciones.
  it('honors the app pause independently of the Windows preference', () => {
    expect(navigationScrollBehavior(false, false)).toBe('instant')
    expect(navigationScrollBehavior(true, false)).toBe('smooth')
  })

  // Volver por el historial conserva una restauración inmediata de la posición.
  it('keeps history restoration immediate even when animation is enabled', () => {
    expect(navigationScrollBehavior(true, false, false)).toBe('instant')
  })

  // Un desplazamiento pendiente debe leer otra vez la preferencia al ejecutarse.
  it('reads settings again when a queued scroll runs after the app is paused', () => {
    let motion = 'on'
    vi.stubGlobal('document', {
      querySelector: () => ({ getAttribute: () => motion }),
    })
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
    expect(portalScrollBehavior()).toBe('smooth')
    motion = 'off'
    expect(portalScrollBehavior()).toBe('instant')
  })

  // Los cambios del sistema se aplican también al autodesplazamiento de chats posteriores.
  it('respects changes in the system preference for later chat autoscrolls', () => {
    let reduced = false
    vi.stubGlobal('document', {
      querySelector: () => ({ getAttribute: () => 'on' }),
    })
    vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) })
    expect(portalScrollBehavior()).toBe('smooth')
    reduced = true
    expect(portalScrollBehavior()).toBe('instant')
  })

  // La preferencia del sistema sigue siendo válida fuera de la estructura del portal.
  it('still honors reduced motion when used without a portal shell', () => {
    vi.stubGlobal('document', { querySelector: () => null })
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
    expect(portalScrollBehavior()).toBe('instant')
  })
})

// Las pruebas de assistant-navigation comprueban el contrato del cliente sin necesitar cuentas ni servicios reales.

import { describe, expect, it } from 'vitest'
import { canonicalizeAssistantHash } from './assistant-navigation'

// Los enlaces antiguos siguen funcionando después del cambio de nombre del asistente.
describe('KUCO saved links', () => {
  // La migración del enlace conserva si se pidió conversación o solicitudes.
  it('preserves the conversation or requests destination of previous links', () => {
    expect(canonicalizeAssistantHash('#duco')).toBe('#kuco')
    expect(canonicalizeAssistantHash('#duco-requests')).toBe('#kuco-requests')
  })

  // Las rutas actuales y las ajenas al asistente permanecen intactas.
  it('keeps current and unrelated routes unchanged', () => {
    for (const hash of [
      '#kuco',
      '#kuco-requests',
      '#feed',
      '#chat',
      '#profile',
    ]) {
      expect(canonicalizeAssistantHash(hash)).toBe(hash)
    }
  })

  // Una coincidencia parcial no debe convertir otro enlace en una ruta de KUCO.
  it('does not rewrite partial matches or unexpected link formats', () => {
    for (const hash of ['#duco-requests-extra', '#duco/requests', 'duco:123']) {
      expect(canonicalizeAssistantHash(hash)).toBe(hash)
    }
  })
})

// Comprobamos que los hashes sirvan para verificar credenciales sin guardar ni devolver el
// texto original.

import { describe, expect, it } from 'vitest'
import { hashPassword, verifyPassword } from './password.js'

describe('password security', () => {
  // Verificamos la contraseña contra su hash sin conservar el texto original como resultado.
  it('hashes and verifies a password without storing the original value', async () => {
    const password = 'CampusSeguro2026!'
    const encodedHash = await hashPassword(password)

    expect(encodedHash).not.toContain(password)
    await expect(verifyPassword(password, encodedHash)).resolves.toBe(true)
  })

  // Una contraseña distinta y un hash mal formado deben fallar sin producir un acceso válido.
  it('rejects an incorrect password and malformed hashes', async () => {
    const encodedHash = await hashPassword('CorrectPassword2026!')

    await expect(
      verifyPassword('IncorrectPassword', encodedHash),
    ).resolves.toBe(false)
    await expect(verifyPassword('anything', 'invalid-hash')).resolves.toBe(
      false,
    )
  })
})

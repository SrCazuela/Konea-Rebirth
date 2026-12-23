// Estas direcciones y contraseñas son ejemplos de prueba; comprobamos las barreras antes de
// ejecutar un seed.

import { describe, expect, it } from 'vitest'
import {
  assertPublicDemoDatabase,
  assertPublicDemoPasswords,
} from './public-demo-safety.js'

describe('public demo database guard', () => {
  // Admitimos las formas locales de PostgreSQL con el nombre reservado de la demo,
  // incluyendo un sufijo de ejecución y la dirección IPv6 de loopback.
  it.each([
    ['postgres://demo:secret@localhost/konea_public_demo', 'konea_public_demo'],
    [
      'postgresql://demo:secret@127.0.0.1:55435/konea_public_demo_20261021',
      'konea_public_demo_20261021',
    ],
    ['postgres://demo:secret@[::1]/konea_public_demo', 'konea_public_demo'],
  ])('allows the dedicated local database: %s', (url, expected) => {
    expect(assertPublicDemoDatabase(url)).toBe(expected)
  })

  // Rechazamos bases personales, hosts remotos o parecidos a loopback y parámetros
  // que podrían cambiar el destino aunque el nombre contenga la palabra demo.
  it.each([
    'not a URL',
    'postgres://demo:secret@localhost/konea',
    'postgres://demo:secret@localhost/konea_public_demo_personal/other',
    'postgres://demo:secret@remote.example/konea_public_demo',
    'postgres://demo:secret@127.0.0.1.example.com/konea_public_demo',
    'https://localhost/konea_public_demo',
    'postgres://localhost/konea_public_demo?host=remote.example',
    'postgres://localhost/konea_public_demo?database=konea',
    'postgres://localhost/konea_public_demo#personal',
    'postgres://localhost/konea_public_demo_%ZZ',
  ])('refuses personal, remote or ambiguous targets: %s', (url) => {
    expect(() => assertPublicDemoDatabase(url)).toThrow()
  })
})

describe('public demo credentials guard', () => {
  const safe = {
    adminPassword: 'Unique-Admin-Password-2026',
    studentPassword: 'Unique-Student-Password-2026',
  }

  // La validación acepta dos claves adecuadas sin generarlas ni imprimirlas como efecto
  // secundario.
  it('accepts separate long credentials without generating or logging them', () => {
    expect(assertPublicDemoPasswords(safe)).toEqual(safe)
  })

  // Las claves ausentes, cortas o con espacios exteriores deben detener la preparación
  // antes de que se creen las cuentas de presentación.
  it.each([undefined, '', 'admin', '123456789', ' LeadingWhitespace2026'])(
    'refuses missing or weak credentials',
    (adminPassword) => {
      expect(() =>
        assertPublicDemoPasswords({ ...safe, adminPassword }),
      ).toThrow()
    },
  )

  // Las dos cuentas de presentación no deben compartir la misma contraseña.
  it('refuses using the same password for both roles', () => {
    expect(() =>
      assertPublicDemoPasswords({
        ...safe,
        studentPassword: safe.adminPassword,
      }),
    ).toThrow()
  })
})

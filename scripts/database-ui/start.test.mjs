import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { localDatabaseUrl, uiPort, redact, verifyFile } from './start.mjs'

test('el explorador rechaza bases remotas y protocolos ajenos a PostgreSQL', () => {
  for (const url of [
    'https://localhost/konea',
    'postgres://u:p@remote.example/konea',
    'incorrecto',
    'postgres://u:p@localhost/',
  ]) {
    assert.throws(() => localDatabaseUrl({ DATABASE_URL: url }))
  }
  const url = localDatabaseUrl({
    DATABASE_URL: 'postgres://u:p%40ss@localhost:5432/konea',
  })
  assert.equal(url.hostname, 'localhost')
  assert.equal(url.password, 'p%40ss')
  assert.equal(url.searchParams.get('sslmode'), 'disable')
})

test('el puerto es un numero valido y no puede inyectar argumentos', () => {
  assert.equal(uiPort(), 8081)
  assert.equal(uiPort('8082'), 8082)
  for (const value of ['0', '65536', '8081 --bind=0.0.0.0', 'NaN', '-1'])
    assert.throws(() => uiPort(value))
})

test('los mensajes omiten URL y contraseña de PostgreSQL', () => {
  const output = redact(
    'Conexion postgres://u:secret@localhost/konea y secret',
    'secret',
  )
  assert.ok(!output.includes('secret'))
  assert.ok(!output.includes('postgres://'))
})

test('una descarga alterada se rechaza antes de ejecutarse', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'konea-db-ui-test-'))
  t.after(() => {
    assert.equal(path.dirname(folder), path.resolve(os.tmpdir()))
    assert.ok(path.basename(folder).startsWith('konea-db-ui-test-'))
    fs.rmSync(folder, { recursive: true, force: true })
  })
  const file = path.join(folder, 'tool.bin')
  fs.writeFileSync(file, 'original')
  const expected = createHash('sha256').update('original').digest('hex')
  verifyFile(file, expected)
  fs.writeFileSync(file, 'modificado')
  assert.throws(() => verifyFile(file, expected), /SHA256/)
})

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  buildModel,
  editorArguments,
  editorLink,
  resolveReference,
  safeJson,
  searchTopics,
  sourcePath,
} from './navigator.mjs'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konea-defensa-test-'))
  fs.mkdirSync(path.join(root, 'apps/api/src'), { recursive: true })
  t.after(() => {
    // Solo retiramos la carpeta temporal creada por este caso, nunca una ruta recibida.
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('konea-defensa-test-'))
    fs.rmSync(root, { recursive: true, force: true })
  })
  return root
}

function writeSource(root, source) {
  const file = path.join(root, 'apps/api/src/example.ts')
  fs.writeFileSync(file, source)
  return {
    path: 'apps/api/src/example.ts',
    anchor: 'export function example()',
  }
}

test('las líneas se recalculan al añadir comentarios antes de un bloque', (t) => {
  const root = fixture(t)
  const ref = writeSource(
    root,
    '// Inicio\r\nexport function example() {\r\n  return 1\r\n}\r\n',
  )
  assert.equal(resolveReference(root, ref).line, 2)
  writeSource(
    root,
    '// Nuevo comentario\n// Inicio\nexport function example() {\n  return 1\n}\n',
  )
  const result = resolveReference(root, ref)
  assert.equal(result.line, 3)
  assert.equal(result.snippet.find((line) => line.focus).number, 3)
})

test('una referencia ambigua o desaparecida no abre otro bloque', (t) => {
  const root = fixture(t)
  const ref = writeSource(
    root,
    'export function example() {}\nexport function example() {}',
  )
  assert.throws(() => resolveReference(root, ref), /ambigua/)
  assert.throws(
    () => resolveReference(root, { ...ref, anchor: 'ya no existe' }),
    /no se encontró/,
  )
})

test('se rechazan secretos, rutas absolutas y saltos fuera del proyecto', (t) => {
  const root = fixture(t)
  for (const file of [
    '.env',
    'apps/api/.env.local',
    '../secret.ts',
    '/tmp/secret.ts',
    'C:\\secret.ts',
    '.local/report.json',
    'apps/api/Uploads/private.json',
    'apps/api/.LoCaL/report.json',
    'apps/api/.ENV',
    'apps/api/src/../../secret.ts',
  ]) {
    assert.throws(() => sourcePath(root, file))
  }
})

test('una ruta permitida no puede escapar mediante un enlace de directorio', (t) => {
  const root = fixture(t)
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'konea-defensa-test-'))
  t.after(() => {
    assert.equal(path.dirname(outside), path.resolve(os.tmpdir()))
    assert.ok(path.basename(outside).startsWith('konea-defensa-test-'))
    fs.rmSync(outside, { recursive: true, force: true })
  })
  fs.writeFileSync(path.join(outside, 'secret.ts'), 'contenido externo')
  try {
    fs.symlinkSync(
      outside,
      path.join(root, 'apps/api/src/link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  } catch (error) {
    t.skip(`El equipo no permite crear enlaces: ${error.code}`)
    return
  }
  assert.throws(
    () => sourcePath(root, 'apps/api/src/link/secret.ts'),
    /fuera del proyecto/,
  )
})

test('un enlace interno tampoco permite leer carpetas excluidas', (t) => {
  const root = fixture(t)
  const excluded = path.join(root, '.local')
  fs.mkdirSync(excluded)
  fs.writeFileSync(path.join(excluded, 'report.json'), '{"private":true}')
  try {
    fs.symlinkSync(
      excluded,
      path.join(root, 'apps/api/src/link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  } catch (error) {
    t.skip(`El equipo no permite crear enlaces: ${error.code}`)
    return
  }
  assert.throws(
    () => sourcePath(root, 'apps/api/src/link/report.json'),
    /fuera del catálogo/,
  )
})

test('el JSON incrustado no permite cerrar la etiqueta de datos', () => {
  const payload = { code: '</script><script>alert(1)</script>\u2028' }
  const encoded = safeJson(payload)
  assert.ok(!encoded.includes('<'))
  assert.deepEqual(JSON.parse(encoded), payload)
})

test('los fragmentos omiten claves reconocibles y contraseñas de URL', (t) => {
  const root = fixture(t)
  const ref = writeSource(
    root,
    'export function example() {\nconst key = "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789"\nconst url = "postgres://user:secret@localhost/db"\n}',
  )
  const output = resolveReference(root, ref)
    .snippet.map((line) => line.text)
    .join('\n')
  assert.ok(!output.includes('abcdefghijklmnopqrstuvwxyz'))
  assert.ok(!output.includes('user:secret@'))
  assert.ok(output.includes('[CLAVE OMITIDA]'))
})

test('los enlaces y argumentos de editor mantienen la ruta como un solo valor', () => {
  const file =
    process.platform === 'win32'
      ? 'D:\\Mi Proyecto\\archivo #1.ts'
      : '/tmp/Mi Proyecto/archivo #1.ts'
  const uri = editorLink(file, 23)
  assert.ok(uri.startsWith('vscode://file/'))
  assert.ok(uri.includes('%20') && uri.includes('%23'))
  assert.ok(uri.endsWith(':23:1'))
  const args = editorArguments({ ok: true, absolutePath: file, line: 23 })
  assert.equal(args.length, 3)
  assert.equal(args[2], `${file}:23:1`)
  assert.throws(() =>
    editorArguments({ ok: false, absolutePath: file, line: 23 }),
  )
})

test('las referencias rotas quedan marcadas y sin enlace al editor', (t) => {
  const root = fixture(t)
  const ref = writeSource(root, 'export function example() {}')
  const model = buildModel(root, {
    topics: [
      {
        id: 'tema',
        title: 'Prueba',
        refs: [{ ...ref, anchor: 'inexistente' }],
      },
    ],
    questions: [],
  })
  assert.equal(model.meta.referenceErrors.length, 1)
  assert.equal(model.topics[0].refs[0].ok, false)
  assert.equal(model.topics[0].refs[0].editorUrl, undefined)
})

test('el buscador ignora acentos y combina palabras del tema', () => {
  const model = {
    topics: [
      {
        id: 'clave',
        title: 'Contraseñas y validación',
        category: 'Seguridad',
        keywords: ['scrypt'],
      },
    ],
  }
  assert.equal(searchTopics(model, 'contrasenas validacion').length, 1)
  assert.equal(searchTopics(model, 'scrypt').length, 1)
  assert.equal(searchTopics(model, 'inexistente').length, 0)
})

test('no se aceptan identificadores repetidos que mezclarían explicaciones', (t) => {
  const root = fixture(t)
  assert.throws(
    () =>
      buildModel(root, {
        topics: [
          { id: 'igual', refs: [] },
          { id: 'igual', refs: [] },
        ],
      }),
    /repetido/,
  )
})

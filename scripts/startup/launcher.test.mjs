import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

const root = fileURLToPath(new URL('../../', import.meta.url))

test('los lanzadores de Windows mantienen CRLF y no incluyen BOM', () => {
  const launchers = fs
    .readdirSync(root)
    .filter((file) => /\.(bat|cmd)$/i.test(file))
  assert.ok(launchers.includes('iniciar.bat'))
  for (const file of launchers) {
    const bytes = fs.readFileSync(path.join(root, file))
    const text = bytes.toString('utf8')
    assert.ok(!text.startsWith('\uFEFF'), `${file}: CMD no espera un BOM`)
    assert.ok(text.includes('\r\n'), `${file}: faltan finales CRLF`)
    assert.ok(!/(?<!\r)\n/.test(text), `${file}: contiene finales LF sueltos`)
    assert.ok(!/\r(?!\n)/.test(text), `${file}: contiene retornos sueltos`)
  }
})

function runLauncher(t, script, args = []) {
  const fixtureRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'konea-launcher-test-'),
  )
  // Una ruta con espacios reproduce la forma habitual de instalar el proyecto.
  const fixtureProject = path.join(fixtureRoot, 'Proyecto Konea')
  fs.mkdirSync(path.join(fixtureProject, 'scripts'), { recursive: true })
  t.after(() => {
    assert.equal(path.dirname(fixtureRoot), path.resolve(os.tmpdir()))
    assert.ok(path.basename(fixtureRoot).startsWith('konea-launcher-test-'))
    fs.rmSync(fixtureRoot, { recursive: true, force: true })
  })
  fs.copyFileSync(
    path.join(root, 'iniciar.bat'),
    path.join(fixtureProject, 'iniciar.bat'),
  )
  // El BAT es real; solo sustituimos la preparación para no arrancar servicios ni leer credenciales.
  fs.writeFileSync(path.join(fixtureProject, 'scripts/start-dev.ps1'), script)
  const result = spawnSync(
    process.env.ComSpec || 'cmd.exe',
    ['/d', '/c', 'iniciar.bat', ...args],
    {
      cwd: fixtureProject,
      encoding: 'utf8',
      input: '\r\n',
      windowsHide: true,
      timeout: 15000,
    },
  )
  assert.ifError(result.error)
  return result
}

test(
  'el BAT abre PowerShell, conserva argumentos y admite rutas con espacios',
  {
    skip: process.platform !== 'win32' && 'Requiere el CMD real de Windows',
  },
  (t) => {
    const result = runLauncher(
      t,
      `param([switch]$PrepareOnly)
if (-not $PrepareOnly) { exit 21 }
if ((Get-Location).Path -ne (Split-Path -Parent $PSScriptRoot)) { exit 22 }
Write-Output 'KONEA_LAUNCHER_OK'
exit 0
`,
      ['-PrepareOnly'],
    )
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.ok(result.stdout.includes('KONEA_LAUNCHER_OK'))
    assert.ok(!result.stdout.includes('No se encontro Windows PowerShell'))
  },
)

test(
  'el BAT devuelve el error real del preparador',
  {
    skip: process.platform !== 'win32' && 'Requiere el CMD real de Windows',
  },
  (t) => {
    const result = runLauncher(t, "Write-Output 'KONEA_TEST_ERROR'\nexit 37\n")
    assert.equal(result.status, 37, result.stdout + result.stderr)
    assert.ok(result.stdout.includes('KONEA_TEST_ERROR'))
    assert.ok(result.stdout.includes('Konea no pudo iniciarse'))
  },
)

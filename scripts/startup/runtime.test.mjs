import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = fileURLToPath(new URL('../../', import.meta.url))
const apiDirectory = path.join(root, 'apps/api')
const apiPackage = JSON.parse(
  fs.readFileSync(path.join(apiDirectory, 'package.json'), 'utf8'),
)

function temporaryFolder(t) {
  const folder = fs.mkdtempSync(
    path.join(os.tmpdir(), 'konea-startup-runtime-'),
  )
  t.after(() => {
    assert.equal(path.dirname(folder), path.resolve(os.tmpdir()))
    assert.ok(path.basename(folder).startsWith('konea-startup-runtime-'))
    fs.rmSync(folder, { recursive: true, force: true })
  })
  return folder
}

test('los seeds ejecutan TypeScript en un proceso que conserva --no-maglev', (t) => {
  const folder = temporaryFolder(t)
  const probe = path.join(folder, 'probe.ts')
  fs.writeFileSync(
    probe,
    'const flags: string[] = process.execArgv; console.log(JSON.stringify(flags))\n',
  )
  const commands = Object.entries(apiPackage.scripts).filter(
    ([name]) => name.startsWith('db:seed:') && name !== 'db:seed:demo',
  )
  assert.equal(commands.length, 5)
  for (const [name, command] of commands) {
    const [binary, ...args] = command.split(/\s+/)
    assert.equal(binary, 'node')
    args[args.length - 1] = probe
    // Solo se ejecuta el probe; ningún seed, conexión ni dato de usuario entra en esta prueba.
    const result = spawnSync(process.execPath, args, {
      cwd: apiDirectory,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, `${name}: ${result.stderr}`)
    const flags = JSON.parse(result.stdout.trim())
    assert.ok(
      flags.includes('--no-maglev'),
      `${name}: falta el flag en el proceso real`,
    )
  }
})

test(
  'un seed opcional fallido avisa y permite continuar; los pasos obligatorios siguen fallando',
  {
    skip: process.platform !== 'win32' && 'Requiere Windows PowerShell y CMD',
  },
  (t) => {
    const folder = temporaryFolder(t)
    const failedNpm = path.join(folder, 'npm-failed.cmd')
    const successfulNpm = path.join(folder, 'npm-ok.cmd')
    fs.writeFileSync(
      failedNpm,
      '@echo off\r\necho SEED_FAILED_TEST\r\nexit /b 37\r\n',
    )
    fs.writeFileSync(
      successfulNpm,
      '@echo off\r\necho SEED_OK_TEST %*\r\nexit /b 0\r\n',
    )
    const harness = path.join(folder, 'verify.ps1')
    fs.writeFileSync(
      harness,
      `param($Source, $FailedNpm, $SuccessfulNpm)
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($Source, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'El iniciador no compila en PowerShell' }
foreach ($name in @('Invoke-OptionalDemoSeed', 'Invoke-NativeCommand')) {
  $definition = $ast.Find({ param($item) $item -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -eq $name }, $true)
  if ($null -eq $definition) { throw 'Falta una funcion del iniciador' }
  . ([ScriptBlock]::Create($definition.Extent.Text))
}
if ((Invoke-OptionalDemoSeed -NpmPath $FailedNpm -ScriptName 'db:seed:demo:requests') -ne $false) { exit 11 }
if ($ErrorActionPreference -ne 'Stop') { exit 12 }
if ((Invoke-OptionalDemoSeed -NpmPath $SuccessfulNpm -ScriptName 'db:seed:demo:academic') -ne $true) { exit 13 }
$requiredFailed = $false
try { Invoke-NativeCommand -FilePath $FailedNpm -Arguments @('run', 'db:migrate') -FailureMessage 'Required step' }
catch { $requiredFailed = $_.Exception.Message -match '37' }
if (-not $requiredFailed) { exit 14 }
Write-Output 'OPTIONAL_CONTINUED_REQUIRED_REJECTED'
exit 0
`,
    )
    const powershell = path.join(
      process.env.SystemRoot,
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    )
    const result = spawnSync(
      powershell,
      [
        '-NoProfile',
        '-File',
        harness,
        path.join(root, 'scripts/start-dev.ps1'),
        failedNpm,
        successfulNpm,
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
      },
    )
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.ok(result.stdout.includes('Contenido demo incompleto'))
    assert.ok(
      result.stdout.includes(
        'SEED_OK_TEST run db:seed:demo:academic --workspace @konea/api',
      ),
    )
    assert.ok(result.stdout.includes('37'))
    assert.ok(result.stdout.includes('OPTIONAL_CONTINUED_REQUIRED_REJECTED'))
  },
)

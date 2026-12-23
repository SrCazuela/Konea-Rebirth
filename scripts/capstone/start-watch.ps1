# Abre el vigilante de Capstone en segundo plano después de consultar su estado actual.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Preparamos un argumento que conserve la ruta completa aunque contenga espacios o comillas.
function ConvertTo-WindowsArgument {
  param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Value)

  # Start-Process une los argumentos en Windows. Citamos cada ruta respetando
  # las barras invertidas que puedan aparecer antes de las comillas.
  $escaped = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
  $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
  return '"' + $escaped + '"'
}

# Las rutas se calculan desde el script para que el acceso directo funcione desde cualquier carpeta.
$repoRoot = [IO.Path]::GetFullPath((Join-Path -Path $PSScriptRoot -ChildPath '..\..'))
$syncScript = Join-Path -Path $repoRoot -ChildPath 'scripts\capstone\sync.mjs'
$stateDirectory = Join-Path -Path $repoRoot -ChildPath '.local\capstone-sync'
$configFile = Join-Path -Path $stateDirectory -ChildPath 'config.json'

if (-not (Test-Path -LiteralPath $syncScript -PathType Leaf)) {
  throw "No se encontro el sincronizador: $syncScript"
}
if (-not (Test-Path -LiteralPath $configFile -PathType Leaf)) {
  throw 'Configura primero .local\capstone-sync\config.json antes de iniciar la sincronizacion.'
}

$nodeCommand = Get-Command -Name 'node.exe' -CommandType Application -ErrorAction Stop | Select-Object -First 1
$nodeExecutable = [IO.Path]::GetFullPath($nodeCommand.Path)

# La consola Node valida al vigilante y sus PID antiguos. Este helper consulta
# ese estado antes de abrir logs y no detiene procesos por su número de PID.
Push-Location -LiteralPath $repoRoot
try {
  $statusLines = @(& $nodeExecutable $syncScript --status --json)
  if ($LASTEXITCODE -ne 0) {
    throw "No se pudo consultar el estado del sincronizador (codigo $LASTEXITCODE)."
  }
}
finally {
  Pop-Location
}
$status = ($statusLines -join [Environment]::NewLine) | ConvertFrom-Json
if (-not $status.configured) {
  throw 'El sincronizador no tiene una configuracion valida.'
}
# Una vigilancia que ya responde se reutiliza, sin abrir otra ni truncar sus logs.
if ($status.watching) {
  Write-Output "La sincronizacion ya esta activa (PID $($status.pid))."
  return
}

# Cada salida del proceso tiene un archivo local; el arranque no necesita una ventana visible.
$standardOutput = Join-Path -Path $stateDirectory -ChildPath 'watch.log'
$standardError = Join-Path -Path $stateDirectory -ChildPath 'watch.error.log'
$watchArguments = @((ConvertTo-WindowsArgument -Value $syncScript), '--watch')
$process = Start-Process -FilePath $nodeExecutable `
  -ArgumentList $watchArguments `
  -WorkingDirectory $repoRoot `
  -WindowStyle Hidden `
  -RedirectStandardOutput $standardOutput `
  -RedirectStandardError $standardError `
  -PassThru

Write-Output "Sincronizador iniciado en segundo plano (PID $($process.Id))."
Write-Output "Registro: $standardOutput"

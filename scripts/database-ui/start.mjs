// Este cliente abre la base existente. No aplica migraciones ni vuelve a cargar datos demo.
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { createHash } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { parse } from 'dotenv'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../../', import.meta.url))
const version = '0.17.0'
const archiveHash =
  '7471bb79175549622f90877f5aec69c20ec014b3d4b3df288c1121f8775728bc'
const binaryHash =
  '1073b3aee81f3cd07921a63072049040e3013aa0b8106bc6a42332f2fef24c40'
const toolDirectory = path.join(root, '.local/database-ui', `pgweb-${version}`)
const binary = path.join(toolDirectory, 'pgweb.exe')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function localDatabaseUrl(configuration) {
  let url
  try {
    url = new URL(configuration.DATABASE_URL)
  } catch {
    throw new Error('Falta una DATABASE_URL valida en el .env del proyecto.')
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase())
  ) {
    throw new Error(
      'Este explorador solo abre PostgreSQL local. Revisa DATABASE_URL.',
    )
  }
  if (!url.pathname || url.pathname === '/')
    throw new Error('Falta el nombre de la base local.')
  url.searchParams.set('sslmode', 'disable')
  return url
}

export function uiPort(value = '8081') {
  if (!/^\d+$/.test(String(value)))
    throw new Error('El puerto de la interfaz no es valido.')
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Usa un puerto entre 1024 y 65535.')
  return port
}

export function redact(text, secret = '') {
  let output = String(text).replace(
    /postgres(?:ql)?:\/\/[^\s"']+/gi,
    '[conexion PostgreSQL omitida]',
  )
  if (secret) output = output.split(secret).join('[clave omitida]')
  return output
}

export function verifyFile(file, expectedHash) {
  const actual = createHash('sha256')
    .update(fs.readFileSync(file))
    .digest('hex')
  if (actual !== expectedHash)
    throw new Error(
      'El archivo de pgweb no coincide con el SHA256 publicado. No se ejecutara.',
    )
}

function findDocker() {
  const candidates = [
    ...String(process.env.PATH || '')
      .split(path.delimiter)
      .map((directory) =>
        path.join(directory.replace(/^"|"$/g, ''), 'docker.exe'),
      ),
    path.join(
      process.env.LOCALAPPDATA || '',
      'Programs/DockerDesktop/resources/bin/docker.exe',
    ),
    path.join(
      process.env.ProgramFiles || 'C:/Program Files',
      'Docker/Docker/resources/bin/docker.exe',
    ),
  ]
  const docker = candidates.find((file) => fs.existsSync(file))
  if (!docker)
    throw new Error(
      'No se encontro Docker Desktop. Instala o abre Docker Desktop.',
    )
  return docker
}

async function ensureDatabase() {
  const docker = findDocker()
  const ready = async () => {
    try {
      await exec(docker, ['info', '--format', '{{.ServerVersion}}'], {
        windowsHide: true,
        timeout: 5000,
      })
      return true
    } catch {
      return false
    }
  }
  if (!(await ready())) {
    const desktop = [
      path.join(
        process.env.LOCALAPPDATA || '',
        'Programs/DockerDesktop/Docker Desktop.exe',
      ),
      path.join(
        process.env.ProgramFiles || 'C:/Program Files',
        'Docker/Docker/Docker Desktop.exe',
      ),
    ].find((file) => fs.existsSync(file))
    if (!desktop)
      throw new Error('Abre Docker Desktop y vuelve a ejecutar este BAT.')
    console.log('Iniciando Docker Desktop...')
    const desktopProcess = spawn(desktop, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    desktopProcess.on('error', () => {})
    desktopProcess.unref()
    const deadline = Date.now() + 120000
    while (!(await ready())) {
      if (Date.now() > deadline)
        throw new Error('Docker Desktop no quedo listo en 120 segundos.')
      await sleep(2000)
    }
  }
  console.log('Comprobando PostgreSQL del proyecto...')
  try {
    await exec(
      docker,
      ['compose', 'up', '-d', '--wait', '--wait-timeout', '120', 'postgres'],
      {
        cwd: root,
        timeout: 150000,
        windowsHide: true,
      },
    )
  } catch {
    throw new Error(
      'PostgreSQL no pudo iniciarse. Revisa Docker Desktop o ejecuta npm run db:up.',
    )
  }
}

async function ensureBinary() {
  if (fs.existsSync(binary)) {
    verifyFile(binary, binaryHash)
    return
  }
  fs.mkdirSync(toolDirectory, { recursive: true })
  const archive = path.join(toolDirectory, 'pgweb_windows_amd64.zip')
  if (!fs.existsSync(archive)) {
    console.log(
      `Descargando pgweb ${version} desde su publicacion oficial (solo la primera vez)...`,
    )
    const response = await fetch(
      `https://github.com/sosedoff/pgweb/releases/download/v${version}/pgweb_windows_amd64.zip`,
      { signal: AbortSignal.timeout(90000) },
    )
    if (!response.ok)
      throw new Error(`No se pudo descargar pgweb (HTTP ${response.status}).`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(bytes).digest('hex') !== archiveHash)
      throw new Error('La descarga no coincide con el SHA256 publicado.')
    fs.writeFileSync(archive, bytes)
  }
  verifyFile(archive, archiveHash)
  const powershell = path.join(
    process.env.SystemRoot,
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  )
  await exec(
    powershell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(root, 'scripts/database-ui/extract.ps1'),
      '-Archive',
      archive,
      '-Destination',
      toolDirectory,
    ],
    { windowsHide: true, timeout: 30000 },
  )
  const extracted = path.join(toolDirectory, 'pgweb_windows_amd64')
  verifyFile(extracted, binaryHash)
  fs.copyFileSync(extracted, binary)
}

function portIsFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

function openBrowser(url) {
  const opener = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  opener.on('error', () =>
    console.log(`Abre esta direccion en el navegador: ${url}`),
  )
  opener.unref()
}

async function isExpectedDatabase(url, database) {
  try {
    const response = await fetch(
      `${url}/api/query?${new URLSearchParams({ query: 'SELECT current_database() AS database' })}`,
      { signal: AbortSignal.timeout(2000) },
    )
    if (!response.ok) return false
    const result = await response.json()
    return (
      Array.isArray(result.columns) &&
      result.columns[0] === 'database' &&
      result.rows?.[0]?.[0] === database
    )
  } catch {
    return false
  }
}

export async function main(args = process.argv.slice(2)) {
  if (process.platform !== 'win32')
    throw new Error('Este iniciador portable esta preparado para Windows.')
  const portArgument = args.find((arg) => arg.startsWith('--port='))
  const port = uiPort(portArgument?.split('=')[1])
  const url = `http://127.0.0.1:${port}`
  const configuration = {
    ...parse(fs.readFileSync(path.join(root, '.env'))),
    ...process.env,
  }
  const connection = localDatabaseUrl(configuration)
  const database = decodeURIComponent(connection.pathname.slice(1))
  const password = decodeURIComponent(connection.password)
  const stateFile = path.join(toolDirectory, 'running.json')
  console.log('\nKonea - Explorador de PostgreSQL\n')
  if (!(await portIsFree(port))) {
    let state
    try {
      state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    } catch {}
    if (
      state?.port === port &&
      state?.connectionHash ===
        createHash('sha256').update(connection.href).digest('hex') &&
      (await isExpectedDatabase(url, database))
    ) {
      console.log(`El explorador ya esta abierto: ${url}`)
      if (!args.includes('--no-open')) openBrowser(url)
      return
    }
    throw new Error(
      `El puerto ${port} esta ocupado. Cierra el otro programa o usa iniciar-base-datos.bat --port=8082.`,
    )
  }
  await ensureDatabase()
  await ensureBinary()
  const childEnvironment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('PGWEB_')),
  )
  childEnvironment.PGWEB_DATABASE_URL = connection.href
  const child = spawn(
    binary,
    [
      '--bind=127.0.0.1',
      `--listen=${port}`,
      '--skip-open',
      '--lock-session',
      '--no-ssh',
      '--query-timeout=30',
    ],
    {
      cwd: root,
      env: childEnvironment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let closed = false
  let exitCode
  let spawnError
  const completion = new Promise((resolve) => {
    child.once('error', (error) => {
      spawnError = error
      closed = true
      resolve()
    })
    child.once('exit', (code) => {
      exitCode = code
      closed = true
      resolve()
    })
  })
  child.stdout.on('data', (chunk) =>
    process.stdout.write(redact(chunk, password)),
  )
  child.stderr.on('data', (chunk) =>
    process.stderr.write(redact(chunk, password)),
  )
  let stopping = false
  const stop = () => {
    stopping = true
    if (!closed) child.kill()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  process.once('SIGHUP', stop)
  try {
    const deadline = Date.now() + 30000
    while (!(await isExpectedDatabase(url, database))) {
      if (closed)
        throw new Error(
          `pgweb no pudo conectarse a PostgreSQL (codigo ${exitCode ?? spawnError?.code ?? 'desconocido'}).`,
        )
      if (Date.now() > deadline)
        throw new Error(
          'El explorador no confirmo la conexion a la base local en 30 segundos.',
        )
      await sleep(300)
    }
    fs.writeFileSync(
      stateFile,
      JSON.stringify({
        port,
        pid: child.pid,
        connectionHash: createHash('sha256')
          .update(connection.href)
          .digest('hex'),
      }),
    )
    console.log(`\nBase conectada: ${database}\nInterfaz: ${url}\n`)
    console.log('Tablas a la izquierda; editor Query para escribir SQL.')
    console.log('Ejemplos: scripts/database-ui/consultas-demo.sql')
    console.log(
      'Manten esta ventana abierta. Ctrl+C cierra solo el explorador; PostgreSQL sigue activo.\n',
    )
    if (!args.includes('--no-open')) openBrowser(url)
    await completion
    if (!stopping && exitCode !== 0)
      throw new Error(`El explorador termino con codigo ${exitCode}.`)
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGHUP', stop)
    if (!closed) child.kill()
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(`[ERROR] ${redact(error.message)}`)
    process.exitCode = 1
  })
}

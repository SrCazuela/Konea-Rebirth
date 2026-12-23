// Este mapa lee fuentes del proyecto. No arranca la API ni consulta la base de datos.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import readline from 'node:readline/promises'

const here = path.dirname(fileURLToPath(import.meta.url))
export const projectRoot = path.resolve(here, '../..')
const allowedRootFiles = new Set([
  'package.json',
  'compose.yaml',
  'iniciar.bat',
  'iniciar-focusbuddy.bat',
  'tsconfig.base.json',
  '.gitignore',
])

export const normalizeSearch = (text) =>
  String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

function validateSourceName(relative) {
  if (typeof relative !== 'string' || !relative || /[\0:]/.test(relative)) {
    throw new Error('La referencia debe ser una ruta relativa del proyecto.')
  }
  const portable = relative.replaceAll('\\', '/')
  const parts = portable.toLowerCase().split('/')
  if (
    parts.some((part) =>
      ['..', '.', '', 'node_modules', '.git', '.local', 'uploads'].includes(
        part,
      ),
    ) ||
    parts.some((part) => part.startsWith('.env'))
  ) {
    throw new Error('Ruta fuera del catálogo de fuentes permitido.')
  }
  const compared =
    process.platform === 'win32' ? portable.toLowerCase() : portable
  const allowedTree =
    /^(apps\/(api|web|focusbuddy|ava-connector)\/|scripts\/|docs\/|\.github\/workflows\/)/.test(
      compared,
    )
  if (
    (!allowedTree && !allowedRootFiles.has(compared)) ||
    (!/\.(?:[cm]?js|tsx?|json|sql|md|css|html|ya?ml|bat|ps1)$/.test(compared) &&
      compared !== '.gitignore')
  ) {
    throw new Error(
      'Solo se permiten archivos de código, configuración pública o documentación técnica.',
    )
  }
  return portable
}

// Revisamos tanto el nombre del catálogo como el destino real de posibles enlaces.
export function sourcePath(root, relative) {
  const portable = validateSourceName(relative)
  const realRoot = fs.realpathSync(root)
  const absolute = fs.realpathSync(path.resolve(realRoot, portable))
  const fromRoot = path.relative(realRoot, absolute)
  if (fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) {
    throw new Error('La referencia resuelve fuera del proyecto.')
  }
  validateSourceName(fromRoot)
  const stat = fs.statSync(absolute)
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
    throw new Error('La fuente no es un archivo de texto pequeño.')
  }
  return absolute
}

export function editorLink(absolutePath, line) {
  if (!Number.isInteger(line) || line < 1) throw new Error('Línea inválida.')
  const portable = absolutePath.replaceAll('\\', '/')
  const prefix = portable.startsWith('/') ? '' : '/'
  return `vscode://file${prefix}${encodeURI(portable).replaceAll('#', '%23').replaceAll('?', '%3F')}:${line}:1`
}

function redact(text) {
  return text
    .replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g, '[CLAVE OMITIDA]')
    .replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s]+@/gi, '$1[OMITIDA]@')
}

// Buscamos un símbolo o una frase única, en vez de guardar números de línea que quedan obsoletos.
export function resolveReference(root, reference) {
  const absolute = sourcePath(root, reference.path)
  const source = fs.readFileSync(absolute, 'utf8').replaceAll('\r\n', '\n')
  const anchor = String(reference.anchor || '').replaceAll('\r\n', '\n')
  if (!anchor.trim()) throw new Error('Falta el ancla de la referencia.')
  const start = source.indexOf(anchor)
  if (start < 0)
    throw new Error(
      'El bloque cambió: no se encontró el ancla. Actualiza el catálogo.',
    )
  if (source.indexOf(anchor, start + 1) !== -1) {
    throw new Error(
      'El ancla es ambigua: no se abrirá una coincidencia al azar.',
    )
  }
  const line = source.slice(0, start).split('\n').length
  const lines = source.split('\n')
  const count = Number.isFinite(reference.context) ? reference.context : 40
  const last = Math.min(lines.length, line + Math.max(12, Math.min(80, count)))
  const first = Math.max(1, line - 4)
  const anchorLines = anchor.split('\n').length
  return {
    ...reference,
    ok: true,
    line,
    absolutePath: absolute,
    editorUrl: editorLink(absolute, line),
    hash: createHash('sha256').update(source).digest('hex'),
    snippet: lines.slice(first - 1, last).map((text, index) => ({
      number: first + index,
      text: redact(text),
      focus: first + index >= line && first + index < line + anchorLines,
    })),
  }
}

export function safeJson(value) {
  // Las fuentes pueden contener etiquetas HTML. Nunca deben cerrar el contenedor de datos.
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
}

export function buildModel(root = projectRoot, catalog) {
  const data =
    catalog ||
    JSON.parse(fs.readFileSync(path.join(here, 'topics.json'), 'utf8'))
  const errors = []
  const ids = new Set()
  const topics = data.topics.map((topic) => {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(topic.id) || ids.has(topic.id)) {
      throw new Error(`Identificador de tema inválido o repetido: ${topic.id}`)
    }
    ids.add(topic.id)
    return {
      ...topic,
      refs: topic.refs.map((ref) => {
        try {
          return resolveReference(root, ref)
        } catch (error) {
          const message = `${topic.id}: ${ref.path}: ${error.message}`
          errors.push(message)
          return { ...ref, ok: false, error: error.message, snippet: [] }
        }
      }),
    }
  })
  const questions = data.questions || []
  for (const question of questions) {
    for (const id of question.relatedTopics || []) {
      if (!ids.has(id))
        errors.push(`${question.id}: tema relacionado inexistente: ${id}`)
    }
  }
  let sourceRevision = 'No disponible'
  const gitCommand =
    process.platform === 'win32'
      ? [
          path.join(
            process.env.ProgramFiles || 'C:\\Program Files',
            'Git/cmd/git.exe',
          ),
          'C:\\Program Files\\Git\\cmd\\git.exe',
        ].find((file) => fs.existsSync(file)) || 'git.exe'
      : 'git'
  const git = spawnSync(gitCommand, ['rev-parse', '--short', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  })
  if (git.status === 0) sourceRevision = git.stdout.trim()
  return {
    ...data,
    meta: {
      ...data.meta,
      project: 'Konea: mapa para la defensa local',
      localOnly: true,
      generatedAt: new Intl.DateTimeFormat('es-CL', {
        timeZone: 'America/Santiago',
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date()),
      sourceRevision,
      topicCount: topics.length,
      questionCount: questions.length,
      sourceFilesCount: new Set(
        topics.flatMap((topic) => topic.refs.map((ref) => ref.path)),
      ).size,
      referenceErrors: errors,
      note: 'Las líneas se calcularon al generar esta vista. Incluye los cambios locales de las fuentes, no solo el último commit.',
    },
    topics,
    questions,
  }
}

export function searchTopics(model, query) {
  const words = normalizeSearch(query).split(/\s+/).filter(Boolean)
  return model.topics.filter((topic) => {
    const haystack = normalizeSearch(
      [
        topic.id,
        topic.title,
        topic.category,
        topic.question,
        topic.answer,
        ...(topic.keywords || []),
      ].join(' '),
    )
    return words.every((word) => haystack.includes(word))
  })
}

export function buildHtml(
  model,
  output = path.join(projectRoot, '.local/defensa/index.html'),
) {
  const template = fs.readFileSync(path.join(here, 'template.html'), 'utf8')
  const css = fs.readFileSync(path.join(here, 'viewer.css'), 'utf8')
  const client = fs.readFileSync(path.join(here, 'viewer.js'), 'utf8')
  const html = template
    .replace('__DEFENSE_STYLE__', () => css)
    .replace('__DEFENSE_DATA__', () => safeJson(model))
    .replace('__DEFENSE_CLIENT__', () => client)
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.writeFileSync(output, html, 'utf8')
  fs.writeFileSync(
    path.join(path.dirname(output), 'mapa-validado.json'),
    JSON.stringify(
      {
        meta: model.meta,
        topics: model.topics.map(({ id, title, refs }) => ({
          id,
          title,
          refs: refs.map(({ path, line, anchor, hash, ok, error }) => ({
            path,
            line,
            anchor,
            hash,
            ok,
            error,
          })),
        })),
      },
      null,
      2,
    ),
    'utf8',
  )
  return output
}

function openBrowser(file) {
  const uri = pathToFileURL(file).href
  const binary =
    process.platform === 'win32'
      ? 'rundll32.exe'
      : process.platform === 'darwin'
        ? 'open'
        : 'xdg-open'
  const args =
    process.platform === 'win32' ? ['url.dll,FileProtocolHandler', uri] : [uri]
  const child = spawn(binary, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    shell: false,
  })
  child.on('error', () =>
    console.log(`Abre este archivo en el navegador: ${file}`),
  )
  child.unref()
}

export function editorArguments(reference) {
  if (
    !reference.ok ||
    !reference.absolutePath ||
    !Number.isInteger(reference.line)
  )
    throw new Error('Referencia no verificada.')
  return [
    '--reuse-window',
    '--goto',
    `${reference.absolutePath}:${reference.line}:1`,
  ]
}

function openEditor(reference) {
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(
            process.env.LOCALAPPDATA || '',
            'Programs/Microsoft VS Code/Code.exe',
          ),
          path.join(
            process.env.ProgramFiles || '',
            'Microsoft VS Code/Code.exe',
          ),
          path.join(
            process.env['ProgramFiles(x86)'] || '',
            'Microsoft VS Code/Code.exe',
          ),
        ]
      : []
  const command =
    candidates.find(
      (candidate) => path.isAbsolute(candidate) && fs.existsSync(candidate),
    ) || (process.platform === 'win32' ? null : 'code')
  if (!command) {
    console.log(
      `No encontré VS Code instalado. Abre este enlace o copia la ruta:\n${reference.editorUrl}\n${reference.absolutePath}:${reference.line}`,
    )
    return
  }
  const child = spawn(command, editorArguments(reference), {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    shell: false,
  })
  child.on('error', (error) =>
    console.error(`No se pudo abrir VS Code: ${error.message}`),
  )
  child.unref()
}

function printTopic(topic) {
  console.log(
    `\n${topic.title}\n${'='.repeat(Math.min(75, topic.title.length))}\n\nPregunta: ${topic.question}\n\n${topic.answer}\n`,
  )
  for (const [index, step] of (topic.steps || []).entries())
    console.log(`${index + 1}. ${step}`)
  console.log('\nDónde señalar:')
  topic.refs.forEach((ref, index) =>
    console.log(
      `  ${index + 1}. ${ref.ok ? `${ref.path}:${ref.line}` : `${ref.path} [REVISAR: ${ref.error}]`} - ${ref.label || ref.kind}`,
    ),
  )
  if (topic.avoid?.length)
    console.log(
      `\nEvita decir:\n${topic.avoid.map((s) => `- ${s}`).join('\n')}`,
    )
  if (topic.limits?.length)
    console.log(`\nLímites:\n${topic.limits.map((s) => `- ${s}`).join('\n')}`)
}

const help = `Mapa de defensa local de Konea\n\n  npm run defensa                        Genera la guía y la abre en el navegador\n  npm run defensa -- --check              Verifica todas las referencias, sin abrir nada\n  npm run defensa -- --list               Lista los temas\n  npm run defensa -- --search contraseñas Busca temas\n  npm run defensa -- --topic seg-hash      Explica un tema en la terminal\n  npm run defensa -- --open seg-hash       Abre su primer bloque en VS Code\n  npm run defensa -- --open seg-hash --ref 2\n  npm run defensa -- --quiz               Ensayo de preguntas en terminal\n  npm run defensa -- --build              Solo genera el HTML local\n\nNo necesita Docker, conexión a la API, créditos de IA ni leer .env.\nSi cambias las fuentes, vuelve a generarlo para recalcular las líneas.\n`

export async function main(args = process.argv.slice(2)) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help)
    return
  }
  const flags = new Set([
    '--check',
    '--list',
    '--build',
    '--open-browser',
    '--quiz',
  ])
  const values = new Set(['--search', '--topic', '--open', '--ref'])
  const options = {}
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (flags.has(arg)) options[arg] = true
    else if (
      values.has(arg) &&
      args[index + 1] &&
      !args[index + 1].startsWith('--')
    )
      options[arg] = args[++index]
    else throw new Error(`Opción inválida: ${arg}. Usa --help.`)
  }
  const model = buildModel()
  if (options['--check']) {
    console.log(
      `${model.topics.length} temas, ${model.questions.length} preguntas, ${model.topics.reduce((n, t) => n + t.refs.length, 0)} referencias.`,
    )
    if (model.meta.referenceErrors.length) {
      model.meta.referenceErrors.forEach((message) => console.error(message))
      process.exitCode = 1
    } else
      console.log(
        'Todas las anclas existen una sola vez. No se consultó la base de datos.',
      )
    return
  }
  if (options['--list'] || options['--search']) {
    const topics = options['--search']
      ? searchTopics(model, options['--search'])
      : model.topics
    topics.forEach((topic) =>
      console.log(`${topic.id.padEnd(31)} ${topic.title}`),
    )
    if (!topics.length)
      console.log(
        'Sin coincidencias. Prueba con hash, permisos, Zod, tareas o pruebas.',
      )
    return
  }
  if (options['--topic'] || options['--open']) {
    const id = options['--topic'] || options['--open']
    const topic = model.topics.find((item) => item.id === id)
    if (!topic) throw new Error('Tema desconocido. Usa --list o --search.')
    printTopic(topic)
    if (options['--open']) {
      const index = options['--ref'] ? Number(options['--ref']) - 1 : 0
      if (!Number.isInteger(index) || index < 0 || !topic.refs[index])
        throw new Error('Referencia inexistente.')
      openEditor(topic.refs[index])
    }
    return
  }
  if (options['--quiz']) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    })
    try {
      const remaining = [...model.topics].sort(() => Math.random() - 0.5)
      for (const topic of remaining) {
        console.log(`\n${topic.question}`)
        const answer = await rl.question(
          'Respóndela en voz alta. Enter muestra la guía; q termina: ',
        )
        if (answer.toLowerCase() === 'q') break
        printTopic(topic)
        if (
          (
            await rl.question('\nEnter para otra pregunta; q termina: ')
          ).toLowerCase() === 'q'
        )
          break
      }
    } finally {
      rl.close()
    }
    return
  }
  const file = buildHtml(model)
  console.log(
    `Guía generada: ${file}\n${model.meta.topicCount} temas y ${model.meta.questionCount} preguntas.\n${model.meta.referenceErrors.length ? 'Hay referencias que debes revisar.' : 'Referencias verificadas contra las fuentes actuales.'}`,
  )
  if (!args.length || options['--open-browser']) openBrowser(file)
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(`No se pudo preparar el mapa: ${error.message}`)
    process.exitCode = 1
  })
}

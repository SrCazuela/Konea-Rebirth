/* Los contenidos se insertan como texto: los fragmentos de código nunca se ejecutan como HTML. */
;(() => {
  'use strict'
  const byId = (id) => document.getElementById(id)
  const root = byId('detail')
  let data
  try {
    data = JSON.parse(byId('defense-data').textContent)
  } catch {
    root.textContent =
      'No se pudieron leer los datos de defensa. Vuelve a generar esta guía con el script.'
    return
  }
  const topics = Array.isArray(data.topics) ? data.topics : []
  const questions = Array.isArray(data.questions) ? data.questions : []
  const glossary = Array.isArray(data.glossary) ? data.glossary : []
  const topicMap = new Map(topics.map((t) => [String(t.id), t]))
  const learning = (data.learningPath || [])
    .map((id) => topicMap.get(String(id)))
    .filter(Boolean)
  const storageKey = 'konea:defense:study:v1'
  let saved = { reviewed: {}, notes: {}, rehearsal: false }
  let storageAvailable = true
  try {
    const previous = JSON.parse(localStorage.getItem(storageKey) || 'null')
    if (previous && typeof previous === 'object') {
      saved.reviewed =
        previous.reviewed && typeof previous.reviewed === 'object'
          ? previous.reviewed
          : {}
      saved.notes =
        previous.notes && typeof previous.notes === 'object'
          ? previous.notes
          : {}
      saved.rehearsal = previous.rehearsal === true
    }
  } catch {
    storageAvailable = false
  }
  const state = {
    mode: 'topics',
    selected: null,
    query: '',
    category: '',
    review: 'all',
    revealed: false,
  }
  let toastTimer
  let searchTimer

  function string(value) {
    if (value === null || value === undefined) return ''
    if (typeof value === 'object')
      return String(
        value.text ||
          value.label ||
          value.meaning ||
          value.title ||
          JSON.stringify(value),
      )
    return String(value)
  }
  function normalize(value) {
    return string(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('es')
  }
  function node(tag, text, className) {
    const element = document.createElement(tag)
    if (text !== undefined && text !== null) element.textContent = string(text)
    if (className) element.className = className
    return element
  }
  function button(text, className, callback) {
    const element = node('button', text, className || 'button button-outline')
    element.type = 'button'
    element.addEventListener('click', callback)
    return element
  }
  function array(value) {
    return Array.isArray(value) ? value : value ? [value] : []
  }
  function announce(message) {
    const box = byId('announcement')
    box.textContent = message
    box.hidden = false
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      box.hidden = true
    }, 3300)
  }
  function persist() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(saved))
    } catch {
      storageAvailable = false
      updateStorageStatus()
    }
  }
  function updateStorageStatus() {
    byId('storage-status').textContent = storageAvailable
      ? 'Tus apuntes y marcas se guardan en este navegador.'
      : 'Este navegador no permite guardar apuntes aquí. Se conservarán solo mientras esta pestaña siga abierta.'
  }
  function itemKey(item, mode = state.mode) {
    return (
      (mode === 'questions'
        ? 'question:'
        : mode === 'glossary'
          ? 'term:'
          : 'topic:') + string(item.id || item.term)
    )
  }
  function currentItems() {
    if (state.mode === 'questions') return questions
    if (state.mode === 'glossary') return glossary
    if (state.mode === 'tests')
      return topics.filter((t) =>
        /prueb|test|calidad/.test(
          normalize(
            [t.id, t.title, t.category, ...array(t.keywords)].join(' '),
          ),
        ),
      )
    if (state.mode === 'learning') return learning.length ? learning : topics
    return topics
  }
  function titleOf(item) {
    return string(item.title || item.term || item.question)
  }
  function groupOf(item) {
    return (
      string(
        state.mode === 'questions'
          ? item.section
          : state.mode === 'glossary'
            ? 'Conceptos'
            : item.category,
      ) || 'General'
    )
  }
  function matches(item) {
    if (state.category && groupOf(item) !== state.category) return false
    const reviewed = !!saved.reviewed[itemKey(item)]
    if (state.review === 'done' && !reviewed) return false
    if (state.review === 'pending' && reviewed) return false
    const haystack = normalize(
      [
        titleOf(item),
        item.question,
        item.answer,
        item.answerGuide,
        item.meaning,
        item.category,
        item.section,
        ...array(item.keywords),
        ...array(item.searchTerms),
        ...array(item.refs).map((r) => r.path),
      ]
        .map(string)
        .join(' '),
    )
    return normalize(state.query)
      .split(/\s+/)
      .filter(Boolean)
      .every((part) => haystack.includes(part))
  }
  function resetFilters() {
    state.query = ''
    state.category = ''
    state.review = 'all'
    byId('search').value = ''
    byId('review-filter').value = 'all'
  }
  function switchMode(mode, selectedId) {
    state.mode = mode
    resetFilters()
    state.selected = selectedId || null
    state.revealed = false
    renderFilters()
    renderList()
    renderDetail()
    document.querySelectorAll('[data-mode]').forEach((b) => {
      if (b.dataset.mode === mode) b.setAttribute('aria-current', 'page')
      else b.removeAttribute('aria-current')
    })
  }
  function renderFilters() {
    const select = byId('category')
    select.replaceChildren()
    const first = node('option', 'Todas las categorías')
    first.value = ''
    select.append(first)
    ;[...new Set(currentItems().map(groupOf))]
      .sort((a, b) => a.localeCompare(b, 'es'))
      .forEach((label) => {
        const option = node('option', label)
        option.value = label
        select.append(option)
      })
    select.value = state.category
    byId('search').placeholder =
      state.mode === 'questions'
        ? 'Cifrado, pruebas, metodología…'
        : state.mode === 'glossary'
          ? 'API, hash, middleware…'
          : 'Contraseñas, Zod, crear una tarea…'
  }
  function selectItem(item, moveFocus = false) {
    state.selected = itemKey(item)
    state.revealed = false
    renderList()
    renderDetail()
    if (moveFocus) {
      root.focus({ preventScroll: true })
      if (window.matchMedia('(max-width: 760px)').matches) {
        root.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)')
            .matches
            ? 'auto'
            : 'smooth',
          block: 'start',
        })
      }
    }
  }
  function renderList() {
    const filtered = currentItems().filter(matches)
    const list = byId('item-list')
    list.replaceChildren()
    if (!filtered.some((item) => itemKey(item) === state.selected)) {
      state.selected = filtered[0] ? itemKey(filtered[0]) : null
      state.revealed = false
    }
    const sectionName =
      state.mode === 'questions'
        ? 'preguntas'
        : state.mode === 'glossary'
          ? 'conceptos'
          : 'temas'
    byId('result-count').textContent =
      filtered.length + ' de ' + currentItems().length + ' ' + sectionName
    if (!filtered.length)
      list.append(
        node(
          'p',
          'No hay resultados con estos filtros. Prueba otras palabras o cambia la categoría.',
          'empty-state',
        ),
      )
    filtered.forEach((item) => {
      const key = itemKey(item)
      const b = button('', 'item-button', () => {
        if (state.mode === 'tests') {
          switchMode('topics', itemKey(item, 'topics'))
          root.focus({ preventScroll: true })
        } else selectItem(item, true)
      })
      if (key === state.selected) b.setAttribute('aria-current', 'true')
      if (saved.reviewed[key]) b.classList.add('is-reviewed')
      const index =
        state.mode === 'learning' ? currentItems().indexOf(item) + 1 + '. ' : ''
      b.append(node('strong', index + titleOf(item)))
      const meta = [groupOf(item)]
      if (state.mode === 'questions' && item.page)
        meta.push('PDF p. ' + item.page)
      if (state.mode !== 'questions' && item.priority)
        meta.push('Prioridad ' + string(item.priority))
      if (saved.reviewed[key]) meta.push('Repasado')
      b.append(node('small', meta.join(' · ')))
      list.append(b)
    })
  }
  function addSection(parent, title, values, ordered = false) {
    const items = array(values).filter((v) => string(v).trim())
    if (!items.length) return
    const section = node('section')
    section.append(node('h3', title))
    const list = node(ordered ? 'ol' : 'ul')
    items.forEach((v) => list.append(node('li', string(v))))
    section.append(list)
    parent.append(section)
  }
  function appendAnswer(parent, item, isQuestion) {
    const answer = isQuestion ? item.answerGuide : item.answer
    if (!answer) return
    if (saved.rehearsal && !state.revealed) {
      const hidden = node('div', null, 'rehearsal-message')
      hidden.append(
        node(
          'p',
          'Intenta responder en voz alta. Explica el propósito, señala el control y menciona un límite real.',
        ),
      )
      hidden.append(
        button('Ver una guía de respuesta', 'button button-primary', () => {
          state.revealed = true
          renderDetail()
          const target = root.querySelector('.answer-block')
          if (target) {
            target.tabIndex = -1
            target.focus({ preventScroll: true })
          }
        }),
      )
      parent.append(hidden)
      return
    }
    const box = node('section', null, 'answer-block')
    box.append(
      node(
        'p',
        isQuestion
          ? 'Guía para construir tu respuesta'
          : 'Una explicación en 30 segundos',
        'answer-label',
      ),
    )
    array(answer).forEach((part) => box.append(node('p', string(part))))
    parent.append(box)
  }
  async function copyLocation(value) {
    try {
      if (!navigator.clipboard || !window.isSecureContext)
        throw new Error('fallback')
      await navigator.clipboard.writeText(value)
    } catch {
      const field = node('textarea', value)
      field.value = value
      field.setAttribute('aria-label', 'Ruta para copiar')
      field.style.position = 'fixed'
      field.style.left = '-10000px'
      document.body.append(field)
      field.focus()
      field.select()
      let copied = false
      try {
        copied = document.execCommand('copy')
      } catch {
        copied = false
      }
      field.remove()
      if (!copied) {
        window.prompt('Copia esta ruta y línea:', value)
        return
      }
    }
    announce('Ruta y línea copiadas.')
  }
  function appendReferences(parent, refs) {
    if (!array(refs).length) return
    const section = node('section')
    const heading = node('div', null, 'refs-heading')
    heading.append(
      node('h3', 'Dónde ocurre en el código'),
      node('small', 'El renglón resaltado contiene el ancla de referencia'),
    )
    section.append(heading)
    array(refs).forEach((ref, index) => {
      const details = node('details', null, 'reference')
      if (index === 0) details.open = true
      const summary = node('summary')
      summary.append(node('span', ref.label || ref.path || 'Referencia'))
      const kind =
        ref.kind === 'test' || ref.kind === 'prueba' ? 'Prueba' : 'Código'
      summary.append(
        node(
          'span',
          kind + (ref.line ? ' · línea ' + ref.line : ''),
          'ref-meta',
        ),
      )
      details.append(summary)
      const toolbar = node('div', null, 'ref-toolbar')
      const location =
        string(ref.absolutePath || ref.path) + (ref.line ? ':' + ref.line : '')
      toolbar.append(
        node(
          'span',
          string(ref.path) + (ref.line ? ':' + ref.line : ''),
          'ref-path',
        ),
      )
      // La CLI genera la URL. La vista vuelve a limitar el esquema por si se edita el JSON.
      if (
        ref.ok &&
        typeof ref.editorUrl === 'string' &&
        /^vscode:\/\/file\//i.test(ref.editorUrl)
      ) {
        const link = node('a', 'Abrir en VS Code', 'button button-outline')
        link.href = ref.editorUrl
        link.setAttribute(
          'aria-label',
          'Abrir ' + string(ref.path) + ' en la línea ' + string(ref.line),
        )
        toolbar.append(link)
      }
      toolbar.append(
        button('Copiar ruta y línea', 'button button-subtle', () =>
          copyLocation(location),
        ),
      )
      details.append(toolbar)
      if (!ref.ok) {
        details.append(
          node(
            'p',
            ref.error ||
              'No se pudo resolver esta ancla. Revisa el archivo o vuelve a generar la guía.',
            'ref-error',
          ),
        )
      } else {
        const code = node('div', null, 'code-view')
        code.setAttribute('role', 'region')
        code.setAttribute('aria-label', 'Fragmento de ' + string(ref.path))
        code.tabIndex = 0
        array(ref.snippet).forEach((line) => {
          const row = node(
            'div',
            null,
            'code-line' + (line.focus ? ' is-focus' : ''),
          )
          const number = node('span', line.number, 'line-number')
          number.setAttribute('aria-hidden', 'true')
          row.append(
            number,
            node('span', line.text === '' ? ' ' : line.text, 'line-text'),
          )
          code.append(row)
        })
        details.append(code)
      }
      if (ref.hash)
        details.append(
          node('p', 'Huella del archivo: ' + string(ref.hash), 'ref-hash'),
        )
      section.append(details)
    })
    parent.append(section)
  }
  function appendNotes(parent, item) {
    const key = itemKey(item)
    const section = node('section', null, 'notes-box')
    const label = node('label', 'Mis apuntes para explicarlo')
    label.htmlFor = 'own-notes'
    const field = node('textarea')
    field.id = 'own-notes'
    field.maxLength = 12000
    field.placeholder =
      'Escribe un ejemplo propio, lo que todavía no entiendes o cómo lo explicarías al jurado…'
    field.value = typeof saved.notes[key] === 'string' ? saved.notes[key] : ''
    field.addEventListener('input', () => {
      saved.notes[key] = field.value
      persist()
    })
    section.append(
      label,
      field,
      node(
        'p',
        'Se guardan solo en este navegador. No se envían al proyecto ni a ningún servicio.',
        'notes-hint',
      ),
    )
    parent.append(section)
  }
  function appendRelated(parent, ids) {
    const related = array(ids)
      .map((id) => topicMap.get(String(id)))
      .filter(Boolean)
    if (!related.length) return
    parent.append(node('h3', 'Temas del proyecto para responder'))
    const links = node('div', null, 'related-list')
    related.forEach((topic) =>
      links.append(
        button(topic.title, 'related-topic', () => {
          switchMode('topics', itemKey(topic, 'topics'))
          root.focus({ preventScroll: true })
        }),
      ),
    )
    parent.append(links)
  }
  function routeNavigation(parent, item) {
    const route = learning.length ? learning : topics
    const index = route.indexOf(item)
    const nav = node('div', null, 'route-navigation')
    const before = button('← Tema anterior', 'button button-outline', () =>
      selectItem(route[index - 1], true),
    )
    before.disabled = index < 1
    const after = button('Tema siguiente →', 'button button-primary', () =>
      selectItem(route[index + 1], true),
    )
    after.disabled = index < 0 || index >= route.length - 1
    nav.append(before, after)
    parent.append(nav)
  }
  function renderTestMap() {
    root.append(
      node('p', 'DE LOS BLOQUES DE CÓDIGO A LA EXPERIENCIA DE USO', 'eyebrow'),
    )
    root.append(node('h2', 'Qué comprueba cada tipo de prueba'))
    root.append(
      node(
        'p',
        'Cada grupo responde una pregunta diferente. Al defender un resultado, explica la entrada, la salida esperada, lo que se ejecutó y el límite de esa evidencia.',
        'question-line',
      ),
    )
    const figure = node('figure', null, 'test-map')
    figure.append(
      node('figcaption', 'Validación del proyecto', 'test-map-root'),
    )
    const grid = node('div', null, 'test-map-grid')
    const types = [
      {
        title: 'Unitarias',
        question: '¿Esta pieza de lógica responde bien?',
        description:
          'Funciones aisladas: validaciones, transformaciones, cálculos y decisiones, con entradas válidas e inválidas.',
        limit:
          'No acreditan por sí solas el recorrido completo de una pantalla.',
        words: ['unitaria', 'unitario', 'node:test', 'vitest'],
      },
      {
        title: 'Integración',
        question: '¿Los componentes trabajan juntos?',
        description:
          'Peticiones HTTP, rutas, sesión, reglas y persistencia con una base de pruebas controlada.',
        limit:
          'Usar Supertest no demuestra que el navegador o un dispositivo físico hayan ejecutado ese flujo.',
        words: ['integracion', 'supertest', 'postgresql temporal'],
      },
      {
        title: 'Contratos de cliente',
        question: '¿La petición y la respuesta cumplen lo acordado?',
        description:
          'Formatos de datos, errores, operaciones permitidas, llamadas HTTP y puentes IPC.',
        limit:
          'Las pruebas web en Node con fetch simulado y las pruebas Electron con mocks no equivalen a probar toda la interfaz ni otro PC.',
        words: ['contrato', 'fetch', 'ipc', 'mocks'],
      },
      {
        title: 'Navegador real',
        question: '¿El flujo funciona en la interfaz?',
        description:
          'Controles y recorridos en un navegador, distintas resoluciones y comprobaciones automatizadas de accesibilidad.',
        limit:
          'La evidencia de Edge, Playwright o axe se revisa aparte. Axe no sustituye pruebas de lectores de pantalla ni de dispositivos físicos.',
        words: ['playwright', 'axe', 'navegador', 'accesibilidad'],
      },
      {
        title: 'Validación manual',
        question: '¿Una persona puede completar la tarea?',
        description:
          'Teclado, ampliación al 200 %, lectura de pantalla, presentación y prueba del cliente instalado en un equipo real.',
        limit:
          'Registra el caso, equipo, fecha y resultado observado. Una impresión positiva no acredita todos los escenarios.',
        words: ['manual', 'lectores', '200 %', 'dispositivos'],
      },
    ]
    types.forEach((type, index) => {
      const block = node('section', null, 'test-map-item')
      block.append(
        node('span', String(index + 1).padStart(2, '0'), 'test-map-number'),
        node('h3', type.title),
        node('p', type.question, 'test-map-question'),
        node('p', type.description),
        node('p', type.limit, 'test-map-limit'),
      )
      const related = currentItems()
        .filter((topic) => {
          const haystack = normalize(
            [
              topic.id,
              topic.title,
              topic.question,
              topic.answer,
              ...array(topic.keywords),
            ]
              .map(string)
              .join(' '),
          )
          return type.words.some((word) => haystack.includes(normalize(word)))
        })
        .slice(0, 2)
      const links = node('div', null, 'related-list')
      related.forEach((topic) =>
        links.append(
          button(topic.title, 'related-topic', () => {
            switchMode('topics', itemKey(topic, 'topics'))
            root.focus({ preventScroll: true })
          }),
        ),
      )
      block.append(links)
      grid.append(block)
    })
    figure.append(grid)
    root.append(figure)
    const history = node('section', null, 'callout')
    history.append(
      node('h3', 'Cómo explicar el conteo histórico'),
      node(
        'p',
        'El registro del 27/11/2026 reunió 493 casos aprobados: 442 del producto y 51 de utilidades. Es el resultado de esa ejecución y su alcance. No es un porcentaje de cobertura ni el estado de una ejecución nueva.',
      ),
    )
    root.append(history)
    const audit = data.meta && data.meta.audit
    if (audit) {
      const total = (value) => {
        if (typeof value === 'number' && Number.isFinite(value)) return value
        if (!value || typeof value !== 'object') return null
        const result =
          value.total ??
          value.vulnerabilities?.total ??
          value.metadata?.vulnerabilities?.total
        return typeof result === 'number' && Number.isFinite(result)
          ? result
          : null
      }
      const parts = []
      const runtime = total(audit.runtime),
        all = total(audit.all)
      if (runtime !== null)
        parts.push('dependencias de ejecución: ' + runtime + ' avisos')
      if (all !== null)
        parts.push('conjunto de dependencias: ' + all + ' avisos')
      const section = node('section', null, 'callout')
      section.append(
        node('h3', 'Las auditorías de dependencias son otra evidencia'),
      )
      if (parts.length)
        section.append(
          node(
            'p',
            (audit.date
              ? 'Registro del ' + string(audit.date) + ': '
              : 'Registro: ') +
              parts.join('; ') +
              '.',
          ),
        )
      section.append(
        node(
          'p',
          'Una auditoría busca alertas conocidas de los paquetes. Las pruebas comprueban comportamientos concretos. Ninguno de esos resultados demuestra que el sistema sea invulnerable.',
        ),
      )
      root.append(section)
    }
    appendNotes(root, { id: 'mapa-de-pruebas' })
  }
  function renderDetail() {
    root.replaceChildren()
    if (state.mode === 'tests') {
      document.title = 'Mapa de pruebas · Defensa Konea'
      renderTestMap()
      return
    }
    const item = currentItems().find(
      (entry) => itemKey(entry) === state.selected,
    )
    if (!item) {
      const empty = node('div', null, 'empty-state')
      empty.append(
        node('h2', 'Encuentra un punto de partida'),
        node(
          'p',
          'Cambia la búsqueda o abre otra sección. Aquí aparecerán la explicación y sus referencias.',
        ),
      )
      root.append(empty)
      return
    }
    const key = itemKey(item)
    const top = node('div', null, 'detail-top')
    const tags = node('div', null, 'detail-tags')
    tags.append(node('span', groupOf(item), 'tag'))
    if (state.mode === 'questions' && item.page)
      tags.append(node('span', 'PDF · página ' + item.page, 'tag'))
    if (item.priority && state.mode !== 'questions')
      tags.append(
        node('span', 'Prioridad ' + string(item.priority), 'tag tag-warm'),
      )
    top.append(
      tags,
      button(
        saved.reviewed[key] ? '✓ Repasado' : 'Marcar como repasado',
        'button button-outline',
        () => {
          saved.reviewed[key] = !saved.reviewed[key]
          persist()
          renderList()
          renderDetail()
          announce(
            saved.reviewed[key]
              ? 'Marcado como repasado. Esta marca no evalúa tu respuesta.'
              : 'El tema vuelve a quedar por repasar.',
          )
        },
      ),
    )
    root.append(top, node('h2', titleOf(item)))
    document.title = titleOf(item) + ' · Defensa Konea'
    if (state.mode === 'glossary') {
      root.append(node('p', item.meaning, 'glossary-definition'))
      appendNotes(root, item)
      return
    }
    const isQuestion = state.mode === 'questions'
    if (isQuestion) root.append(node('p', item.question, 'question-line'))
    if (!isQuestion && item.question)
      root.append(
        node(
          'p',
          'El jurado podría preguntar: ' + item.question,
          'question-line',
        ),
      )
    if (state.mode === 'learning') {
      const done = currentItems().filter(
        (t) => saved.reviewed[itemKey(t)],
      ).length
      root.append(
        node(
          'p',
          'Paso ' +
            (currentItems().indexOf(item) + 1) +
            ' de ' +
            currentItems().length +
            ' · ' +
            done +
            ' temas marcados como repasados',
          'learning-progress',
        ),
      )
    }
    if (isQuestion && item.needsTeamEvidence) {
      const warning = node('section', null, 'callout')
      warning.append(node('h3', 'Esta respuesta necesita evidencia del equipo'))
      warning.append(
        node(
          'p',
          'El código ayuda a explicar la solución, pero no demuestra por sí solo decisiones, fechas o participación de cada integrante.',
        ),
      )
      if (array(item.evidenceNeeded).length) {
        const list = node('ul')
        array(item.evidenceNeeded).forEach((text) =>
          list.append(node('li', text)),
        )
        warning.append(list)
      }
      root.append(warning)
    }
    appendAnswer(root, item, isQuestion)
    if (isQuestion) {
      appendRelated(root, item.relatedTopics)
    } else {
      // En ensayo también se ocultan las pistas de desarrollo hasta pedir la respuesta.
      if (!saved.rehearsal || state.revealed) {
        addSection(root, 'Sigue el recorrido', item.steps, true)
        const sections = node('div', null, 'parallel-sections')
        addSection(sections, 'Lo que conviene evitar decir', item.avoid)
        addSection(sections, 'Límites que sí debes reconocer', item.limits)
        root.append(sections)
        if (item.mitigation) {
          const mitigation = node('section', null, 'callout')
          mitigation.append(
            node('h3', 'Qué riesgo reduce'),
            node('p', item.mitigation),
          )
          root.append(mitigation)
        }
      }
      appendReferences(root, item.refs)
    }
    appendNotes(root, item)
    if (state.mode === 'learning') routeNavigation(root, item)
  }
  function renderMeta() {
    const meta = data.meta || {}
    const parts = [
      string(meta.project) || 'Konea',
      topics.length + ' temas',
      questions.length + ' preguntas',
    ]
    if (meta.sourceRevision)
      parts.push('Código: ' + string(meta.sourceRevision).slice(0, 12))
    if (meta.generatedAt) {
      const date = new Date(meta.generatedAt)
      parts.push(
        Number.isNaN(date.getTime())
          ? string(meta.generatedAt)
          : 'Generado: ' + date.toLocaleString('es-CL'),
      )
    }
    const parent = byId('project-meta')
    parts.forEach((part) => parent.append(node('span', part)))
    if (meta.audit && meta.audit.date)
      parent.append(
        node('span', 'Auditoría registrada: ' + string(meta.audit.date)),
      )
    if (meta.note) parent.append(node('span', meta.note))
  }
  function renderRehearsalToggle() {
    const b = byId('rehearsal-toggle')
    b.setAttribute('aria-pressed', saved.rehearsal ? 'true' : 'false')
    b.textContent = saved.rehearsal
      ? 'Modo ensayo activado'
      : 'Activar modo ensayo'
  }

  document
    .querySelectorAll('[data-mode]')
    .forEach((b) =>
      b.addEventListener('click', () => switchMode(b.dataset.mode)),
    )
  byId('search').addEventListener('input', (event) => {
    state.query = event.target.value
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      renderList()
      renderDetail()
    }, 100)
  })
  byId('category').addEventListener('change', (event) => {
    state.category = event.target.value
    renderList()
    renderDetail()
  })
  byId('review-filter').addEventListener('change', (event) => {
    state.review = event.target.value
    renderList()
    renderDetail()
  })
  byId('rehearsal-toggle').addEventListener('click', () => {
    saved.rehearsal = !saved.rehearsal
    state.revealed = false
    persist()
    renderRehearsalToggle()
    renderDetail()
    announce(
      saved.rehearsal
        ? 'Modo ensayo: explica primero y revela la guía cuando lo necesites.'
        : 'Guías de respuesta visibles.',
    )
  })
  byId('random-question').addEventListener('click', () => {
    if (!questions.length) {
      announce('No hay preguntas cargadas en esta guía.')
      return
    }
    saved.rehearsal = true
    persist()
    renderRehearsalToggle()
    const question = questions[Math.floor(Math.random() * questions.length)]
    switchMode('questions', itemKey(question, 'questions'))
    root.focus({ preventScroll: true })
  })
  renderMeta()
  renderRehearsalToggle()
  updateStorageStatus()
  renderFilters()
  renderList()
  renderDetail()
})()

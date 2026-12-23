const test = require('node:test')
const assert = require('node:assert/strict')
const {
  cleanText,
  collectActivities,
  collectCourses,
  collectRecentActivities,
  courseDetailsFromText,
  courseTitleFromText,
  parseDate,
  safeCampusUrl,
  scanDocument,
  stableId,
} = require('./parser.js')
const blackboardCourseCards = require('./fixtures/blackboard-ultra-course-cards.json')

// Este DOM mínimo permite probar selectores y textos sin abrir una sesión real de AVA.
function fakeElement({
  attributes = {},
  text = '',
  innerText = text,
  queries = {},
  queryLists = {},
  matches = [],
  matchIncludes = [],
  closest = null,
}) {
  const element = {
    hidden: false,
    textContent: text,
    innerText,
    parentElement: null,
    getAttribute(name) {
      return attributes[name] ?? null
    },
    matches(selector) {
      return (
        matches.includes(selector) ||
        matchIncludes.some((fragment) => selector.includes(fragment))
      )
    },
    closest(selector) {
      return typeof closest === 'function' ? closest(selector, element) : null
    },
    querySelector(selector) {
      return queries[selector] ?? null
    },
    querySelectorAll(selector) {
      if (queryLists[selector]) return queryLists[selector]
      return queries[selector] ? [queries[selector]] : []
    },
  }
  return element
}

// Las diferencias de espacios o Unicode no deberían crear materias distintas.
test('normaliza texto visible sin conservar espacios o variantes Unicode', () => {
  assert.equal(
    cleanText('  Programacio\u0301n   distribuida  '),
    'Programación distribuida',
  )
})

// La captura nunca debe conservar enlaces ajenos al dominio HTTPS del campus.
test('solo acepta enlaces HTTPS del Campus Virtual', () => {
  assert.equal(
    safeCampusUrl('/ultra/courses/123', 'https://campusvirtual.duoc.cl/'),
    'https://campusvirtual.duoc.cl/ultra/courses/123',
  )
  assert.equal(
    safeCampusUrl(
      'https://student:secret@campusvirtual.duoc.cl/ultra/activity?token=private#today',
      'https://campusvirtual.duoc.cl/',
    ),
    'https://campusvirtual.duoc.cl/ultra/activity',
  )
  assert.equal(
    safeCampusUrl(
      'https://campusvirtual.duoc.cl.evil.test/',
      'https://campusvirtual.duoc.cl/',
    ),
    null,
  )
  assert.equal(
    safeCampusUrl('javascript:alert(1)', 'https://campusvirtual.duoc.cl/'),
    null,
  )
})

// Las fechas visibles deben interpretarse sin aceptar días que el calendario normaliza por su cuenta.
test('interpreta fechas ISO y fechas locales visibles', () => {
  assert.equal(
    parseDate('2030-05-10T15:30:00-03:00'),
    '2030-05-10T18:30:00.000Z',
  )
  assert.equal(
    parseDate('10/05/2030 15:30'),
    new Date(2030, 4, 10, 15, 30).toISOString(),
  )
  assert.equal(
    parseDate('10 de sept. de 2026'),
    new Date(2026, 8, 10, 23, 59).toISOString(),
  )
  assert.equal(
    parseDate('10 de septiembre de 2026'),
    new Date(2026, 8, 10, 23, 59).toISOString(),
  )
  assert.equal(parseDate('31/02/2030'), null)
  assert.equal(parseDate('2030-02-31T18:30:00Z'), null)
})

// La sección y el semestre se extraen de los metadatos sin inventar campos que no aparezcan.
test('extrae código, sección y semestre desde texto de una tarjeta', () => {
  assert.deepEqual(
    courseDetailsFromText(
      'MAT100 · Sección 001D · Segundo semestre 2030 · Código MAT100',
    ),
    { code: 'MAT100', section: '001D', term: 'Segundo semestre 2030' },
  )
})

// La misma entrada produce el mismo identificador, sin incluir el texto íntegro en él.
test('crea identificadores deterministas sin exponer el texto original', () => {
  const first = stableId('activity', 'Evaluación 1|2030-05-10')
  assert.equal(first, stableId('activity', 'Evaluación 1|2030-05-10'))
  assert.match(first, /^activity_[a-z0-9]+$/)
  assert.equal(first.includes('Evaluación'), false)
})

// Varias coincidencias de selectores deben seguir representando una sola tarjeta.
test('deduplica tarjetas de materia detectadas por distintos selectores', () => {
  const first = fakeElement({
    attributes: {
      'data-course-id': 'course-native-1',
      'data-course-name': 'Programación Web',
    },
    text: 'Programación Web · Código PGY4121 · Sección 002D',
  })
  const duplicate = fakeElement({
    attributes: { 'data-course-name': '  Programación   Web ' },
    text: 'Programación Web',
  })
  const root = {
    querySelectorAll() {
      return [first, duplicate]
    },
  }
  const courses = collectCourses(root)
  assert.equal(courses.length, 1)
  assert.deepEqual(courses[0], {
    clientId: stableId('course', 'course-native-1'),
    name: 'Programación Web',
    code: 'PGY4121',
    section: '002D',
    term: null,
  })
})

// Una tarjeta real de Ultra debe aportar su nombre, sin arrastrar profesor y estado al título.
test('extrae solo el tÃ­tulo semÃ¡ntico de tarjetas reales de Blackboard Ultra', () => {
  const cards = blackboardCourseCards.map((fixture) =>
    fakeElement({
      attributes: { href: fixture.href },
      text: fixture.textContent,
      innerText: fixture.innerText,
      matches: ['a[href]'],
      matchIncludes: ['course-title'],
    }),
  )
  const root = { querySelectorAll: () => cards }

  assert.deepEqual(
    collectCourses(root).map(({ name, section }) => ({ name, section })),
    blackboardCourseCards.map((fixture) => ({
      name: fixture.expectedName,
      section: fixture.expectedSection,
    })),
  )
})

// Los metadatos también se separan cuando AVA compacta toda la tarjeta en una línea.
test('recorta metadatos aunque Blackboard compacte la tarjeta en una lÃ­nea', () => {
  for (const fixture of blackboardCourseCards) {
    assert.equal(courseTitleFromText(fixture.textContent), fixture.expectedName)
  }
})

// El identificador propio de AVA permite reconocer dos representaciones del mismo curso.
test('deduplica por id nativo al repetir una tarjeta real de Ultra', () => {
  const fixture = blackboardCourseCards[0]
  // Construimos una tarjeta de Ultra con los datos relevantes para comprobar su deduplicación.
  const makeCard = () =>
    fakeElement({
      attributes: { href: fixture.href },
      text: fixture.textContent,
      innerText: fixture.innerText,
      matches: ['a[href]'],
      matchIncludes: ['course-title'],
    })
  const root = { querySelectorAll: () => [makeCard(), makeCard()] }

  const courses = collectCourses(root)
  assert.equal(courses.length, 1)
  assert.equal(courses[0].clientId, stableId('course', fixture.courseId))
  assert.equal(courses[0].name, fixture.expectedName)
})

// Una actividad con fecha se deduplica por su referencia nativa, no por dónde apareció en el DOM.
test('extrae actividades fechadas y descarta duplicados con el mismo id nativo', () => {
  const time = fakeElement({
    attributes: { datetime: '2030-06-15T23:59:00-03:00' },
  })
  const title = fakeElement({ text: 'Evaluación de arquitectura' })
  const course = fakeElement({ text: 'Arquitectura de Software' })
  const link = fakeElement({
    attributes: { href: '/ultra/courses/123/assessment/456' },
  })
  const activity = fakeElement({
    attributes: { 'data-activity-id': 'activity-native-1' },
    text: 'Evaluación de arquitectura',
    queries: {
      'time[datetime]': time,
      '[class*="title" i]': title,
      '[class*="course-title" i]': course,
      'a[href]': link,
    },
  })
  const duplicate = fakeElement({
    attributes: { 'data-activity-id': 'activity-native-1' },
    text: 'Evaluación de arquitectura',
    queries: {
      'time[datetime]': time,
      '[class*="title" i]': title,
      '[class*="course-title" i]': course,
      'a[href]': link,
    },
  })
  const root = {
    querySelectorAll() {
      return [activity, duplicate]
    },
  }
  const activities = collectActivities(
    root,
    'https://campusvirtual.duoc.cl/ultra/activity',
  )
  assert.equal(activities.length, 1)
  assert.equal(activities[0].title, 'Evaluación de arquitectura')
  assert.equal(activities[0].courseName, 'Arquitectura de Software')
  assert.equal(
    activities[0].sourceUrl,
    'https://campusvirtual.duoc.cl/ultra/courses/123/assessment/456',
  )
})

// Las materias del flujo se reconocen sin convertir fechas de anuncios en vencimientos.
test('deduplica materias del flujo real y no convierte avisos publicados en vencimientos', () => {
  const activityFeed = {}
  // Esta fila reproduce la relación entre nombre de materia, contenido y fecha del flujo.
  const makeRow = (dateText, courseId, courseText, detailText) => {
    const date = fakeElement({ text: dateText })
    const detail = fakeElement({ text: detailText })
    const row = fakeElement({
      text: `${dateText} ${courseText} ${detailText}`,
      queries: {
        '[class*="date" i]': date,
        '[class*="activity-detail" i]': detail,
      },
      closest: (_selector, element) => element,
    })
    const course = fakeElement({
      attributes: { href: `/ultra/courses/${courseId}` },
      text: courseText,
      matches: ['a[href]'],
      matchIncludes: ['course-title'],
      closest: (selector) =>
        selector.includes('activity-stream') ? activityFeed : row,
    })
    row.querySelector = (selector) => {
      if (selector === '[class*="course-title" i]') return course
      if (selector === '[class*="date" i]') return date
      if (selector === '[class*="activity-detail" i]') return detail
      return null
    }
    row.querySelectorAll = (selector) => {
      const result = row.querySelector(selector)
      return result ? [result] : []
    }
    return { row, course }
  }

  const templates = [
    [
      '10 de sept. de 2026',
      'course-machine-learning',
      'MACHINE LEARNING_005D_OLS',
      'Añadido: dataset',
    ],
    [
      '21 de jul. de 2026',
      'course-english',
      'INTEGRATED ENGLISH PRACTICE_002D',
      'Nuevo curso disponible: INTEGRATED ENGLISH PRACTICE_002D',
    ],
    [
      '21 de jul. de 2026',
      'course-capstone',
      'CAPSTONE_002D',
      'Nuevo curso disponible: CAPSTONE_002D',
    ],
  ]
  const rows = Array.from({ length: 40 }, (_, index) => {
    const [dateText, courseId, courseText, detailText] =
      templates[index % templates.length]
    return makeRow(
      dateText,
      courseId,
      courseText,
      index < templates.length ? detailText : `Añadido: recurso ${index}`,
    )
  })
  const root = {
    title: 'Actividad',
    querySelectorAll(selector) {
      return selector.includes('[data-course-id]')
        ? rows.map(({ course }) => course)
        : rows.map(({ row }) => row)
    },
  }

  const payload = scanDocument(
    root,
    'https://campusvirtual.duoc.cl/ultra/stream',
    '2026-10-07T12:00:00.000Z',
  )
  assert.deepEqual(
    payload.courses.map((course) => course.name),
    [
      'MACHINE LEARNING_005D_OLS',
      'INTEGRATED ENGLISH PRACTICE_002D',
      'CAPSTONE_002D',
    ],
  )
  assert.deepEqual(
    payload.courses.map((course) => course.section),
    ['005D', '002D', '002D'],
  )
  assert.equal(payload.activities.length, 0)
})

// Las novedades conservan su fecha de publicación y siguen separadas de las tareas importables.
test('extrae las novedades visibles del flujo sin confundir publicación con vencimiento', () => {
  // El escenario imita una entrada visible con su título y fecha de publicación.
  const makeStreamRow = ({
    dateText,
    courseName,
    titleText,
    summaryText = '',
    href,
  }) => {
    const date = fakeElement({ text: dateText })
    const course = fakeElement({ text: courseName })
    const detail = fakeElement({ text: titleText })
    const summary = summaryText ? fakeElement({ text: summaryText }) : null
    const link = fakeElement({ attributes: { href }, matches: ['a[href]'] })
    const row = fakeElement({
      text: [dateText, courseName, titleText, summaryText]
        .filter(Boolean)
        .join('\n'),
      queryLists: {
        '[class*="date" i]': [date],
        '[class*="course-title" i]': [course],
        '[class*="activity-detail" i]': [detail],
        'a[href]': [link],
        ...(summary ? { p: [summary] } : {}),
      },
      closest: (_selector, element) => element,
    })
    return row
  }

  const rows = [
    makeStreamRow({
      dateText: '5 de oct. de 2026',
      courseName: 'CAPSTONE_002D',
      titleText: 'Segunda Evaluación Parcial (semana 9)',
      summaryText:
        'Hola a todos/as: Esta semana nos corresponde la segunda evaluación parcial de la asignatura.',
      href: '/ultra/courses/capstone/outline/edit/document/announcement-1',
    }),
    makeStreamRow({
      dateText: '5 de oct. de 2026',
      courseName: 'CAPSTONE_002D',
      titleText: 'Añadido: Fase 2 (20%) Informe avance Proyecto APT',
      href: '/ultra/courses/capstone/outline/assessment/task-1',
    }),
    makeStreamRow({
      dateText: '5 de oct. de 2026',
      courseName: 'CAPSTONE_002D',
      titleText: 'Añadido: Instrucciones Informe de Avance Proyecto APT',
      href: '/ultra/courses/capstone/outline/document/resource-1',
    }),
    makeStreamRow({
      dateText: '2 de oct. de 2026',
      courseName: 'INTEGRATED ENGLISH PRACTICE_002D',
      titleText: 'Añadido: Rubrica_Written Project.docx',
      href: '/ultra/courses/english/outline/document/resource-2',
    }),
    makeStreamRow({
      dateText: '2 de oct. de 2026',
      courseName: 'INTEGRATED ENGLISH PRACTICE_002D',
      titleText: 'Añadido: Written Project',
      summaryText: 'Direct access to your project — keep AI to a minimum',
      href: '/ultra/courses/english/outline/link/project-1',
    }),
  ]
  const root = { querySelectorAll: () => rows }

  const recent = collectRecentActivities(
    root,
    'https://campusvirtual.duoc.cl/ultra/stream',
  )

  assert.equal(recent.length, 5)
  assert.deepEqual(
    recent.map(({ title, courseName }) => ({ title, courseName })),
    [
      {
        title: 'Segunda Evaluación Parcial (semana 9)',
        courseName: 'CAPSTONE_002D',
      },
      {
        title: 'Añadido: Fase 2 (20%) Informe avance Proyecto APT',
        courseName: 'CAPSTONE_002D',
      },
      {
        title: 'Añadido: Instrucciones Informe de Avance Proyecto APT',
        courseName: 'CAPSTONE_002D',
      },
      {
        title: 'Añadido: Rubrica_Written Project.docx',
        courseName: 'INTEGRATED ENGLISH PRACTICE_002D',
      },
      {
        title: 'Añadido: Written Project',
        courseName: 'INTEGRATED ENGLISH PRACTICE_002D',
      },
    ],
  )
  assert.equal(
    recent[0].publishedAt,
    new Date(2026, 9, 5, 23, 59).toISOString(),
  )
  assert.equal(
    recent[0].description,
    'Hola a todos/as: Esta semana nos corresponde la segunda evaluación parcial de la asignatura.',
  )
  assert.equal(
    recent[0].sourceUrl,
    'https://campusvirtual.duoc.cl/ultra/courses/capstone/outline/edit/document/announcement-1',
  )
  assert.equal(recent[1].description, null)
})

// La lista de novedades corresponde al flujo, no a cualquier página con enlaces de cursos.
test('solo expone novedades recientes en la ruta del flujo de actividades', () => {
  const root = { querySelectorAll: () => [] }
  assert.deepEqual(
    collectRecentActivities(
      root,
      'https://campusvirtual.duoc.cl/ultra/courses',
    ),
    [],
  )
})

// Solo una entrega explícita permite importar una tarea desde el flujo de actividad.
test('acepta una tarea del flujo solo cuando contiene vencimiento explícito', () => {
  const date = fakeElement({ text: '15 de sept. de 2026' })
  const course = fakeElement({ text: 'CAPSTONE_002D' })
  const detail = fakeElement({
    text: 'Entrega: Informe final · Fecha de entrega: 15 de sept. de 2026',
  })
  const row = fakeElement({
    text: 'CAPSTONE_002D Entrega: Informe final Fecha de entrega: 15 de sept. de 2026',
    queries: {
      '[class*="course-title" i]': course,
      '[class*="activity-detail" i]': detail,
      '[class*="date" i]': date,
    },
    closest: (_selector, element) => element,
  })
  const root = { querySelectorAll: () => [row] }
  const activities = collectActivities(
    root,
    'https://campusvirtual.duoc.cl/ultra/stream',
  )
  assert.equal(activities.length, 1)
  assert.equal(activities[0].courseName, 'CAPSTONE_002D')
  assert.match(activities[0].title, /^Entrega:/u)
  assert.equal(new Date(activities[0].dueAt).getDate(), 15)
  assert.deepEqual(
    collectRecentActivities(root, 'https://campusvirtual.duoc.cl/ultra/stream'),
    [],
  )
})

// Variamos la etiqueta de entrega para comprobar qué fecha se interpreta como vencimiento.
function dueActivities(
  text,
  { page = 'stream', dueAttribute, dueElement } = {},
) {
  const course = fakeElement({ text: 'CAPSTONE_002D' })
  const title = fakeElement({ text: 'Entrega del proyecto' })
  const row = fakeElement({
    attributes: dueAttribute ? { 'data-due-date': dueAttribute } : {},
    text,
    queries: {
      '[class*="course-title" i]': course,
      '[class*="activity-detail" i]': title,
      ...(dueElement ? { '[class*="due-date" i]': dueElement } : {}),
    },
    closest: (_selector, element) => element,
  })
  return collectActivities(
    { querySelectorAll: () => [row] },
    `https://campusvirtual.duoc.cl/ultra/${page}`,
  )
}

// La etiqueta de entrega debe tomar su propia fecha aunque el anuncio muestre otra antes.
test('relaciona el vencimiento con su etiqueta aunque la publicación tenga otra fecha', () => {
  for (const page of ['stream', 'activity']) {
    const activities = dueActivities(
      'Publicado: 5 de octubre de 2026 CAPSTONE_002D Entrega del proyecto Vence: 10 de octubre de 2026 Actualizado: 7 de octubre de 2026',
      { page },
    )
    assert.equal(activities.length, 1)
    assert.equal(
      activities[0].dueAt,
      new Date(2026, 9, 10, 23, 59).toISOString(),
    )
  }
})

// Los formatos habituales de entrega deben conservar también su hora cuando se conoce.
test('acepta las etiquetas de entrega con fecha local, ISO y hora explícita', () => {
  const samples = [
    ['Vencimiento: 10/10/2026 18:30', new Date(2026, 9, 10, 18, 30)],
    [
      'Fecha de entrega: el sábado, 10 de octubre de 2026 a las 18:30',
      new Date(2026, 9, 10, 18, 30),
    ],
    ['Fecha límite: 10-10-2026', new Date(2026, 9, 10, 23, 59)],
    ['Due date: 2026-10-10T18:30:00-03:00', new Date('2026-10-10T21:30:00Z')],
  ]
  for (const [label, expected] of samples) {
    const activities = dueActivities(`Publicado: 01/10/2026. ${label}`)
    assert.equal(activities.length, 1, label)
    assert.equal(activities[0].dueAt, expected.toISOString(), label)
  }
})

// No rellenamos una entrega ausente con la fecha de publicación del mismo bloque.
test('no reemplaza un vencimiento ausente o inválido con la fecha de publicación', () => {
  for (const label of [
    'Vence: no disponible. Publicado: 5 de octubre de 2026',
    'Fecha de entrega: por confirmar. Actualizado: 5 de octubre de 2026',
    'Publicado: 5 de octubre de 2026. Vence: 31/02/2026',
    'Publicado: 5 de octubre de 2026. Vence: 10/10/2026 12:90',
  ]) {
    assert.deepEqual(dueActivities(label), [], label)
  }
})

// Los atributos estructurados de vencimiento tienen prioridad sobre otros textos con fechas.
test('prioriza la fecha estructurada de entrega y analiza el texto del campo correcto', () => {
  const text = 'Publicado: 5 de octubre de 2026. Vence: 10 de octubre de 2026'
  const fromAttribute = dueActivities(text, {
    dueAttribute: '2026-10-12T18:00:00-03:00',
  })
  assert.equal(fromAttribute[0].dueAt, '2026-10-12T21:00:00.000Z')
  const fromElement = dueActivities(text, { dueElement: fakeElement({ text }) })
  assert.equal(
    fromElement[0].dueAt,
    new Date(2026, 9, 10, 23, 59).toISOString(),
  )
})

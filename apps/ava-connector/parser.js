;(function initializeKoneaAvaParser(globalScope) {
  'use strict'

  // La captura se limita al campus. Los selectores cubren las variantes visibles de Blackboard Ultra.
  const CAMPUS_HOST = 'campusvirtual.duoc.cl'
  const COURSE_SELECTORS = [
    '[data-course-id]',
    '[data-course-name]',
    '[class*="course-title" i]',
    'a[href*="/ultra/courses/"]',
    'a[href*="listContent.jsp"][href*="course_id"]',
  ]
  // Dentro de una tarjeta priorizamos nombres y encabezados, no todo su contenido.
  const COURSE_NAME_SELECTORS = [
    '[data-course-name]',
    '[class*="course-title" i]',
    '[class*="course-name" i]',
    '[data-testid*="course-title" i]',
    '[data-testid*="course-name" i]',
    '.js-course-title-element',
    '[role="heading"]',
    'h1',
    'h2',
    'h3',
    'h4',
  ]
  const ACTIVITY_FEED_SELECTOR = [
    '[data-testid*="activity-stream" i]',
    '[id*="activity-stream" i]',
    '[class*="activity-stream" i]',
  ].join(',')
  // Buscamos tarjetas y fechas tanto en el flujo como en el calendario.
  const ACTIVITY_SELECTORS = [
    '[data-activity-id]',
    '[data-testid*="activity" i]',
    '[id*="activity-stream" i] li',
    '[id*="activity-stream" i] [role="listitem"]',
    '[class*="activity-stream" i] li',
    '[class*="activity-stream" i] [role="listitem"]',
    '[class*="activity-item" i]',
    '[class*="stream-item" i]',
    '[class*="stream-entry" i]',
    '[class*="calendar-item" i]',
    'time[datetime]',
  ]
  // Las novedades necesitan una búsqueda más amplia, pero siguen siendo solo información de lectura.
  const RECENT_ACTIVITY_SELECTORS = [
    ...ACTIVITY_SELECTORS,
    '[class*="activity" i] [class*="item" i]',
    '[class*="stream" i] [class*="item" i]',
    '[class*="timeline" i] [class*="item" i]',
    '[class*="date" i]',
    'a[href*="/ultra/courses/"]',
  ]
  const ACTIVITY_CONTAINER_SELECTOR = [
    '[data-activity-id]',
    '[data-testid*="activity-item" i]',
    '[class*="activity-item" i]',
    '[class*="stream-item" i]',
    '[class*="stream-entry" i]',
    '[class*="calendar-item" i]',
    '[role="listitem"]',
    'li',
    'article',
  ].join(',')
  const ACTIVITY_DETAIL_SELECTORS = [
    '[data-activity-title]',
    '[class*="activity-title" i]',
    '[class*="activity-detail" i]',
    '[class*="stream-detail" i]',
    '[class*="content-title" i]',
    '[class*="description" i]',
    'p',
  ]
  const TITLE_SELECTORS = [
    '[data-title]',
    '[class*="title" i]',
    'h1',
    'h2',
    'h3',
    'h4',
    'a[href]',
  ]

  // Unificamos espacios y caracteres para comparar lo que AVA muestra en pantalla.
  function cleanText(value, maximum = 300) {
    return String(value || '')
      .normalize('NFKC')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, maximum)
  }

  // La misma captura debe producir los mismos identificadores, aunque se importe otra vez.
  function stableId(prefix, value) {
    let hashA = 2166136261
    let hashB = 2246822507
    for (const character of String(value)) {
      const code = character.codePointAt(0) || 0
      hashA = Math.imul(hashA ^ code, 16777619)
      hashB = Math.imul(hashB ^ code, 3266489917)
    }
    return `${prefix}_${(hashA >>> 0).toString(36)}${(hashB >>> 0).toString(36)}`
  }

  // Conservamos enlaces del campus y quitamos credenciales, consultas y fragmentos de la captura.
  function safeCampusUrl(value, baseUrl) {
    try {
      const url = new URL(value || baseUrl, baseUrl)
      if (url.protocol !== 'https:' || url.hostname !== CAMPUS_HOST) return null
      url.username = ''
      url.password = ''
      url.search = ''
      url.hash = ''
      return url.toString()
    } catch {
      return null
    }
  }

  // Leemos las fechas visibles que usa AVA y rechazamos días que el calendario corregiría solo.
  function parseDate(value) {
    const text = cleanText(value, 500)
    if (!text) return null
    // Comprobamos la fecha ISO contra el calendario para no aceptar días inexistentes.
    if (/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/u.test(text)) {
      const isoDate = new Date(text)
      const [year, month, day] = text.slice(0, 10).split('-').map(Number)
      const calendarDate = new Date(Date.UTC(year, month - 1, day))
      if (
        !Number.isNaN(isoDate.getTime()) &&
        calendarDate.getUTCFullYear() === year &&
        calendarDate.getUTCMonth() === month - 1 &&
        calendarDate.getUTCDate() === day
      )
        return isoDate.toISOString()
      return null
    }

    // AVA también escribe los meses en español y puede omitir la hora.
    const spanishMonthMatch = text.match(
      /\b(\d{1,2})\s+de\s+([a-záéíóúüñ.]+)\s+(?:de\s+)?(\d{4})(?:,?\s+(?:a\s+las\s+)?(\d{1,2}):(\d{2}))?/iu,
    )
    if (spanishMonthMatch) {
      const months = new Map([
        ['ene', 0],
        ['enero', 0],
        ['feb', 1],
        ['febrero', 1],
        ['mar', 2],
        ['marzo', 2],
        ['abr', 3],
        ['abril', 3],
        ['may', 4],
        ['mayo', 4],
        ['jun', 5],
        ['junio', 5],
        ['jul', 6],
        ['julio', 6],
        ['ago', 7],
        ['agosto', 7],
        ['sep', 8],
        ['sept', 8],
        ['septiembre', 8],
        ['set', 8],
        ['setiembre', 8],
        ['oct', 9],
        ['octubre', 9],
        ['nov', 10],
        ['noviembre', 10],
        ['dic', 11],
        ['diciembre', 11],
      ])
      const monthName = spanishMonthMatch[2]
        .normalize('NFD')
        .replace(/[\u0300-\u036f.]/gu, '')
        .toLocaleLowerCase('es-CL')
      const month = months.get(monthName)
      if (month !== undefined) {
        const [, day, , year, hour = '23', minute = '59'] = spanishMonthMatch
        const parsed = new Date(
          Number(year),
          month,
          Number(day),
          Number(hour),
          Number(minute),
        )
        if (
          Number(hour) <= 23 &&
          Number(minute) <= 59 &&
          parsed.getFullYear() === Number(year) &&
          parsed.getMonth() === month &&
          parsed.getDate() === Number(day)
        ) {
          return parsed.toISOString()
        }
      }
    }

    // El formato día/mes/año se interpreta como fecha local y conserva la hora si aparece.
    const localMatch = text.match(
      /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:,?\s+(?:a\s+las\s+)?(\d{1,2}):(\d{2}))?/iu,
    )
    if (!localMatch) return null
    const [, day, month, year, hour = '23', minute = '59'] = localMatch
    const parsed = new Date(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
    )
    if (
      Number(hour) > 23 ||
      Number(minute) > 59 ||
      parsed.getFullYear() !== Number(year) ||
      parsed.getMonth() !== Number(month) - 1 ||
      parsed.getDate() !== Number(day)
    ) {
      return null
    }
    return parsed.toISOString()
  }

  // Código, sección y semestre salen del texto visible; lo que no aparezca queda vacío.
  function courseDetailsFromText(value) {
    const text = cleanText(value, 600)
    const codeMatch = text.match(
      /(?:c[oó]digo|sigla)\s*[:#-]?\s*([A-ZÁÉÍÓÚÑ]{2,10}[- ]?\d{2,6})/iu,
    )
    const sectionMatch =
      text.match(/secci[oó]n\s*[:#-]?\s*([A-Z0-9-]{2,20})/iu) ||
      text.match(/(?:^|[_\s-])(\d{3}[A-Z])(?:[_\s-]|$)/iu)
    const termMatch = text.match(
      /((?:primer|segundo)\s+semestre\s+\d{4}|\d{4}[-/]\d)/iu,
    )
    return {
      code: codeMatch ? cleanText(codeMatch[1], 80) : null,
      section: sectionMatch ? cleanText(sectionMatch[1], 80) : null,
      term: termMatch ? cleanText(termMatch[1], 100) : null,
    }
  }

  // Los elementos ocultos no forman parte de lo que el alumno decidió capturar.
  function isVisible(element) {
    if (
      !element ||
      element.hidden ||
      element.getAttribute?.('aria-hidden') === 'true'
    ) {
      return false
    }
    const style = globalScope.getComputedStyle?.(element)
    if (style && (style.display === 'none' || style.visibility === 'hidden')) {
      return false
    }
    if (typeof element.getClientRects === 'function') {
      const rectangles = element.getClientRects()
      if (rectangles.length === 0 && element !== globalScope.document?.body) {
        return false
      }
    }
    return true
  }

  // Buscamos el primer texto útil entre varias estructuras posibles de Blackboard.
  function firstText(element, selectors, maximum = 300) {
    for (const selector of selectors) {
      const candidate = element.matches?.(selector)
        ? element
        : element.querySelector?.(selector)
      const value = cleanText(
        candidate?.getAttribute?.('data-title') ||
          candidate?.getAttribute?.('aria-label') ||
          candidate?.textContent,
        maximum,
      )
      if (value) return value
    }
    return ''
  }

  // Un mismo elemento puede coincidir con varios selectores; lo devolvemos solo una vez.
  function matchingElements(element, selectors) {
    const matches = []
    const seen = new Set()
    for (const selector of selectors) {
      const candidates = []
      if (element.matches?.(selector)) candidates.push(element)
      if (typeof element.querySelectorAll === 'function') {
        candidates.push(...element.querySelectorAll(selector))
      } else {
        const candidate = element.querySelector?.(selector)
        if (candidate) candidates.push(candidate)
      }
      for (const candidate of candidates) {
        if (!candidate || seen.has(candidate)) continue
        seen.add(candidate)
        matches.push(candidate)
      }
    }
    return matches
  }

  // Preferimos el título o nombre accesible antes de recurrir a todo el texto del bloque.
  function elementText(element, maximum = 300) {
    return cleanText(
      element?.getAttribute?.('data-title') ||
        element?.getAttribute?.('aria-label') ||
        element?.textContent,
      maximum,
    )
  }

  // Separamos el nombre de la materia de profesores, estados y otros metadatos de la tarjeta.
  function courseTitleFromText(value) {
    const rawText = String(value || '').normalize('NFKC')
    const lines = rawText
      .split(/[\r\n]+/u)
      .map((line) => cleanText(line, 300))
      .filter(Boolean)
    if (!lines.length) return ''

    // La sección ayuda a reconocer el nombre académico frente a los metadatos de la tarjeta.
    const sectionPattern =
      /(?:^|[_\s-])\d{3}[A-Z](?:_[A-Z0-9]{2,12})*(?:$|\s)/iu
    const metadataPattern =
      /^(?:20\d{2}[_/-]\d\b|abierto\b|cerrado\b|privado\b|tiene\s+excepciones\b|m(?:a|á)s\s+informaci(?:o|ó)n\b)/iu
    const semanticLine =
      lines.length > 1
        ? lines.find(
            (line) => sectionPattern.test(line) && !metadataPattern.test(line),
          )
        : null
    const text = cleanText(
      semanticLine ||
        (lines.length > 1 && !metadataPattern.test(lines[0])
          ? lines[0]
          : rawText),
      1_000,
    )
    let cutoff = text.length
    for (const marker of [
      /\s+20\d{2}[_/-]\d(?:[_\s-][A-Z0-9]+){2,}\b/iu,
      /\s+(?:abierto|cerrado|privado)(?:\s+(?:abierto|cerrado|privado))?\b/iu,
      /\s+tiene\s+excepciones\b/iu,
      /\s+m(?:a|á)s\s+informaci(?:o|ó)n\b/iu,
    ]) {
      const match = marker.exec(text)
      if (match && match.index < cutoff) cutoff = match.index
    }
    return cleanText(text.slice(0, cutoff), 300)
  }

  // Probamos los títulos de la tarjeta antes de usar un nombre más general del contenedor.
  function courseNameFromElement(element) {
    const dataName = courseTitleFromText(
      element?.getAttribute?.('data-course-name'),
    )
    if (dataName) return dataName

    const candidates = []
    const seen = new Set()
    // Acumulamos nombres distintos para elegir después el que mejor identifica la materia.
    const addCandidate = (candidate) => {
      const name = courseTitleFromText(
        candidate?.getAttribute?.('data-course-name') ||
          candidate?.getAttribute?.('data-title') ||
          candidate?.getAttribute?.('aria-label') ||
          candidate?.innerText ||
          candidate?.textContent,
      )
      const normalized = name.toLocaleLowerCase('es-CL')
      if (!name || seen.has(normalized)) return
      seen.add(normalized)
      candidates.push(name)
    }

    addCandidate(element)
    for (const candidate of matchingElements(element, COURSE_NAME_SELECTORS)) {
      addCandidate(candidate)
    }

    const sectionPattern = /(?:^|[_\s-])\d{3}[A-Z](?:_[A-Z0-9]{2,12})*$/iu
    return (
      candidates.find((name) => sectionPattern.test(name)) ||
      candidates.sort((left, right) => left.length - right.length)[0] ||
      ''
    )
  }

  // La fecha o el enlace pueden estar dentro de una tarjeta; subimos hasta su entrada completa.
  function nearestContainer(element) {
    return (
      element.closest?.(ACTIVITY_CONTAINER_SELECTOR) ||
      element.parentElement ||
      element
    )
  }

  // Buscamos una sola fila del flujo, evitando agrupar varias publicaciones como una actividad.
  function streamContainer(element) {
    const semanticContainer = element?.closest?.(ACTIVITY_CONTAINER_SELECTOR)
    if (semanticContainer) return semanticContainer

    // Algunas versiones de Ultra usan divs sin una clase de tarjeta reconocible.
    // Subimos pocos niveles y buscamos el contenedor más pequeño que reúna
    // una fecha visible y el texto de una sola entrada.
    let ancestor = element?.parentElement
    for (let depth = 0; ancestor && depth < 7; depth += 1) {
      const text = cleanText(ancestor.innerText || ancestor.textContent, 2_000)
      if (parseDate(text) && text.length >= 12) return ancestor
      ancestor = ancestor.parentElement
    }
    return element
  }

  // Usamos los atributos y encabezados de la tarjeta para encontrar su asignatura.
  function explicitCourseName(container) {
    const dataName = courseTitleFromText(
      container.getAttribute?.('data-course-name'),
    )
    if (dataName) return dataName
    for (const element of matchingElements(container, COURSE_NAME_SELECTORS)) {
      const name = courseNameFromElement(element)
      if (name) return name
    }
    return ''
  }

  // Primero buscamos entrega; una etiqueta de vencimiento inválida no se reemplaza por otra fecha.
  function activityDate(container) {
    const dueDate = explicitDueDate(container)
    if (dueDate) return dueDate
    if (hasDueDateLabel(container.textContent)) return null
    const attributeDate = container.getAttribute?.('data-date')
    const parsedAttribute = parseDate(attributeDate)
    if (parsedAttribute) return parsedAttribute

    const datedElements = matchingElements(container, [
      'time[datetime]',
      '[datetime]',
      '[class*="date" i]',
      '[class*="time" i]',
    ])
    for (const element of datedElements) {
      const parsed = parseDate(
        element.getAttribute?.('datetime') || element.textContent,
      )
      if (parsed) return parsed
    }
    return parseDate(container.textContent)
  }

  // Estas etiquetas distinguen una entrega real de la fecha de publicación del anuncio.
  const dueDateLabelPattern =
    /\b(?:vence(?:rá)?|vencimiento|fecha\s+(?:de\s+entrega|l[ií]mite)|entregar\s+(?:antes(?:\s+del?)?|hasta)|due(?!\s+to\b)(?:\s+(?:date|on))?|deadline)\b\s*[:–-]?\s*/giu

  // La presencia de una etiqueta de entrega cambia cómo interpretamos las fechas del bloque.
  function hasDueDateLabel(value) {
    return new RegExp(dueDateLabelPattern.source, 'iu').test(
      String(value || ''),
    )
  }

  // La fecha debe estar junto a su etiqueta de entrega, no en cualquier parte del anuncio.
  function labeledDueDate(value) {
    const text = cleanText(value, 1_000)
    for (const label of text.matchAll(dueDateLabelPattern)) {
      const afterLabel = text.slice(label.index + label[0].length)
      // La fecha debe seguir a su etiqueta. Buscar en toda la entrada podría tomar
      // la fecha de publicación u otra fecha después de un texto como
      // "Vence: no disponible".
      const dateText = afterLabel.match(
        /^(?:el\s+)?(?:(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)[,\s]+)?((?:\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{1,2}\s+de\s+[a-záéíóúüñ.]+\s+(?:de\s+)?\d{4})(?:,?\s+(?:a\s+las\s+)?\d{1,2}:\d{2})?)/iu,
      )?.[1]
      const parsed = parseDate(dateText)
      if (parsed) return parsed
    }
    return null
  }

  // Los campos estructurados de vencimiento tienen prioridad sobre el texto general.
  function explicitDueDate(container) {
    const attributeDate = container.getAttribute?.('data-due-date')
    const parsedAttribute = parseDate(attributeDate)
    if (parsedAttribute) return parsedAttribute

    for (const element of matchingElements(container, [
      '[data-due-date]',
      '[data-testid*="due" i]',
      '[class*="due-date" i]',
      '[class*="dueDate" i]',
      '[class*="fecha-entrega" i]',
    ])) {
      const attribute =
        element.getAttribute?.('data-due-date') ||
        element.getAttribute?.('datetime')
      const parsed = attribute
        ? parseDate(attribute)
        : hasDueDateLabel(element.textContent)
          ? labeledDueDate(element.textContent)
          : parseDate(element.textContent)
      if (parsed) return parsed
    }

    return labeledDueDate(container.textContent)
  }

  // Conservamos las líneas para distinguir el título, la asignatura y la descripción.
  function visibleLines(element) {
    return String(element?.innerText || element?.textContent || '')
      .normalize('NFKC')
      .split(/[\r\n]+/u)
      .map((line) => cleanText(line, 1_000))
      .filter(Boolean)
  }

  // Quitamos títulos del menú, fechas sueltas y repeticiones que no describen la actividad.
  function meaningfulActivityLines(container, courseName) {
    const ignored = new Set(
      [courseName, 'Reciente', 'Hoy', 'Actividad', 'Flujo de actividades']
        .filter(Boolean)
        .map((value) => cleanText(value).toLocaleLowerCase('es-CL')),
    )
    const seen = new Set()
    return visibleLines(container).filter((line) => {
      const normalized = line.toLocaleLowerCase('es-CL')
      if (
        ignored.has(normalized) ||
        isOnlyDate(line) ||
        /^(?:mostrar todo|filtrar)$/iu.test(line) ||
        seen.has(normalized)
      ) {
        return false
      }
      seen.add(normalized)
      return true
    })
  }

  // En el flujo buscamos también el sufijo de sección, habitual en los nombres de los cursos.
  function streamCourseName(container) {
    const semanticName = explicitCourseName(container)
    const sectionPattern =
      /(?:^|[_\s-])\d{3}[A-Z](?:_[A-Z0-9]{2,12})*(?:$|\s)/iu
    if (semanticName && sectionPattern.test(semanticName)) return semanticName

    const visibleName = visibleLines(container).find((line) =>
      sectionPattern.test(line),
    )
    return visibleName ? courseTitleFromText(visibleName) : semanticName
  }

  // Extraemos un título breve y una descripción sin repetir la materia ni la fecha.
  function recentActivityContent(container, courseName) {
    const lines = meaningfulActivityLines(container, courseName)
    const detailCandidates = []
    const seen = new Set()
    for (const element of matchingElements(container, [
      '[data-activity-title]',
      '[class*="activity-title" i]',
      '[class*="activity-detail" i]',
      '[class*="stream-detail" i]',
      '[class*="content-title" i]',
      '[class*="item-title" i]',
      '[class*="name" i]',
      'h1',
      'h2',
      'h3',
      'h4',
      'a[href]',
    ])) {
      for (const line of visibleLines(element)) {
        const normalized = line.toLocaleLowerCase('es-CL')
        if (
          line.length < 2 ||
          line === courseName ||
          isOnlyDate(line) ||
          /^(?:reciente|hoy|actividad)$/iu.test(line) ||
          seen.has(normalized)
        ) {
          continue
        }
        seen.add(normalized)
        detailCandidates.push(line)
      }
    }

    const candidates = [...detailCandidates, ...lines]
    const title =
      candidates.find((line) =>
        /^(?:añadido|agregado|actualizado|publicado|nuevo curso disponible|vence|fecha de entrega|entrega)\s*:/iu.test(
          line,
        ),
      ) ||
      candidates.find(
        (line) =>
          line !== courseName &&
          !/^(?:hola(?:\s+a\s+todos(?:\/as)?)?|estimados(?:\/as)?)[,:!]?$/iu.test(
            line,
          ),
      ) ||
      ''

    const descriptionElements = matchingElements(container, [
      '[class*="description" i]',
      '[class*="summary" i]',
      '[class*="snippet" i]',
      'p',
    ])
    const descriptions = descriptionElements
      .flatMap((element) => visibleLines(element))
      .filter(
        (line) =>
          line !== title &&
          line !== courseName &&
          !isOnlyDate(line) &&
          line.length > 2,
      )
    const fallbackDescription = lines.filter(
      (line) => line !== title && line !== courseName && line.length > 2,
    )
    const description = cleanText(
      (descriptions.length ? descriptions : fallbackDescription).join(' '),
      1_000,
    )

    return {
      title: cleanText(title, 160),
      description: description && description !== title ? description : null,
    }
  }

  // Preferimos el enlace al contenido concreto antes que el acceso general al curso.
  function activitySourceUrl(container, pageUrl) {
    const links = matchingElements(container, ['a[href]'])
    const preferred =
      links.find((link) => {
        const href = cleanText(link.getAttribute?.('href'), 2_000)
        return href && !/^\/ultra\/courses\/[^/]+\/?$/iu.test(href)
      }) || links[0]
    const href = preferred?.getAttribute?.('href')
    return href ? safeCampusUrl(href, pageUrl) : null
  }

  // Las novedades del flujo son informativas y se mantienen separadas de las tareas con entrega.
  function collectRecentActivities(documentRoot, pageUrl) {
    const parsedPageUrl = new URL(pageUrl)
    if (!parsedPageUrl.pathname.startsWith('/ultra/stream')) return []

    const rawCandidates = documentRoot.querySelectorAll(
      RECENT_ACTIVITY_SELECTORS.join(','),
    )
    const containers = []
    const seenContainers = new Set()
    for (const element of rawCandidates) {
      const container = streamContainer(element)
      if (
        !container ||
        seenContainers.has(container) ||
        !isVisible(container)
      ) {
        continue
      }
      seenContainers.add(container)
      containers.push(container)
    }

    const byId = new Map()
    for (const container of containers) {
      // Una fila con entrega explícita pertenece a las tareas importables;
      // no la repetimos en la lista informativa de novedades.
      if (explicitDueDate(container)) continue
      const publishedAt = activityDate(container)
      if (!publishedAt) continue
      const courseName = streamCourseName(container)
      if (!courseName) continue
      const { title, description } = recentActivityContent(
        container,
        courseName,
      )
      if (title.length < 2) continue
      const sourceUrl = activitySourceUrl(container, pageUrl)
      const nativeId = cleanText(
        container.getAttribute?.('data-activity-id') ||
          container.getAttribute?.('data-content-id') ||
          container.getAttribute?.('data-id'),
        100,
      )
      const clientId = stableId(
        'recent',
        nativeId ||
          `${title}\0${courseName}\0${publishedAt}\0${sourceUrl || ''}`,
      )
      if (byId.has(clientId)) continue
      byId.set(clientId, {
        clientId,
        title,
        description,
        courseName,
        publishedAt,
        sourceUrl,
      })
      if (byId.size >= 250) break
    }
    return [...byId.values()]
  }

  // Una fecha aislada sirve como metadato, pero no como título de una actividad.
  function isOnlyDate(value) {
    const text = cleanText(value, 200)
    if (!text || !parseDate(text)) return false
    return (
      /^\d{1,2}[/-]\d{1,2}[/-]\d{4}(?:\s+\d{1,2}:\d{2})?$/u.test(text) ||
      /^\d{1,2}\s+de\s+[a-záéíóúüñ.]+\s+(?:de\s+)?\d{4}(?:\s+\d{1,2}:\d{2})?$/iu.test(
        text,
      )
    )
  }

  // Elegimos un título de contenido que no sea solo la fecha o el nombre de la materia.
  function activityTitle(container, courseName) {
    const validTitles = []
    const seen = new Set()
    // Probamos los selectores del título sin agregar otra vez el mismo texto.
    const addCandidates = (selectors) => {
      for (const element of matchingElements(container, selectors)) {
        const title = elementText(element, 160)
        const normalized = title.toLocaleLowerCase('es-CL')
        if (
          title.length < 2 ||
          title === courseName ||
          isOnlyDate(title) ||
          /^(actividad|activity|hoy|reciente)$/iu.test(title) ||
          seen.has(normalized)
        ) {
          continue
        }
        seen.add(normalized)
        validTitles.push(title)
      }
    }

    addCandidates(ACTIVITY_DETAIL_SELECTORS)
    addCandidates(TITLE_SELECTORS)
    return (
      validTitles.find((title) =>
        /^(añadido|agregado|actualizado|publicado|nuevo curso disponible|vence|fecha de entrega|entrega)\b/iu.test(
          title,
        ),
      ) ||
      validTitles[0] ||
      ''
    )
  }

  // Si AVA ofrece un identificador propio, lo usamos para unir tarjetas repetidas del mismo curso.
  function nativeCourseId(element, container) {
    const attributeId = cleanText(
      element.getAttribute?.('data-course-id') ||
        container.getAttribute?.('data-course-id'),
      100,
    )
    if (attributeId) return attributeId

    const link = element.matches?.('a[href]')
      ? element
      : element.querySelector?.('a[href*="/ultra/courses/"]') ||
        container.querySelector?.('a[href*="/ultra/courses/"]')
    const href = cleanText(link?.getAttribute?.('href'), 2_000)
    const idMatch = href.match(/\/ultra\/courses\/([^/?#]+)/iu)
    return idMatch ? cleanText(idMatch[1], 100) : ''
  }

  // Reunimos materias visibles y evitamos duplicarlas cuando coinciden varios selectores.
  function collectCourses(documentRoot) {
    const candidates = documentRoot.querySelectorAll(COURSE_SELECTORS.join(','))
    const byIdentity = new Map()
    const fallbackNames = new Set()
    for (const element of candidates) {
      if (!isVisible(element)) continue
      const insideActivityFeed = Boolean(
        element.closest?.(ACTIVITY_FEED_SELECTOR),
      )
      if (
        insideActivityFeed &&
        !element.matches?.(COURSE_NAME_SELECTORS.join(','))
      ) {
        continue
      }
      const container =
        element.closest?.('article, li, [role="listitem"]') || element
      const name = courseNameFromElement(element)
      if (name.length < 2 || /^(cursos?|course content)$/iu.test(name)) continue
      const normalizedName = name.toLocaleLowerCase('es-CL')
      const details = courseDetailsFromText(container.textContent)
      const nativeId = nativeCourseId(element, container)
      const identity = nativeId ? `id:${nativeId}` : `name:${normalizedName}`
      if (byIdentity.has(identity)) continue
      if (!nativeId && fallbackNames.has(normalizedName)) continue
      fallbackNames.add(normalizedName)
      byIdentity.set(identity, {
        clientId: stableId('course', nativeId || normalizedName),
        name,
        ...details,
      })
      if (byIdentity.size >= 100) break
    }
    return [...byIdentity.values()]
  }

  // Solo preparamos tareas con una fecha utilizable; en el flujo exigimos entrega explícita.
  function collectActivities(documentRoot, pageUrl) {
    const candidates = documentRoot.querySelectorAll(
      ACTIVITY_SELECTORS.join(','),
    )
    const byId = new Map()
    const isActivityStream = new URL(pageUrl).pathname.startsWith(
      '/ultra/stream',
    )
    for (const rawElement of candidates) {
      const container = nearestContainer(rawElement)
      if (!isVisible(container)) continue
      const dueAt = isActivityStream
        ? explicitDueDate(container)
        : activityDate(container)
      if (!dueAt) continue
      const courseName = explicitCourseName(container)
      const title = activityTitle(container, courseName)
      if (title.length < 2) continue
      const description = cleanText(
        firstText(container, ['[class*="description" i]', 'p'], 1_000),
        1_000,
      )
      const link = container.matches?.('a[href]')
        ? container
        : container.querySelector?.('a[href]')
      const sourceUrl = safeCampusUrl(link?.getAttribute?.('href'), pageUrl)
      const nativeId = cleanText(
        container.getAttribute?.('data-activity-id') ||
          container.getAttribute?.('data-content-id') ||
          container.getAttribute?.('data-id'),
        100,
      )
      const clientId = stableId(
        'activity',
        nativeId || `${title}\0${courseName}\0${dueAt}\0${sourceUrl || ''}`,
      )
      if (byId.has(clientId)) continue
      byId.set(clientId, {
        clientId,
        title,
        description:
          description && description !== title && description !== courseName
            ? description
            : null,
        courseName: courseName || null,
        dueAt,
        sourceUrl,
      })
      if (byId.size >= 250) break
    }
    return [...byId.values()]
  }

  // Una tarea puede mencionar una materia que no tenga tarjeta visible en esta página.
  function coursesFromActivities(courses, activities) {
    const byName = new Map(
      courses.map((course) => [course.name.toLocaleLowerCase('es-CL'), course]),
    )
    for (const activity of activities) {
      const name = cleanText(activity.courseName, 300)
      const normalizedName = name.toLocaleLowerCase('es-CL')
      if (!name || byName.has(normalizedName) || byName.size >= 100) continue
      byName.set(normalizedName, {
        clientId: stableId('course', normalizedName),
        name,
        ...courseDetailsFromText(name),
      })
    }
    return [...byName.values()]
  }

  // La captura reúne únicamente lo leído en esta página; no consulta APIs ni sesiones de AVA.
  function scanDocument(
    documentRoot,
    pageUrl,
    capturedAt = new Date().toISOString(),
  ) {
    const safePageUrl = safeCampusUrl(pageUrl, pageUrl)
    if (!safePageUrl)
      throw new Error('Esta página no pertenece al Campus Virtual de Duoc UC.')
    const activities = collectActivities(documentRoot, safePageUrl)
    const recentActivities = collectRecentActivities(documentRoot, safePageUrl)
    const courses = coursesFromActivities(
      collectCourses(documentRoot),
      activities,
    )
    return {
      version: 1,
      source: {
        pageUrl: safePageUrl,
        pageTitle: cleanText(documentRoot.title || 'Campus Virtual', 300),
        capturedAt,
      },
      courses,
      activities,
      recentActivities,
    }
  }

  const api = {
    cleanText,
    stableId,
    safeCampusUrl,
    parseDate,
    courseDetailsFromText,
    courseTitleFromText,
    courseNameFromElement,
    collectCourses,
    collectActivities,
    collectRecentActivities,
    scanDocument,
  }
  globalScope.KoneaAvaParser = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})(typeof globalThis !== 'undefined' ? globalThis : this)

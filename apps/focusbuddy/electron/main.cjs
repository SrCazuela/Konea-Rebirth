const {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  protocol,
  screen,
  session,
  systemPreferences,
  Tray,
} = require('electron')
const {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} = require('node:fs')
const path = require('node:path')
const {
  channelDataPaths,
  resolveRuntimeChannel,
} = require('./release-channel.cjs')
const { createDesktopApiClient } = require('./desktop-api.cjs')
const {
  DEFAULT_PREFERENCES,
  mergePreferences,
  normalizePreferences,
  resolveMotionPolicy,
} = require('./preferences.cjs')
const {
  DEFAULT_SESSION_STATE,
  normalizeSessionState,
} = require('./session-state.cjs')
const { createWebPreferences } = require('./window-options.cjs')
const { createCompanionDrop } = require('./companion-drop.cjs')
const {
  UI_SCHEME_REGISTRATION,
  uiPageUrl,
  isTrustedUiPageUrl,
  registerUiProtocolForSession,
} = require('./ui-protocol.cjs')

// El protocolo interno se declara antes de crear sesiones o ventanas de Electron.
protocol.registerSchemesAsPrivileged([UI_SCHEME_REGISTRATION])

// Los tamaños de ventana y compañero se mantienen dentro de las variantes previstas por la interfaz.
const NORMAL_MINIMUM_SIZE = [980, 680]
const COMPACT_SIZE = { width: 460, height: 720 }
const COMPACT_MINIMUM_SIZE = [390, 560]
const COMPANION_SIZES = {
  small: { width: 180, height: 235 },
  medium: { width: 230, height: 290 },
  large: { width: 290, height: 350 },
}

// El proceso principal es dueño de ventanas, sesión, bandeja y preferencias del dispositivo.
let mainWindow = null
let companionWindow = null
let tray = null
let apiBaseUrl = null
let desktopApi = null
let isQuitting = false
let normalWindowBounds = null
let preferences = { ...DEFAULT_PREFERENCES }
let sessionState = { ...DEFAULT_SESSION_STATE }
let companionMoveTimer = null
let companionDrop = null
let companionDropHasPlayed = false
let companionDropIgnoreMovesUntil = 0
const notifiedSessions = new Set()

// Resolvemos el canal antes del bloqueo de instancia para separar los perfiles Local y Oficial.
let releaseContext
let startupError
try {
  let packagedConfigSource
  let packagedMetadata
  // Un paquete necesita su configuración y metadatos incorporados; el entorno no decide su API.
  if (app.isPackaged) {
    try {
      packagedConfigSource = readFileSync(
        path.join(process.resourcesPath, 'focusbuddy.config.json'),
        'utf8',
      )
      packagedMetadata = JSON.parse(
        readFileSync(path.join(__dirname, '../package.json'), 'utf8'),
      ).focusbuddyRelease
    } catch {
      throw new Error(
        'El instalador no contiene una configuración verificable de FocusBuddy.',
      )
    }
  }
  releaseContext = resolveRuntimeChannel({
    isPackaged: app.isPackaged,
    packagedConfigSource,
    packagedMetadata,
    commandLineValue: process.argv
      .find((argument) => argument.startsWith('--api-url='))
      ?.slice(10),
    environmentValue: process.env.FOCUSBUDDY_API_URL,
  })
  apiBaseUrl = releaseContext.apiBaseUrl
  app.setName(releaseContext.productName)
  const dataPaths = channelDataPaths(
    releaseContext,
    app.getPath('appData'),
    !app.isPackaged ? process.env.FOCUSBUDDY_DATA_DIR : undefined,
  )
  mkdirSync(dataPaths.sessionData, { recursive: true })
  // Se define antes del lock para que Local y Oficial no compartan una sesión.
  app.setPath('userData', dataPaths.userData)
  app.setPath('sessionData', dataPaths.sessionData)
} catch (error) {
  startupError = error
}

// Los ajustes de cada canal se guardan dentro de su propio perfil de Electron.
function preferencesPath() {
  return path.join(app.getPath('userData'), 'desktop-preferences.json')
}

// Un archivo ausente o dañado recupera valores seguros para que el cliente pueda abrirse.
function readPreferences() {
  try {
    return normalizePreferences(
      JSON.parse(readFileSync(preferencesPath(), 'utf8')),
    )
  } catch {
    return { ...DEFAULT_PREFERENCES }
  }
}

// Escribimos primero un archivo temporal para no dejar preferencias incompletas si falla el guardado.
function persistPreferences() {
  const target = preferencesPath()
  const temporary = `${target}.tmp`
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(temporary, `${JSON.stringify(preferences, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  renameSync(temporary, target)
}

// La vista puede identificar el entorno y la versión sin recibir credenciales de conexión.
function connectionInfo() {
  const endpoint = new URL(apiBaseUrl)
  return {
    apiBaseUrl,
    url: apiBaseUrl,
    server: endpoint.host,
    environment: releaseContext.label,
    channel: releaseContext.channel,
    isPackaged: app.isPackaged,
    version: app.getVersion(),
  }
}

// Comprobamos la ventana emisora y su página interna exacta antes de aceptar un mensaje IPC.
function isWindowSender(event, window) {
  return Boolean(
    event?.sender?.id &&
    window &&
    !window.isDestroyed() &&
    window.webContents.id === event.sender.id &&
    isTrustedUiPageUrl(
      event.senderFrame?.url ?? window.webContents.getURL(),
      window === mainWindow ? 'desktop' : 'companion',
    ),
  )
}

// No enviamos eventos a una ventana cerrada ni a una página que todavía está cargando.
function sendToCompanion(channel, value) {
  if (!companionWindow || companionWindow.isDestroyed()) return
  if (companionWindow.webContents.isLoading()) return
  companionWindow.webContents.send(channel, value)
}

// La ventana principal y el compañero reciben los mismos ajustes locales normalizados.
function broadcastPreferences() {
  for (const window of [mainWindow, companionWindow]) {
    if (!window || window.isDestroyed() || window.webContents.isLoading())
      continue
    window.webContents.send('focusbuddy:preferences-changed', preferences)
  }
}

// Reutilizamos la ventana existente y la restauramos si estaba minimizada.
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// La vista compacta se calcula dentro del área utilizable del monitor de la ventana principal.
function compactBounds() {
  const currentDisplay = screen.getDisplayMatching(
    mainWindow?.getBounds() ?? screen.getPrimaryDisplay().workArea,
  )
  const { workArea } = currentDisplay
  const width = Math.min(COMPACT_SIZE.width, workArea.width)
  const height = Math.min(COMPACT_SIZE.height, workArea.height)
  return {
    width,
    height,
    x: workArea.x + workArea.width - width,
    y: workArea.y + Math.max(0, Math.round((workArea.height - height) / 2)),
  }
}

// Guardamos el tamaño normal para recuperarlo al salir del modo compacto.
function applyCompactMode() {
  if (!mainWindow || mainWindow.isDestroyed()) return

  if (preferences.compactMode) {
    if (!normalWindowBounds) normalWindowBounds = mainWindow.getBounds()
    mainWindow.setMinimumSize(...COMPACT_MINIMUM_SIZE)
    mainWindow.setBounds(compactBounds(), true)
    mainWindow.setTitle(`${releaseContext.productName} · Mini`)
    return
  }

  mainWindow.setMinimumSize(...NORMAL_MINIMUM_SIZE)
  if (normalWindowBounds) {
    mainWindow.setBounds(normalWindowBounds, true)
    normalWindowBounds = null
  } else if (
    mainWindow.getBounds().width < NORMAL_MINIMUM_SIZE[0] ||
    mainWindow.getBounds().height < NORMAL_MINIMUM_SIZE[1]
  ) {
    mainWindow.setSize(1360, 880, true)
  }
  mainWindow.setTitle(releaseContext.productName)
}

// El tamaño visible del compañero sale de las tres opciones permitidas.
function companionSize() {
  return COMPANION_SIZES[preferences.companionScale] ?? COMPANION_SIZES.medium
}

// Respetamos la posición guardada y la limitamos al monitor para no perder la ventana.
function companionBounds() {
  const size = companionSize()
  const display = preferences.companionPosition
    ? screen.getDisplayNearestPoint(preferences.companionPosition)
    : screen.getPrimaryDisplay()
  const { workArea } = display
  const fallback = {
    x: workArea.x + workArea.width - size.width - 20,
    y: workArea.y + workArea.height - size.height - 20,
  }
  const requested = preferences.companionPosition ?? fallback
  return {
    ...size,
    x: Math.max(
      workArea.x,
      Math.min(requested.x, workArea.x + workArea.width - size.width),
    ),
    y: Math.max(
      workArea.y,
      Math.min(requested.y, workArea.y + workArea.height - size.height),
    ),
  }
}

// Aplicamos tamaño, prioridad y visibilidad después de detener cualquier caída en curso.
function applyCompanionPreferences() {
  if (!companionWindow || companionWindow.isDestroyed()) return
  // Antes de cambiar tamaño, posición, visibilidad o accesibilidad,
  // dejamos la ventana asentada y sin una caída pendiente.
  companionDrop?.cancel()
  companionWindow.setAlwaysOnTop(
    preferences.companionAlwaysOnTop,
    preferences.companionAlwaysOnTop ? 'floating' : 'normal',
  )
  companionWindow.setBounds(companionBounds(), true)
  companionWindow.setVisibleOnAllWorkspaces(preferences.companionAlwaysOnTop, {
    visibleOnFullScreen: false,
  })
  if (preferences.companionEnabled) companionWindow.showInactive()
  else companionWindow.hide()
}

// La caída solo corresponde al chibi visible y respeta la preferencia de movimiento del sistema.
function companionDropAllowed() {
  let systemReduced = true
  try {
    systemReduced =
      systemPreferences.getAnimationSettings().prefersReducedMotion
  } catch {
    // Si Windows no informa su preferencia, reducimos el movimiento salvo
    // que el usuario haya elegido expresamente la animación completa.
  }
  return (
    !isQuitting &&
    preferences.companionEnabled &&
    preferences.companionCharacter === 'chibi' &&
    !resolveMotionPolicy(preferences, systemReduced)
  )
}

// La bandeja resume el bloque activo, pausado o terminado sin abrir la ventana.
function statusLabel() {
  if (sessionState.status === 'active')
    return `En curso · ${sessionState.timerLabel}`
  if (sessionState.status === 'paused')
    return `En pausa · ${sessionState.timerLabel}`
  if (sessionState.status === 'completed') return 'Bloque completado'
  if (sessionState.status === 'offline') return 'Sin conexión con Konea'
  return 'Listo para estudiar'
}

// El instalador y el desarrollo resuelven el mismo icono desde ubicaciones distintas.
function iconPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'focusbuddy-icon.png')
    : path.join(__dirname, '../build/icon.png')
}

// La bandeja permite recuperar las ventanas y cambiar ajustes aunque la principal esté oculta.
function buildTrayMenu() {
  if (!tray) return
  tray.setToolTip(`${releaseContext.productName} · ${statusLabel()}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: statusLabel(), enabled: false },
      { type: 'separator' },
      { label: 'Abrir FocusBuddy', click: showMainWindow },
      {
        label: 'Ventana compacta',
        type: 'checkbox',
        checked: preferences.compactMode,
        click: (item) => updatePreferences({ compactMode: item.checked }),
      },
      {
        label: 'Compañero visible',
        type: 'checkbox',
        checked: preferences.companionEnabled,
        click: (item) => updatePreferences({ companionEnabled: item.checked }),
      },
      {
        label: 'Compañero siempre visible',
        type: 'checkbox',
        checked: preferences.companionAlwaysOnTop,
        click: (item) =>
          updatePreferences({ companionAlwaysOnTop: item.checked }),
      },
      {
        label: 'Personaje del compañero',
        submenu: [
          ['chibi', 'Chibi oficial'],
          ['kuco', 'Kuco (búho animado)'],
        ].map(([value, label]) => ({
          label,
          type: 'radio',
          checked: preferences.companionCharacter === value,
          click: () => updatePreferences({ companionCharacter: value }),
        })),
      },
      {
        label: 'Tamaño del compañero',
        submenu: [
          ...[
            ['small', 'Pequeño'],
            ['medium', 'Mediano'],
            ['large', 'Grande'],
          ].map(([value, label]) => ({
            label,
            type: 'radio',
            checked: preferences.companionScale === value,
            click: () => updatePreferences({ companionScale: value }),
          })),
        ],
      },
      {
        label: 'Reducir animaciones',
        type: 'checkbox',
        checked: preferences.reducedMotion,
        click: (item) => updatePreferences({ reducedMotion: item.checked }),
      },
      {
        label: 'Avisar al cumplir el bloque',
        type: 'checkbox',
        checked: preferences.notificationsEnabled,
        click: (item) =>
          updatePreferences({ notificationsEnabled: item.checked }),
      },
      {
        label: 'Cerrar a la bandeja',
        type: 'checkbox',
        checked: preferences.closeToTray,
        click: (item) => updatePreferences({ closeToTray: item.checked }),
      },
      {
        label: 'Iniciar con Windows',
        type: 'checkbox',
        checked: preferences.launchAtLogin,
        enabled: app.isPackaged && process.platform === 'win32',
        click: (item) => updatePreferences({ launchAtLogin: item.checked }),
      },
      { type: 'separator' },
      {
        label: 'Salir de FocusBuddy',
        click: () => {
          isQuitting = true
          app.quit()
        },
      },
    ]),
  )
}

// El arranque con Windows se configura solo en un instalador compatible.
function updateLoginSetting() {
  if (!app.isPackaged || process.platform !== 'win32') return
  app.setLoginItemSettings({
    openAtLogin: preferences.launchAtLogin,
    path: app.getPath('exe'),
  })
}

// Cada cambio se normaliza, se guarda y se refleja tanto en ventanas como en la bandeja.
function updatePreferences(patch) {
  preferences = mergePreferences(preferences, patch)
  try {
    persistPreferences()
  } catch (error) {
    console.error(
      'No se pudieron guardar las preferencias de FocusBuddy.',
      error,
    )
  }
  updateLoginSetting()
  applyCompactMode()
  applyCompanionPreferences()
  buildTrayMenu()
  broadcastPreferences()
  return preferences
}

// El aviso se emite una vez por bloque y no completa la sesión por cuenta del usuario.
function notifyCompletedBlock(previousState, nextState) {
  if (
    !preferences.notificationsEnabled ||
    previousState.timerFinished ||
    !nextState.timerFinished ||
    nextState.status !== 'active' ||
    !nextState.sessionId ||
    notifiedSessions.has(nextState.sessionId) ||
    !Notification.isSupported()
  ) {
    return
  }

  notifiedSessions.add(nextState.sessionId)
  if (notifiedSessions.size > 50) {
    notifiedSessions.delete(notifiedSessions.values().next().value)
  }
  const notification = new Notification({
    title: 'Bloque de estudio completado',
    body: `${nextState.title}. Abre FocusBuddy para guardar la sesión y comenzar tu pausa.`,
    silent: false,
  })
  notification.on('click', showMainWindow)
  notification.show()
}

// Solo conservamos el resumen de presentación necesario para el compañero y los avisos.
function updateSessionState(value) {
  const nextState = normalizeSessionState(value)
  const statusChanged = nextState.status !== sessionState.status
  notifyCompletedBlock(sessionState, nextState)
  sessionState = nextState
  sendToCompanion('focusbuddy:session-state-changed', sessionState)
  if (statusChanged) buildTrayMenu()
}

// Bloqueamos permisos y accesos de la página que no necesita la interfaz local.
function secureLocalWindow(window) {
  const appSession = window.webContents.session
  appSession.setPermissionCheckHandler(() => false)
  appSession.setPermissionRequestHandler(
    (_webContents, _permission, callback) => callback(false),
  )

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-attach-webview', (event) =>
    event.preventDefault(),
  )
  window.webContents.on('will-navigate', (event) => event.preventDefault())
}

// La interfaz propia se carga desde el paquete con su sesión y preload limitados.
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: NORMAL_MINIMUM_SIZE[0],
    minHeight: NORMAL_MINIMUM_SIZE[1],
    backgroundColor: '#f7f3ff',
    icon: iconPath(),
    title: releaseContext.productName,
    autoHideMenuBar: true,
    show: false,
    webPreferences: createWebPreferences({
      preloadPath: path.join(__dirname, 'preload.cjs'),
      isPackaged: app.isPackaged,
      partition: releaseContext.partition,
    }),
  })

  const appSession = mainWindow.webContents.session
  desktopApi = createDesktopApiClient({
    apiBaseUrl,
    fetchImpl: appSession.fetch.bind(appSession),
  })
  secureLocalWindow(mainWindow)
  mainWindow.once('ready-to-show', () => {
    applyCompactMode()
    mainWindow?.show()
  })
  mainWindow.on('page-title-updated', (event) => {
    event.preventDefault()
    mainWindow?.setTitle(
      preferences.compactMode
        ? `${releaseContext.productName} · Mini`
        : releaseContext.productName,
    )
  })
  mainWindow.on('close', (event) => {
    if (isQuitting || !preferences.closeToTray) return
    event.preventDefault()
    mainWindow?.hide()
  })
  mainWindow.on('closed', () => {
    mainWindow = null
    desktopApi = null
    if (!isQuitting && !preferences.closeToTray) {
      isQuitting = true
      app.quit()
    }
  })
  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, description, validatedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || !mainWindow) return
      updateSessionState({
        status: 'offline',
        title: 'FocusBuddy no pudo abrirse',
      })
      console.error(
        `No se pudo cargar la interfaz local (${errorCode}): ${description}`,
        validatedUrl,
      )
      if (!mainWindow.isVisible()) mainWindow.show()
    },
  )
  mainWindow.webContents.on('did-finish-load', () => {
    if (!mainWindow?.isVisible()) mainWindow?.show()
  })

  void mainWindow
    .loadURL(uiPageUrl('desktop'))
    .catch((error) =>
      console.error('No se pudo abrir la interfaz local de FocusBuddy.', error),
    )
}

// El compañero usa una ventana pequeña y transparente que puede moverse sin tapar toda la pantalla.
function createCompanionWindow() {
  companionDropHasPlayed = false
  companionWindow = new BrowserWindow({
    ...companionBounds(),
    minWidth: COMPANION_SIZES.small.width,
    minHeight: COMPANION_SIZES.small.height,
    maxWidth: COMPANION_SIZES.large.width,
    maxHeight: COMPANION_SIZES.large.height,
    transparent: true,
    icon: iconPath(),
    frame: false,
    hasShadow: false,
    resizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    title: `Compañero · ${releaseContext.productName}`,
    webPreferences: createWebPreferences({
      preloadPath: path.join(__dirname, 'companion-preload.cjs'),
      isPackaged: app.isPackaged,
      partition: releaseContext.partition,
    }),
  })

  companionDrop = createCompanionDrop({
    getWindow: () => companionWindow,
    getTargetBounds: companionBounds,
    getDisplayBounds: (target) => screen.getDisplayMatching(target).bounds,
    isAllowed: companionDropAllowed,
    onFinish({ reason }) {
      // Los avisos de movimiento pueden llegar después del último paso.
      // Son parte de la animación y no una posición arrastrada que debamos guardar.
      companionDropIgnoreMovesUntil = Date.now() + 250
      sendToCompanion('focusbuddy:companion-drop-ended', { reason })
    },
  })

  // El compañero permanece en su página local y no puede abrir nuevas ventanas ni webviews.
  companionWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  companionWindow.webContents.on('will-attach-webview', (event) =>
    event.preventDefault(),
  )
  companionWindow.webContents.on('will-navigate', (event) =>
    event.preventDefault(),
  )
  // Esperamos a que la página esté lista antes de enviarle sesión y ajustes.
  companionWindow.webContents.on('did-finish-load', () => {
    sendToCompanion('focusbuddy:session-state-changed', sessionState)
    sendToCompanion('focusbuddy:preferences-changed', preferences)
    applyCompanionPreferences()
  })
  // Solo un movimiento del usuario se guarda; los pasos de la caída se ignoran incluso si llegan tarde.
  companionWindow.on('moved', () => {
    if (companionMoveTimer) clearTimeout(companionMoveTimer)
    if (companionDrop?.isActive() || Date.now() < companionDropIgnoreMovesUntil)
      return
    companionMoveTimer = setTimeout(() => {
      if (!companionWindow || companionWindow.isDestroyed()) return
      if (
        companionDrop?.isActive() ||
        Date.now() < companionDropIgnoreMovesUntil
      )
        return
      const [x, y] = companionWindow.getPosition()
      const current = preferences.companionPosition
      if (current?.x === x && current?.y === y) return
      updatePreferences({ companionPosition: { x, y } })
    }, 180)
  })
  companionWindow.on('will-move', () => {
    // Este evento corresponde al arrastre del usuario, no a los pasos programados de la caída.
    companionDrop?.cancel({ snapToTarget: false })
    companionDropIgnoreMovesUntil = 0
  })
  // Ocultar detiene el movimiento y permite una nueva entrada cuando se vuelva a mostrar.
  companionWindow.on('hide', () => {
    companionDrop?.cancel()
    companionDropHasPlayed = false
  })
  // Cerrar el compañero desde su ventana lo oculta sin terminar todo el cliente.
  companionWindow.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    updatePreferences({ companionEnabled: false })
  })
  // Una ventana destruida deja de tener temporizadores o referencias pendientes.
  companionWindow.on('closed', () => {
    companionDrop?.dispose()
    companionDrop = null
    if (companionMoveTimer) clearTimeout(companionMoveTimer)
    companionWindow = null
  })

  void companionWindow.loadURL(uiPageUrl('companion'))
}

// El icono de la bandeja mantiene accesible el programa cuando se cierran sus ventanas.
function createTray() {
  let icon = nativeImage.createFromPath(iconPath())
  if (!icon.isEmpty()) icon = icon.resize({ width: 24, height: 24 })
  tray = new Tray(icon)
  tray.on('click', showMainWindow)
  buildTrayMenu()
}

// Cada capacidad del puente vuelve a comprobar qué ventana la solicita.
function registerIpcHandlers() {
  // Solo el compañero autorizado puede pedir una caída, una vez por aparición y sin aportar coordenadas.
  ipcMain.handle('focusbuddy:start-companion-drop', (event) => {
    if (!isWindowSender(event, companionWindow) || companionDropHasPlayed)
      return { started: false }
    if (companionMoveTimer) clearTimeout(companionMoveTimer)
    const result = companionDrop?.start() ?? { started: false }
    if (result.started) {
      companionDropHasPlayed = true
      companionWindow.showInactive()
    }
    return result
  })
  // La misma ventana puede cancelar su movimiento, pero no controlar otras ventanas.
  ipcMain.handle('focusbuddy:cancel-companion-drop', (event) => {
    if (!isWindowSender(event, companionWindow)) return false
    companionDrop?.cancel()
    return true
  })
  // Las operaciones de cuenta y estudio solo corresponden a la ventana principal verificada por su página interna.
  ipcMain.handle('focusbuddy:api', async (event, operation, payload) => {
    if (!isWindowSender(event, mainWindow) || !desktopApi) {
      return {
        ok: false,
        error: {
          status: 0,
          code: 'DESKTOP_BRIDGE_UNAVAILABLE',
          message: 'La conexión local de FocusBuddy no está disponible.',
        },
      }
    }
    const result = await desktopApi.invoke(operation, payload)
    if (operation === 'auth.logout' && result.ok) {
      updateSessionState(DEFAULT_SESSION_STATE)
    }
    return result
  })
  // El compañero puede recuperar la ventana principal desde su botón Abrir.
  ipcMain.handle('focusbuddy:open-main', (event) => {
    if (!isWindowSender(event, companionWindow)) return false
    showMainWindow()
    return true
  })
  // Mini cambia un ajuste local y trae la ventana principal para que el alumno pueda usarla.
  ipcMain.handle('focusbuddy:toggle-compact', (event) => {
    if (!isWindowSender(event, companionWindow)) return preferences.compactMode
    updatePreferences({ compactMode: !preferences.compactMode })
    showMainWindow()
    return preferences.compactMode
  })
  // Ocultar cambia la preferencia de visibilidad del compañero y mantiene el programa abierto.
  ipcMain.handle('focusbuddy:hide-companion', (event) => {
    if (!isWindowSender(event, companionWindow)) return false
    updatePreferences({ companionEnabled: false })
    return true
  })
  // Ambas ventanas pueden leer ajustes; solo la principal tiene la capacidad de modificarlos.
  ipcMain.handle('focusbuddy:get-preferences', (event) =>
    isWindowSender(event, mainWindow) || isWindowSender(event, companionWindow)
      ? preferences
      : null,
  )
  ipcMain.handle('focusbuddy:update-preferences', (event, patch) =>
    isWindowSender(event, mainWindow) ? updatePreferences(patch) : null,
  )
  // La información del entorno se entrega a la ventana de cuenta, no al compañero.
  ipcMain.handle('focusbuddy:get-connection-info', (event) =>
    isWindowSender(event, mainWindow) ? connectionInfo() : null,
  )
  // La ventana flotante recibe el resumen de presentación, sin acceso general a datos de la cuenta.
  ipcMain.handle('focusbuddy:get-session-state', (event) =>
    isWindowSender(event, companionWindow) ? sessionState : null,
  )
  // La principal publica el resumen que el compañero puede mostrar en su burbuja.
  ipcMain.on('focusbuddy:update-session-state', (event, value) => {
    if (!isWindowSender(event, mainWindow)) return
    updateSessionState(value)
  })
}

// Una segunda apertura recupera la instancia del mismo canal en vez de duplicar ventanas y heartbeats.
const hasLock = !startupError && app.requestSingleInstanceLock()

if (!hasLock) {
  if (startupError)
    console.error('FocusBuddy no pudo iniciarse:', startupError.message)
  app.quit()
} else {
  app.on('second-instance', showMainWindow)
  // El protocolo de apertura solo acepta la acción conocida y no lleva credenciales de ingreso.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (
      url === `${releaseContext.protocol}://open` ||
      url === `${releaseContext.protocol}://open/`
    ) {
      if (app.isReady()) showMainWindow()
    }
  })
  // La salida real detiene el movimiento antes de destruir las ventanas.
  app.on('before-quit', () => {
    isQuitting = true
    companionDrop?.dispose()
  })

  app
    .whenReady()
    .then(async () => {
      app.setAppUserModelId(releaseContext.appId)
      if (app.isPackaged) {
        app.setAsDefaultProtocolClient(releaseContext.protocol)
      }
      preferences = readPreferences()
      try {
        persistPreferences()
      } catch (error) {
        console.error(
          'No se pudieron guardar las preferencias de FocusBuddy.',
          error,
        )
      }
      // Con el perfil y las preferencias listos, registramos el puente y abrimos la interfaz del canal.
      registerIpcHandlers()
      await registerUiProtocolForSession(
        session.fromPartition(releaseContext.partition),
      )
      createMainWindow()
      createCompanionWindow()
      // Si cambian los monitores, detenemos la caída y recuperamos una posición visible.
      const settleCompanionDisplay = () => {
        companionDrop?.cancel()
        if (companionMoveTimer) clearTimeout(companionMoveTimer)
        applyCompanionPreferences()
      }
      screen.on('display-removed', settleCompanionDisplay)
      screen.on('display-metrics-changed', settleCompanionDisplay)
      createTray()
      updateLoginSetting()

      app.on('activate', showMainWindow)
    })
    .catch((error) => {
      console.error('FocusBuddy no pudo iniciarse.', error)
      app.quit()
    })
}

app.on('window-all-closed', () => {
  if (isQuitting || !preferences.closeToTray) app.quit()
})

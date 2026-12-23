const { contextBridge, ipcRenderer } = require('electron')

// Cada suscripción devuelve cómo retirarla al cerrar la ventana.
function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {}
  // El evento interno de Electron se queda aquí; la vista solo recibe el dato.
  const listener = (_event, value) => callback(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

// Solo dejamos pasar los motivos previstos, sin exponer coordenadas de la ventana.
function subscribeDropEnded(callback) {
  if (typeof callback !== 'function') return () => {}
  return subscribe('focusbuddy:companion-drop-ended', (value) => {
    if (
      !value ||
      typeof value !== 'object' ||
      !['completed', 'cancelled', 'error', 'unavailable'].includes(value.reason)
    )
      return
    callback({ reason: value.reason })
  })
}

// El compañero recibe solo estas capacidades; no puede elegir rutas de API ni coordenadas libres.
contextBridge.exposeInMainWorld(
  'focusBuddyDesktop',
  Object.freeze({
    openMain: () => ipcRenderer.invoke('focusbuddy:open-main'),
    toggleCompact: () => ipcRenderer.invoke('focusbuddy:toggle-compact'),
    hideCompanion: () => ipcRenderer.invoke('focusbuddy:hide-companion'),
    startCompanionDrop: () =>
      ipcRenderer.invoke('focusbuddy:start-companion-drop'),
    cancelCompanionDrop: () =>
      ipcRenderer.invoke('focusbuddy:cancel-companion-drop'),
    onCompanionDropEnded: subscribeDropEnded,
    getPreferences: () => ipcRenderer.invoke('focusbuddy:get-preferences'),
    getSessionState: () => ipcRenderer.invoke('focusbuddy:get-session-state'),
    onPreferences: (callback) =>
      subscribe('focusbuddy:preferences-changed', callback),
    onSessionState: (callback) =>
      subscribe('focusbuddy:session-state-changed', callback),
  }),
)

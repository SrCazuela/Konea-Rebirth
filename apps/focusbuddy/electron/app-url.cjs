// Este módulo conserva las reglas del enlace web usado por versiones anteriores del cliente.
const DEFAULT_APP_URL = 'http://localhost:5173/#focusbuddy'
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

// Este adaptador conservado del cliente anterior solo admite enlaces web seguros o locales.
function parseSafeWebUrl(candidate) {
  const url = new URL(candidate)
  if (url.username || url.password) {
    throw new Error('La URL de Konea no puede incluir credenciales.')
  }
  const isSecureRemote = url.protocol === 'https:'
  const isLocalDevelopment =
    url.protocol === 'http:' && localHosts.has(url.hostname.toLowerCase())
  if (!isSecureRemote && !isLocalDevelopment) {
    throw new Error(
      'FocusBuddy requiere HTTPS; HTTP solo se permite en localhost.',
    )
  }
  return url
}

// El enlace queda dirigido al espacio FocusBuddy, sin parámetros que puedan contener datos de acceso.
function normalizeAppUrl(candidate) {
  const url = parseSafeWebUrl(candidate)
  // Este enlace no necesita parámetros. Los quitamos para no incorporar
  // por accidente un token de acceso a la dirección de una ventana.
  url.search = ''
  url.hash = '#focusbuddy'
  return url.toString()
}

// En desarrollo se pueden probar destinos; el paquete publicado mantiene su dirección incorporada.
function selectAppUrl({
  isPackaged,
  commandLineValue,
  environmentValue,
  packagedValue,
}) {
  // Un paquete sin barra de direcciones no debe poder redirigirse desde un
  // acceso directo o una variable heredada: una página ajena parecería Konea.
  // Los cambios de destino quedan disponibles solo durante desarrollo.
  const candidates = isPackaged
    ? [packagedValue, DEFAULT_APP_URL]
    : [commandLineValue, environmentValue, packagedValue, DEFAULT_APP_URL]

  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      return normalizeAppUrl(candidate)
    } catch {
      // Una opción inválida no impide probar el siguiente destino permitido.
    }
  }

  return DEFAULT_APP_URL
}

// Comprobamos el enlace antes de permitir que lo abra el navegador del sistema.
function isSafeExternalUrl(candidate) {
  try {
    parseSafeWebUrl(candidate)
    return true
  } catch {
    return false
  }
}

module.exports = {
  DEFAULT_APP_URL,
  isSafeExternalUrl,
  normalizeAppUrl,
  selectAppUrl,
}

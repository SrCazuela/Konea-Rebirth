// La descarga oficial y la apertura del cliente se limitan a destinos conocidos.

export function normalizeFocusBuddyDownloadUrl(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return null

  try {
    const url = new URL(value.trim())
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'github.com' ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/SrCazuela\/Konea-Rebirth\/releases\/(?:latest\/download|download\/[^/]+)\/Konea-FocusBuddy-Windows-x64\.exe$/.test(
        url.pathname,
      )
    ) {
      return null
    }
    return url.toString()
  } catch {
    return null
  }
}

// El dominio local selecciona el canal de desarrollo; el resto utiliza el oficial.
export function getFocusBuddyDesktopChannel(hostname: string) {
  const normalizedHostname = hostname.trim().toLowerCase().replace(/\.$/, '')
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(normalizedHostname)
    ? 'local'
    : 'production'
}

// El enlace sólo abre el programa del canal correspondiente; no incluye sesión ni dirección de la API.
// El enlace abre el canal instalado correspondiente sin transportar cuenta ni credenciales.
export function getFocusBuddyLaunchUrl(hostname: string) {
  return getFocusBuddyDesktopChannel(hostname) === 'local'
    ? 'konea-focusbuddy-local://open'
    : 'konea-focusbuddy://open'
}

// La presencia del puente distingue el cliente de escritorio de un navegador normal.
export function isFocusBuddyDesktopRuntime(bridge: unknown) {
  return typeof bridge === 'object' && bridge !== null
}

export const focusBuddyDownloadUrl = normalizeFocusBuddyDownloadUrl(
  import.meta.env.VITE_FOCUSBUDDY_DOWNLOAD_URL,
)

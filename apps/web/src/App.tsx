// La aplicación restaura la cuenta antes de decidir si muestra bienvenida o portal.

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  checkApiHealth,
  getCurrentUser,
  logout,
  type KoneaUser,
} from './api/auth'
import { AuthDialog, type AuthMode } from './components/AuthDialog'
import { Portal } from './components/Portal'
import { KoneaLogo } from './components/KoneaLogo'
import './App.css'

type ApiState = 'checking' | 'online' | 'offline'

const LandingPage = lazy(() => import('./components/LandingPage'))

// Mientras se restaura la sesión evitamos mostrar por error la bienvenida o el portal equivocado.
function SessionLoading() {
  return (
    <main className="session-loading">
      <div className="session-loading__card" role="status" aria-live="polite">
        <KoneaLogo className="session-loading__logo" width={180} />
        <span className="session-loading__spinner" aria-hidden="true" />
        <p>Preparando tu espacio…</p>
      </div>
    </main>
  )
}

// La sesión decide qué experiencia mostrar: carga inicial, bienvenida o portal autenticado.
function App() {
  const [apiState, setApiState] = useState<ApiState>('checking')
  const [currentUser, setCurrentUser] = useState<KoneaUser | null>(null)
  const [sessionReady, setSessionReady] = useState(false)
  const [authMode, setAuthMode] = useState<AuthMode | null>(null)
  const accountVersion = useRef(0)
  // La versión evita que una lectura antigua sustituya la cuenta recién modificada.
  const commitUser = useCallback((user: KoneaUser | null) => {
    accountVersion.current += 1
    setCurrentUser((previous) =>
      JSON.stringify(previous) === JSON.stringify(user) ? previous : user,
    )
  }, [])

  // Salud y sesión se consultan por separado para no confundir una caída de red con un cierre de sesión.
  useEffect(() => {
    let active = true

    void checkApiHealth()
      .then(() => {
        if (active) setApiState('online')
      })
      .catch(() => {
        if (active) setApiState('offline')
      })

    void getCurrentUser()
      .then((user) => {
        if (active) commitUser(user)
      })
      .catch((error) => {
        console.error('Failed to restore session:', error)
      })
      .finally(() => {
        if (active) setSessionReady(true)
      })

    return () => {
      active = false
    }
  }, [commitUser])

  // Centralizamos la expiración que comunican los clientes HTTP de las distintas pantallas.
  useEffect(() => {
    // Un aviso de expiración elimina la cuenta de la interfaz sin conservar datos de otra sesión.
    const handleSessionExpired = () => commitUser(null)
    window.addEventListener('konea:session-expired', handleSessionExpired)
    return () =>
      window.removeEventListener('konea:session-expired', handleSessionExpired)
  }, [commitUser])

  // Las actualizaciones periódicas se detienen al salir de la cuenta o desmontar la aplicación.
  useEffect(() => {
    if (!currentUser?.id) return
    let active = true
    let refreshing = false
    // La cuenta se refresca sólo con la pestaña visible y sin pisar un cambio más reciente.
    const refreshAccount = async () => {
      if (!active || refreshing || document.visibilityState !== 'visible')
        return
      refreshing = true
      const version = accountVersion.current
      try {
        const user = await getCurrentUser()
        if (active && version === accountVersion.current) commitUser(user)
      } catch {
        // Una caída temporal no debe descartar una cuenta que ya tenía sesión.
      } finally {
        refreshing = false
      }
    }
    // El foco y el temporizador comparten la misma comprobación de actualización.
    const refresh = () => void refreshAccount()
    const timer = window.setInterval(refresh, 10_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [currentUser?.id, commitUser])

  // La cuenta local se limpia cuando el servidor confirma el cierre de sesión.
  async function signOut() {
    await logout()
    commitUser(null)
  }

  if (!sessionReady) {
    return <SessionLoading />
  }

  if (currentUser) {
    return (
      <Portal user={currentUser} onUserChange={commitUser} onLogout={signOut} />
    )
  }

  return (
    <>
      <Suspense fallback={<SessionLoading />}>
        <LandingPage apiState={apiState} onAuth={setAuthMode} />
      </Suspense>
      {authMode ? (
        <AuthDialog
          mode={authMode}
          onModeChange={setAuthMode}
          onClose={() => setAuthMode(null)}
          onAuthenticated={(user) => {
            commitUser(user)
            setApiState('online')
          }}
        />
      ) : null}
    </>
  )
}

export default App

// La navegación de conexiones permite pasar del listado al perfil y regresar conservando el contexto.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { KoneaUser } from '../api/auth'
import {
  cancelConnectionRequest,
  getPublicUser,
  listConnections,
  removeConnection,
  sendConnectionRequest,
  type ConnectionStatus,
  type PublicUser,
  type PublicUserRole,
} from '../api/network'
import type { Post } from '../api/portal'
import { absoluteUploadUrl } from '../api/uploads'
import { portalScrollBehavior } from '../config/navigation-accessibility'
import { SafeExternalLink } from './SafeExternalLink'
import './Network.css'

type NetworkProps = {
  currentUser: KoneaUser
  initialUserId?: string | null
  onOpenOwnProfile: () => void
  onStartChat?: (userId: string) => void
  onProfileChange?: (userId: string | null) => void
}

const dateFormatter = new Intl.DateTimeFormat('es-CL', { dateStyle: 'medium' })
const monthFormatter = new Intl.DateTimeFormat('es-CL', {
  month: 'long',
  year: 'numeric',
})

// Mostramos el mensaje disponible y dejamos una explicación útil cuando el error no lo trae.
function readableError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

// Las iniciales sirven de reemplazo cuando el perfil todavía no tiene foto.
function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

// Convertimos la fecha recibida de la API antes de mostrarla al usuario.
function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Fecha no disponible'
    : dateFormatter.format(date)
}

// La formación y los proyectos necesitan mes y año, sin inventar un día concreto.
function formatMonth(value: string | null) {
  if (!value) return null
  const date = new Date(`${value}-01T12:00:00`)
  return Number.isNaN(date.getTime()) ? value : monthFormatter.format(date)
}

// Los valores internos del rol se traducen a etiquetas legibles en la interfaz.
function roleLabel(role: PublicUserRole) {
  const labels: Record<PublicUserRole, string> = {
    student: 'Estudiante',
    professor: 'Profesor/a',
    moderator: 'Moderación',
    admin: 'Administración',
  }
  return labels[role]
}

// Las tarjetas y el perfil reutilizan la foto o sus iniciales con un tamaño coherente.
function NetworkAvatar({
  user,
  size = 'medium',
}: {
  user: Pick<PublicUser, 'displayName' | 'avatarUrl'>
  size?: 'small' | 'medium' | 'large'
}) {
  const className = `network-avatar network-avatar--${size}`
  if (user.avatarUrl) {
    return (
      <img
        className={className}
        src={absoluteUploadUrl(user.avatarUrl)}
        alt=""
      />
    )
  }
  return (
    <span className={className} aria-hidden="true">
      {initials(user.displayName) || 'K'}
    </span>
  )
}

// El dibujo acompaña la búsqueda sin añadir otro punto de foco.
function SearchIcon() {
  return (
    <svg
      aria-hidden="true"
      className="network-icon"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="1.8"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </svg>
  )
}

// La flecha señala la navegación de regreso al listado de conexiones.
function ArrowIcon() {
  return (
    <svg
      aria-hidden="true"
      className="network-icon"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      <path d="m15 18-6-6 6-6" />
    </svg>
  )
}

// El botón refleja el estado de la relación sin revelar intenciones ajenas no correspondidas.
function ConnectionButton({
  person,
  busy,
  onChange,
}: {
  person: PublicUser
  busy: boolean
  onChange: (person: PublicUser) => void
}) {
  if (person.isMe) return null
  const labels: Record<Exclude<ConnectionStatus, 'self'>, string> = {
    none: 'Mandar solicitud de conexión',
    requested: 'Cancelar solicitud',
    connected: 'Eliminar conexión',
  }
  return (
    <button
      className={`network-follow-button network-connection-button--${person.connectionStatus}`}
      type="button"
      onClick={() => onChange(person)}
      disabled={busy}
    >
      {busy
        ? 'Guardando…'
        : labels[
            person.connectionStatus === 'self'
              ? 'none'
              : person.connectionStatus
          ]}
    </button>
  )
}

// La tarjeta resume identidad y acciones disponibles para una conexión.
function ConnectionCard({
  person,
  onOpen,
  onStartChat,
}: {
  person: PublicUser
  onOpen: (userId: string) => void
  onStartChat?: (userId: string) => void
}) {
  const context = [person.career, person.institution]
    .filter(Boolean)
    .join(' · ')
  return (
    <article className="network-person-card">
      <div className="network-person-card__top">
        <NetworkAvatar user={person} />
        <span className={`network-role network-role--${person.role}`}>
          {roleLabel(person.role)}
        </span>
      </div>
      <div className="network-person-card__identity">
        <h2>{person.displayName}</h2>
        <p>@{person.username}</p>
      </div>
      <p className="network-person-card__context">
        {context || 'Miembro de la comunidad Konea'}
      </p>
      <p className="network-person-card__bio">
        {person.bio || 'Todavía no ha agregado una presentación.'}
      </p>
      <dl className="network-person-card__stats">
        <div>
          <dt>{person.stats.projects}</dt>
          <dd>Proyectos</dd>
        </div>
        <div>
          <dt>{person.stats.achievements}</dt>
          <dd>Logros</dd>
        </div>
      </dl>
      <div className="network-person-card__actions">
        <button
          className="network-profile-button"
          type="button"
          onClick={() => onOpen(person.id)}
        >
          Ver portafolio
        </button>
        {onStartChat && (
          <button
            className="network-message-button"
            type="button"
            onClick={() => onStartChat(person.id)}
          >
            Mensaje
          </button>
        )}
      </div>
    </article>
  )
}

// Las publicaciones del perfil se muestran con su fecha y contenido autorizado.
function PublicPost({ post }: { post: Post }) {
  return (
    <article className="network-public-post">
      <header>
        <time dateTime={post.createdAt}>{formatDate(post.createdAt)}</time>
      </header>
      <p>{post.content}</p>
      {post.imageUrl && (
        <img
          src={absoluteUploadUrl(post.imageUrl)}
          alt="Adjunto de la publicación"
          loading="lazy"
        />
      )}
      <footer>
        <span>{post.likeCount} Me gusta</span>
        <span>{post.commentCount} comentarios</span>
      </footer>
    </article>
  )
}

// La trayectoria reúne formación, proyectos y logros, con un estado vacío cuando aún faltan datos.
function Portfolio({ person }: { person: PublicUser }) {
  const hasPortfolio =
    person.education.length ||
    person.projects.length ||
    person.achievements.length
  return (
    <section className="network-portfolio">
      <div className="network-section-heading">
        <span>Trayectoria</span>
        <h2>Portafolio académico y profesional</h2>
      </div>
      {!hasPortfolio ? (
        <div className="network-empty network-empty--compact">
          <h3>Portafolio en construcción</h3>
          <p>
            Este perfil todavía no ha publicado proyectos, estudios o logros.
          </p>
        </div>
      ) : (
        <div className="network-portfolio-grid">
          {person.education.length > 0 && (
            <section className="network-portfolio-block network-portfolio-block--wide">
              <h3>Formación</h3>
              <div className="network-timeline">
                {person.education.map((education) => (
                  <article key={education.id}>
                    <span className="network-timeline__dot" />
                    <div>
                      <h4>{education.program}</h4>
                      <p>{education.institution}</p>
                      <small>
                        {education.startYear ?? 'Inicio no indicado'} —{' '}
                        {education.current
                          ? 'Actualidad'
                          : (education.endYear ?? 'Término no indicado')}
                      </small>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}
          {person.projects.map((project) => (
            <article className="network-project-card" key={project.id}>
              {project.imageUrl && (
                <img
                  src={absoluteUploadUrl(project.imageUrl)}
                  alt={`Vista previa de ${project.title}`}
                  loading="lazy"
                />
              )}
              <div>
                <h3>{project.title}</h3>
                <p>{project.description}</p>
                {project.technologies.length > 0 && (
                  <div className="network-project-tags">
                    {project.technologies.map((technology) => (
                      <span key={technology}>{technology}</span>
                    ))}
                  </div>
                )}
                <div className="network-project-links">
                  {project.url && (
                    <SafeExternalLink href={project.url}>
                      Ver proyecto
                    </SafeExternalLink>
                  )}
                  {project.repositoryUrl && (
                    <SafeExternalLink href={project.repositoryUrl}>
                      Repositorio
                    </SafeExternalLink>
                  )}
                </div>
              </div>
            </article>
          ))}
          {person.achievements.length > 0 && (
            <section className="network-portfolio-block network-portfolio-block--wide">
              <h3>Logros y certificaciones</h3>
              <div className="network-achievement-list">
                {person.achievements.map((achievement) => (
                  <article key={achievement.id}>
                    {achievement.imageUrl ? (
                      <img
                        className="network-achievement-list__image"
                        src={absoluteUploadUrl(achievement.imageUrl)}
                        alt={`Credencial de ${achievement.title}`}
                        loading="lazy"
                      />
                    ) : (
                      <span aria-hidden="true">★</span>
                    )}
                    <div>
                      <h4>{achievement.title}</h4>
                      <p>
                        {achievement.issuer}
                        {achievement.issuedAt
                          ? ` · ${formatMonth(achievement.issuedAt)}`
                          : ''}
                      </p>
                      {achievement.description && (
                        <small>{achievement.description}</small>
                      )}
                      {achievement.credentialUrl && (
                        <SafeExternalLink href={achievement.credentialUrl}>
                          Ver credencial
                        </SafeExternalLink>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </section>
  )
}

// La portada combina identidad, portafolio y actividad con las acciones permitidas para esa relación.
function PublicProfile({
  person,
  posts,
  busy,
  onBack,
  onConnectionChange,
  onOpenOwnProfile,
  onStartChat,
}: {
  person: PublicUser
  posts: Post[]
  busy: boolean
  onBack: () => void
  onConnectionChange: (person: PublicUser) => void
  onOpenOwnProfile: () => void
  onStartChat?: (userId: string) => void
}) {
  return (
    <div className="network-public-profile">
      <button className="network-back-button" type="button" onClick={onBack}>
        <ArrowIcon /> Volver a conexiones
      </button>
      <section className="network-profile-card">
        <div
          className={`network-profile-cover${person.coverUrl ? ' network-profile-cover--image' : ''}`}
          style={
            person.coverUrl
              ? {
                  backgroundImage: `url("${absoluteUploadUrl(person.coverUrl)}")`,
                }
              : undefined
          }
        >
          <span className="network-profile-cover__label">
            Comunidad Konea · {roleLabel(person.role)}
          </span>
        </div>
        <div className="network-profile-card__body">
          <div className="network-profile-card__avatar-row">
            <div className="network-profile-card__identity">
              <NetworkAvatar user={person} size="large" />
              <div className="network-profile-card__title">
                <div>
                  <h2>{person.displayName}</h2>
                  <p>@{person.username}</p>
                </div>
                <span className={`network-role network-role--${person.role}`}>
                  {roleLabel(person.role)}
                </span>
              </div>
            </div>
            {person.isMe ? (
              <button
                className="network-follow-button network-follow-button--following"
                type="button"
                onClick={onOpenOwnProfile}
              >
                Editar mi perfil
              </button>
            ) : (
              <div className="network-profile-card__actions">
                <ConnectionButton
                  person={person}
                  busy={busy}
                  onChange={onConnectionChange}
                />
                {person.connectionStatus === 'connected' && onStartChat && (
                  <button
                    className="network-message-button"
                    type="button"
                    onClick={() => onStartChat(person.id)}
                  >
                    Mensaje
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="network-profile-card__overview">
            <div className="network-profile-card__about">
              <span className="network-profile-card__eyebrow">
                Sobre {person.displayName.split(' ')[0] || person.displayName}
              </span>
              <p className="network-profile-card__bio">
                {person.bio || 'Todavía no ha agregado una presentación.'}
              </p>
              <div className="network-profile-card__meta">
                {person.institution && <span>{person.institution}</span>}
                {person.campus && <span>{person.campus}</span>}
                {person.career && <span>{person.career}</span>}
                <span>En Konea desde {formatDate(person.createdAt)}</span>
                {person.website && (
                  <SafeExternalLink href={person.website}>
                    Sitio web
                  </SafeExternalLink>
                )}
              </div>
              {person.connectionStatus === 'requested' && (
                <p className="network-private-request-note">
                  La solicitud es privada. La otra persona solo será notificada
                  si también solicita conectarse contigo.
                </p>
              )}
            </div>
            {/* Las cifras de actividad se agrupan junto a la descripción del perfil. */}
            <dl
              className="network-profile-stats"
              aria-label="Resumen del perfil"
            >
              <div>
                <dt>{person.stats.posts}</dt>
                <dd>Publicaciones</dd>
              </div>
              <div>
                <dt>{person.stats.projects}</dt>
                <dd>Proyectos</dd>
              </div>
              <div>
                <dt>{person.stats.achievements}</dt>
                <dd>Logros</dd>
              </div>
            </dl>
          </div>
        </div>
      </section>
      <Portfolio person={person} />
      <section className="network-posts-section">
        <div className="network-section-heading">
          <span>Creaciones compartidas</span>
          <h2>Publicaciones de {person.displayName}</h2>
        </div>
        {posts.length ? (
          <div className="network-public-post-list">
            {posts.map((post) => (
              <PublicPost key={post.id} post={post} />
            ))}
          </div>
        ) : (
          <div className="network-empty network-empty--compact">
            <h3>Aún no hay publicaciones visibles</h3>
            <p>Sus próximas creaciones aparecerán en este espacio.</p>
          </div>
        )}
      </section>
    </div>
  )
}

// La lista de conexiones y el perfil seleccionado comparten navegación y estado de carga.
export function Network({
  currentUser,
  initialUserId = null,
  onOpenOwnProfile,
  onStartChat,
  onProfileChange,
}: NetworkProps) {
  const [query, setQuery] = useState('')
  const [people, setPeople] = useState<PublicUser[]>([])
  const [loading, setLoading] = useState(!initialUserId)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyUserId, setBusyUserId] = useState<string | null>(null)
  const [selectedUserId, setSelectedUserId] = useState<string | null>(
    initialUserId,
  )
  const [selectedUser, setSelectedUser] = useState<PublicUser | null>(null)
  const [selectedPosts, setSelectedPosts] = useState<Post[]>([])
  const [profileLoading, setProfileLoading] = useState(Boolean(initialUserId))
  const [profileError, setProfileError] = useState('')
  const latestSearchRequestRef = useRef(0)

  // La versión de búsqueda descarta las respuestas que lleguen después de cambiar el texto.
  const loadConnections = useCallback(
    async (search: string, requestId: number) => {
      try {
        const loadedPeople = await listConnections(search)
        if (requestId !== latestSearchRequestRef.current) return
        setPeople(loadedPeople)
      } catch (loadError) {
        if (requestId !== latestSearchRequestRef.current) return
        setError(readableError(loadError, 'No pudimos cargar tus conexiones.'))
      } finally {
        if (requestId === latestSearchRequestRef.current) setLoading(false)
      }
    },
    [],
  )

  // El pequeño retraso evita consultar por cada tecla y se suspende mientras hay un perfil abierto.
  useEffect(() => {
    if (selectedUserId) {
      latestSearchRequestRef.current += 1
      return
    }

    const requestId = ++latestSearchRequestRef.current
    const timeout = window.setTimeout(() => {
      if (requestId !== latestSearchRequestRef.current) return
      setLoading(true)
      setError('')
      void loadConnections(query, requestId)
    }, 250)
    return () => {
      window.clearTimeout(timeout)
      if (latestSearchRequestRef.current === requestId) {
        latestSearchRequestRef.current += 1
      }
    }
  }, [loadConnections, query, selectedUserId])

  // Una respuesta de un perfil anterior se ignora si el usuario ya navegó a otro.
  useEffect(() => {
    if (!selectedUserId) return
    let cancelled = false
    getPublicUser(selectedUserId)
      .then((result) => {
        if (!cancelled) {
          setSelectedUser(result.user)
          setSelectedPosts(result.posts)
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setProfileError(
            readableError(loadError, 'No pudimos abrir este perfil.'),
          )
        }
      })
      .finally(() => {
        if (!cancelled) setProfileLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedUserId])

  // El estado confirmado de la relación se refleja tanto en la lista como en el perfil abierto.
  const updatePerson = (userId: string, status: ConnectionStatus) => {
    // Actualizamos únicamente a la persona cuya relación cambió.
    const update = (person: PublicUser) =>
      person.id === userId ? { ...person, connectionStatus: status } : person
    setPeople((current) =>
      status === 'connected'
        ? current.map(update)
        : current.filter((person) => person.id !== userId),
    )
    setSelectedUser((current) => (current ? update(current) : current))
  }

  // Cada acción de conexión espera al servidor y pide confirmación antes de romper una relación existente.
  const changeConnection = async (person: PublicUser) => {
    if (person.isMe || busyUserId) return
    if (
      person.connectionStatus === 'connected' &&
      !window.confirm(
        '¿Eliminar esta conexión? El chat directo se archivará para ambas personas.',
      )
    ) {
      return
    }
    setBusyUserId(person.id)
    setError('')
    setNotice('')
    try {
      if (person.connectionStatus === 'requested') {
        const result = await cancelConnectionRequest(person.id)
        updatePerson(person.id, result.connectionStatus)
        setNotice('La solicitud privada fue retirada.')
      } else if (person.connectionStatus === 'connected') {
        const result = await removeConnection(person.id)
        updatePerson(person.id, result.connectionStatus)
        setNotice('La conexión fue eliminada y el chat quedó archivado.')
      } else {
        const result = await sendConnectionRequest(person.id)
        updatePerson(person.id, result.connectionStatus)
        setNotice(
          result.matched
            ? `Tú y ${person.displayName} ahora son una conexión.`
            : 'Solicitud enviada de forma privada.',
        )
      }
    } catch (changeError) {
      setError(readableError(changeError, 'No pudimos actualizar la conexión.'))
    } finally {
      setBusyUserId(null)
    }
  }

  // Limpiamos el perfil anterior para no mostrar sus datos mientras llega la nueva persona.
  const openProfile = (userId: string) => {
    setSelectedUserId(userId)
    setSelectedUser(null)
    setSelectedPosts([])
    setProfileLoading(true)
    setProfileError('')
    setNotice('')
    onProfileChange?.(userId)
    window.scrollTo({ top: 0, behavior: portalScrollBehavior() })
  }

  // Al volver al listado se reinicia la búsqueda de conexiones sin conservar un perfil a medias.
  const closeProfile = () => {
    setSelectedUserId(null)
    setSelectedUser(null)
    setSelectedPosts([])
    setProfileError('')
    setNotice('')
    setLoading(true)
    onProfileChange?.(null)
  }

  if (selectedUserId) {
    if (profileLoading) {
      return (
        <div className="network-loading" role="status">
          <span className="network-spinner" /> Cargando perfil…
        </div>
      )
    }
    if (profileError || !selectedUser) {
      return (
        <section className="network-empty">
          <h2>No pudimos abrir este perfil</h2>
          <p>{profileError || 'El perfil ya no está disponible.'}</p>
          <button type="button" onClick={closeProfile}>
            Volver a conexiones
          </button>
        </section>
      )
    }
    return (
      <>
        {error && <p className="network-alert">{error}</p>}
        {notice && <p className="network-success">{notice}</p>}
        <PublicProfile
          person={selectedUser}
          posts={selectedPosts}
          busy={busyUserId === selectedUser.id}
          onBack={closeProfile}
          onConnectionChange={(person) => void changeConnection(person)}
          onOpenOwnProfile={onOpenOwnProfile}
          onStartChat={onStartChat}
        />
      </>
    )
  }

  return (
    <div className="network-directory">
      <section className="network-intro">
        <div>
          <span>Privacidad por diseño</span>
          <h2>Mis conexiones</h2>
          <p>
            Aquí aparecen solo las personas que aceptaron conectarse contigo.
            Conoce nuevos perfiles mediante publicaciones, comentarios o un QR.
          </p>
        </div>
        <div className="network-intro__identity">
          <span>Conectado como</span>
          <strong>@{currentUser.username}</strong>
        </div>
      </section>
      {/* La búsqueda conserva espacio para escribir y reconocer su función. */}
      <label className="network-search">
        <span className="network-sr-only">Buscar entre mis conexiones</span>
        <SearchIcon />
        <input
          type="search"
          value={query}
          onChange={(event) => {
            latestSearchRequestRef.current += 1
            setLoading(true)
            setError('')
            setQuery(event.target.value)
          }}
          maxLength={80}
          placeholder="Buscar entre mis conexiones…"
          autoComplete="off"
        />
      </label>
      {error && <p className="network-alert">{error}</p>}
      {notice && <p className="network-success">{notice}</p>}
      {loading ? (
        <div className="network-loading" role="status">
          <span className="network-spinner" /> Cargando conexiones…
        </div>
      ) : people.length ? (
        <div className="network-person-grid">
          {people.map((person) => (
            <ConnectionCard
              key={person.id}
              person={person}
              onOpen={openProfile}
              onStartChat={onStartChat}
            />
          ))}
        </div>
      ) : (
        <section className="network-empty">
          <h2>
            {query ? 'No encontramos esa conexión' : 'Aún no tienes conexiones'}
          </h2>
          <p>
            {query
              ? 'Prueba con otro nombre o usuario.'
              : 'Participa en publicaciones o intercambia un código QR. El chat se habilita únicamente con consentimiento mutuo.'}
          </p>
        </section>
      )}
    </div>
  )
}

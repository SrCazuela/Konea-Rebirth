// La conversación conserva sus borradores y permite revisar las gestiones antes de confirmarlas.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import type { KoneaUser } from '../api/auth'
import { absoluteUploadUrl } from '../api/uploads'
import { useModalDialog } from '../hooks/useModalDialog'
import { canonicalizeAssistantHash } from '../config/assistant-navigation'
import { portalScrollBehavior } from '../config/navigation-accessibility'
import {
  cancelKucoDraft,
  clearKucoMessages,
  createKucoSupportRequest,
  createKucoTask,
  getKucoDrafts,
  getKucoMessages,
  getKucoSupportRequests,
  sendKucoMessage,
  type KucoCreateTaskAction,
  type KucoDraft,
  type KucoAiProvider,
  type KucoDraftStatus,
  type KucoMessage,
  type KucoRequestCategory,
  type KucoRequestDraft,
  type KucoSupportRequest,
  type KucoTaskDraft,
} from '../api/kuco'
import './Kuco.css'
import { AvaCalendarSync } from './AvaCalendarSync'

export type KucoProps = {
  currentUser: Pick<KoneaUser, 'displayName' | 'avatarUrl'>
  initialPanel?: KucoPanel
}

type MessageStatus = 'sent' | 'pending' | 'failed'
type VisibleMessage = KucoMessage & { status: MessageStatus }
type TaskFormState = {
  draftId: string | null
  sourceMessageId: string | null
  draft: KucoTaskDraft
}
type KucoPanel = 'conversation' | 'requests'
type IconName =
  | 'assistant'
  | 'arrow'
  | 'check'
  | 'clock'
  | 'inbox'
  | 'privacy'
  | 'refresh'
  | 'send'
  | 'sparkles'
  | 'tasks'
  | 'trash'

const quickActions = [
  {
    icon: 'tasks' as const,
    label: 'Ver mis pendientes',
    prompt: '¿Qué tareas tengo pendientes?',
  },
  {
    icon: 'clock' as const,
    label: 'Organizar mi día',
    prompt: 'Organiza mis tareas y dime por dónde debería empezar hoy.',
  },
  {
    icon: 'sparkles' as const,
    label: 'Gestionar una solicitud',
    prompt: 'Necesito ayuda para gestionar una solicitud institucional.',
  },
]

const requestCategoryLabels: Record<KucoRequestCategory, string> = {
  section_change: 'Cambio de sección',
  missing_course: 'Asignatura faltante',
  enrollment: 'Inscripción de asignaturas',
  schedule_conflict: 'Conflicto de horario',
  harassment: 'Convivencia o acoso',
  technical: 'Soporte técnico',
  financial: 'Asunto financiero',
  wellbeing: 'Bienestar estudiantil',
  other: 'Otra solicitud',
}

const requestStatusLabels = {
  pending: 'pendiente',
  reviewing: 'en revisión',
  resolved: 'resuelta',
  rejected: 'rechazada',
} as const

const requestUrgencyLabels = {
  low: 'Baja',
  medium: 'Media',
  high: 'Alta',
} as const

const timeFormatter = new Intl.DateTimeFormat('es-CL', {
  hour: '2-digit',
  minute: '2-digit',
})

const dateTimeFormatter = new Intl.DateTimeFormat('es-CL', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

// Los botones de KUCO comparten un conjunto pequeño de iconos decorativos.
function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    assistant: (
      <>
        <path d="M7 5.5h6.4a3.6 3.6 0 0 1 0 7.2H10l-3 3v-3.4A3.6 3.6 0 0 1 7 5.5Z" />
        <path d="m10 8.2 3 1.8-3 1.8V8.2Z" />
      </>
    ),
    arrow: <path d="m9 18 6-6-6-6" />,
    check: <path d="m5 12 4 4L19 6" />,
    clock: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    inbox: (
      <>
        <path d="M4 5h16v14H4z" />
        <path d="M4 14h4l2 2h4l2-2h4" />
      </>
    ),
    privacy: (
      <>
        <path d="M12 3 20 6v5.5c0 4.7-3.1 8-8 9.5-4.9-1.5-8-4.8-8-9.5V6l8-3Z" />
        <path d="m9 12 2 2 4-4" />
      </>
    ),
    refresh: (
      <>
        <path d="M20 7v5h-5M4 17v-5h5" />
        <path d="M6.1 8A7 7 0 0 1 18.5 6L20 12M4 12l1.5 6A7 7 0 0 0 18 16" />
      </>
    ),
    send: (
      <>
        <path d="m22 2-7 20-4-9-9-4 20-7Z" />
        <path d="M22 2 11 13" />
      </>
    ),
    sparkles: (
      <>
        <path d="m12 3 1.3 3.7L17 8l-3.7 1.3L12 13l-1.3-3.7L7 8l3.7-1.3L12 3Z" />
        <path d="m18.5 14 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" />
        <path d="m5 13 .7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2Z" />
      </>
    ),
    tasks: (
      <>
        <rect x="4" y="3" width="16" height="18" rx="2" />
        <path d="m8 10 1.5 1.5L12 9M8 16h8" />
      </>
    ),
    trash: (
      <>
        <path d="M4 7h16M9 7V4h6v3M6.5 7l1 14h9l1-14" />
        <path d="M10 11v6M14 11v6" />
      </>
    ),
  }

  return (
    <svg
      aria-hidden="true"
      className="kuco-icon"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      {paths[name]}
    </svg>
  )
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

// Mostramos el mensaje disponible y dejamos una explicación útil cuando el error no lo trae.
function readableError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

// La hora se presenta en formato local; una fecha inválida no rompe el mensaje.
function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : timeFormatter.format(date)
}

// Las solicitudes muestran fecha y hora; las fechas inválidas mantienen una explicación visible.
function formatDateTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Fecha no disponible'
    : dateTimeFormatter.format(date)
}

// El borrador transforma la fecha de la API al valor que espera el control local.
function toDateTimeLocal(value: string | null) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return localDate.toISOString().slice(0, 16)
}

// Completamos los campos opcionales del borrador sin convertir una sugerencia en una tarea creada.
function normalizeTaskDraft(
  value: Partial<KucoTaskDraft> | null | undefined,
): KucoTaskDraft {
  const priority = value?.priority
  return {
    title: typeof value?.title === 'string' ? value.title : '',
    description:
      typeof value?.description === 'string' ? value.description : '',
    courseName: typeof value?.courseName === 'string' ? value.courseName : null,
    dueAt: typeof value?.dueAt === 'string' ? value.dueAt : null,
    priority:
      priority === 'low' || priority === 'high' || priority === 'medium'
        ? priority
        : 'medium',
  }
}

const draftStatusLabels: Record<KucoDraftStatus, string> = {
  collecting_information: 'En preparación',
  ready_for_review: 'Listo para revisar',
  confirmed: 'Pendiente creado',
  cancelled: 'Borrador descartado',
  expired: 'Borrador vencido',
}

const taskPriorityLabels: Record<KucoTaskDraft['priority'], string> = {
  low: 'Prioridad baja',
  medium: 'Prioridad media',
  high: 'Prioridad alta',
}

// Cerrar una vista no debe presentarse como si hubiera fallado la conversación.
function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError'
}

// La identidad del asistente se mantiene igual en todos sus mensajes.
function AssistantAvatar() {
  return (
    <span className="kuco-avatar kuco-avatar--assistant" aria-hidden="true">
      <Icon name="assistant" />
    </span>
  )
}

// La foto del alumno tiene una alternativa con iniciales cuando todavía no existe.
function UserAvatar({ user }: { user: KucoProps['currentUser'] }) {
  if (user.avatarUrl) {
    return (
      <img
        className="kuco-avatar kuco-avatar--user"
        src={absoluteUploadUrl(user.avatarUrl)}
        alt=""
        aria-hidden="true"
      />
    )
  }

  return (
    <span
      className="kuco-avatar kuco-avatar--user kuco-avatar--initials"
      aria-hidden="true"
    >
      {initials(user.displayName) || 'K'}
    </span>
  )
}

// Cada solicitud reúne estado, descripción y respuestas para seguir su gestión.
function SupportRequestCard({ request }: { request: KucoSupportRequest }) {
  return (
    <article className="kuco-support-card">
      <header>
        <div>
          <span className="kuco-support-card__category">
            {requestCategoryLabels[request.category]}
          </span>
          <h4>{request.subject}</h4>
        </div>
        <span
          className={`kuco-support-status kuco-support-status--${request.status}`}
        >
          {requestStatusLabels[request.status]}
        </span>
      </header>

      <p className="kuco-support-card__description">{request.description}</p>

      {request.desiredOutcome && (
        <div className="kuco-support-card__outcome">
          <strong>Resultado esperado</strong>
          <p>{request.desiredOutcome}</p>
        </div>
      )}

      <section
        className="kuco-support-timeline"
        aria-label="Historial de la solicitud"
      >
        <h5>Seguimiento</h5>
        <ol>
          {request.timeline.map((event) => {
            const isStudent =
              event.actor?.role === 'student' ||
              event.actor?.role === 'professor'
            const actorName = !event.actor
              ? 'Cuenta eliminada'
              : isStudent
                ? 'Tú'
                : event.actor.displayName
            const eventLabel =
              event.type === 'created'
                ? 'Solicitud enviada'
                : event.type === 'response'
                  ? 'Respuesta del equipo'
                  : `Estado: ${requestStatusLabels[event.toStatus]}`
            return (
              <li key={event.id}>
                <span className="kuco-support-timeline__dot" />
                <div>
                  <header>
                    <strong>{eventLabel}</strong>
                    <time dateTime={event.createdAt}>
                      {formatDateTime(event.createdAt)}
                    </time>
                  </header>
                  <span className="kuco-support-timeline__actor">
                    {actorName}
                    {event.fromStatus && (
                      <>
                        {' '}
                        · de {requestStatusLabels[event.fromStatus]} a{' '}
                        {requestStatusLabels[event.toStatus]}
                      </>
                    )}
                  </span>
                  {event.note && <p>{event.note}</p>}
                </div>
              </li>
            )
          })}
        </ol>
      </section>

      <footer>
        <span
          className={`kuco-support-urgency kuco-support-urgency--${request.urgency}`}
        >
          Urgencia {requestUrgencyLabels[request.urgency].toLowerCase()}
        </span>
        <span>Creada el {formatDateTime(request.createdAt)}</span>
        {request.updatedAt !== request.createdAt && (
          <span>Actualizada el {formatDateTime(request.updatedAt)}</span>
        )}
      </footer>
    </article>
  )
}

// La tarjeta distingue un borrador revisable de uno confirmado, descartado o vencido.
function TaskDraftCard({
  draft,
  status,
  onReview,
  onDiscard,
  discarding = false,
}: {
  draft: KucoTaskDraft
  status: KucoDraftStatus
  onReview?: () => void
  onDiscard?: () => void
  discarding?: boolean
}) {
  const canReview = status === 'ready_for_review' && Boolean(onReview)
  const canDiscard =
    (status === 'ready_for_review' || status === 'collecting_information') &&
    Boolean(onDiscard)

  return (
    <article
      className={`kuco-task-draft-card kuco-task-draft-card--${status}`}
      aria-label={`${draftStatusLabels[status]}: ${draft.title || 'pendiente sin título'}`}
    >
      <header>
        <span className="kuco-task-draft-card__mark" aria-hidden="true">
          <Icon name={status === 'confirmed' ? 'check' : 'tasks'} />
        </span>
        <div>
          <p className="kuco-task-draft-card__eyebrow">
            {status === 'ready_for_review'
              ? 'Borrador guardado'
              : draftStatusLabels[status]}
          </p>
          <h4>{draft.title || 'Pendiente sin título'}</h4>
        </div>
        <span className="kuco-task-draft-card__status">
          {draftStatusLabels[status]}
        </span>
      </header>

      {draft.description && (
        <p className="kuco-task-draft-card__description">{draft.description}</p>
      )}

      <div className="kuco-task-draft-card__details">
        {draft.courseName && <span>{draft.courseName}</span>}
        <span>{taskPriorityLabels[draft.priority]}</span>
        {draft.dueAt && <span>Para el {formatDateTime(draft.dueAt)}</span>}
      </div>

      {status === 'collecting_information' && (
        <p className="kuco-task-draft-card__note">
          KUCO aún está reuniendo los datos necesarios para habilitar la
          revisión.
        </p>
      )}

      {(canReview || canDiscard) && (
        <footer>
          {canReview && (
            <button
              type="button"
              className="kuco-task-draft-card__review"
              onClick={onReview}
            >
              <Icon name="check" />
              Revisar y crear
            </button>
          )}
          {canDiscard && (
            <button
              type="button"
              className="kuco-task-draft-card__discard"
              onClick={onDiscard}
              disabled={discarding}
            >
              <Icon name="trash" />
              {discarding ? 'Descartando…' : 'Descartar'}
            </button>
          )}
        </footer>
      )}
    </article>
  )
}

// Conversación, borradores y solicitudes se coordinan sin enviar una gestión hasta la confirmación del usuario.
export function Kuco({
  currentUser,
  initialPanel = 'conversation',
}: KucoProps) {
  const [activePanel, setActivePanel] = useState<KucoPanel>(initialPanel)
  const [aboutExpanded, setAboutExpanded] = useState(false)
  const [messages, setMessages] = useState<VisibleMessage[]>([])
  const [aiProvider, setAiProvider] = useState<KucoAiProvider | null>(null)
  const [draft, setDraft] = useState('')
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState('')
  const [sending, setSending] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [openTaskCount, setOpenTaskCount] = useState<number | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [requestForm, setRequestForm] = useState<{
    sourceMessageId: string
    draft: KucoRequestDraft
  } | null>(null)
  const [requestSubmitting, setRequestSubmitting] = useState(false)
  const [requestError, setRequestError] = useState('')
  const [supportRequests, setSupportRequests] = useState<KucoSupportRequest[]>(
    [],
  )
  const [requestsLoading, setRequestsLoading] = useState(false)
  const [requestsRefreshing, setRequestsRefreshing] = useState(false)
  const [requestsError, setRequestsError] = useState('')
  const [requestsLoaded, setRequestsLoaded] = useState(false)
  const [taskForm, setTaskForm] = useState<TaskFormState | null>(null)
  const [taskSubmitting, setTaskSubmitting] = useState(false)
  const requestDialogRef = useModalDialog<HTMLDivElement>({
    open: Boolean(requestForm),
    onClose: () => setRequestForm(null),
    closeDisabled: requestSubmitting,
  })
  const taskDialogRef = useModalDialog<HTMLDivElement>({
    open: Boolean(taskForm),
    onClose: () => setTaskForm(null),
    closeDisabled: taskSubmitting,
  })
  const [taskError, setTaskError] = useState('')
  const [taskDrafts, setTaskDrafts] = useState<KucoDraft[]>([])
  const [draftsLoading, setDraftsLoading] = useState(true)
  const [draftsError, setDraftsError] = useState('')
  const [discardingDraftId, setDiscardingDraftId] = useState<string | null>(
    null,
  )
  const viewportRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const requestsLoadedRef = useRef(false)
  const requestsRequestRef = useRef(0)

  // La lista de borradores se puede recuperar sin reconstruirla a partir del texto de los mensajes.
  const loadTaskDrafts = useCallback(async (signal?: AbortSignal) => {
    setDraftsError('')
    try {
      const items = await getKucoDrafts(signal)
      if (!signal?.aborted) setTaskDrafts(items)
    } catch (error) {
      if (!isAbortError(error)) {
        setDraftsError(
          readableError(error, 'No pudimos recuperar tus borradores.'),
        )
      }
    } finally {
      if (!signal?.aborted) setDraftsLoading(false)
    }
  }, [])

  // La navegación del navegador conserva el panel correcto al volver atrás o abrir un enlace guardado.
  useEffect(() => {
    // Los enlaces directos conservan la pestaña de conversación o solicitudes que se pidió abrir.
    const syncPanelWithHash = () =>
      setActivePanel(
        canonicalizeAssistantHash(window.location.hash) === '#kuco-requests'
          ? 'requests'
          : 'conversation',
      )
    window.addEventListener('hashchange', syncPanelWithHash)
    window.addEventListener('popstate', syncPanelWithHash)
    return () => {
      window.removeEventListener('hashchange', syncPanelWithHash)
      window.removeEventListener('popstate', syncPanelWithHash)
    }
  }, [])

  // El reintento del historial conserva un aviso propio, independiente del envío de mensajes.
  const loadHistory = useCallback(async (signal?: AbortSignal) => {
    setHistoryLoading(true)
    setHistoryError('')
    try {
      const history = await getKucoMessages(signal)
      setMessages(
        history.messages.map((message) => ({ ...message, status: 'sent' })),
      )
      setOpenTaskCount(history.openTaskCount)
      setAiProvider(history.aiProvider)
    } catch (error) {
      if (!isAbortError(error)) {
        setHistoryError(
          readableError(error, 'No pudimos recuperar tu conversación.'),
        )
      }
    } finally {
      if (!signal?.aborted) setHistoryLoading(false)
    }
  }, [])

  // La primera carga cancela su lectura si el usuario abandona la conversación.
  useEffect(() => {
    const controller = new AbortController()
    getKucoMessages(controller.signal)
      .then((history) => {
        setMessages(
          history.messages.map((message) => ({ ...message, status: 'sent' })),
        )
        setOpenTaskCount(history.openTaskCount)
        setAiProvider(history.aiProvider)
      })
      .catch((error: unknown) => {
        if (!isAbortError(error)) {
          setHistoryError(
            readableError(error, 'No pudimos recuperar tu conversación.'),
          )
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setHistoryLoading(false)
      })
    return () => controller.abort()
  }, [])

  // Los borradores se recuperan por separado para que sigan disponibles aunque el historial falle.
  useEffect(() => {
    const controller = new AbortController()
    const initialLoad = window.setTimeout(
      () => void loadTaskDrafts(controller.signal),
      0,
    )
    return () => {
      controller.abort()
      window.clearTimeout(initialLoad)
    }
  }, [loadTaskDrafts])

  // Cada lectura de solicitudes tiene una versión; una respuesta vieja no reemplaza una más reciente.
  const loadSupportRequests = useCallback(
    async (options: { signal?: AbortSignal; silent?: boolean } = {}) => {
      const { signal, silent = false } = options
      const requestId = ++requestsRequestRef.current
      if (silent || requestsLoadedRef.current) setRequestsRefreshing(true)
      else setRequestsLoading(true)
      setRequestsError('')

      try {
        const items = await getKucoSupportRequests(signal)
        if (signal?.aborted || requestId !== requestsRequestRef.current) return

        requestsLoadedRef.current = true
        setRequestsLoaded(true)
        setSupportRequests(items)
        const statuses = new Map(items.map((item) => [item.id, item.status]))
        setMessages((current) =>
          current.map((message) => {
            if (!message.request) return message
            const status = statuses.get(message.request.id)
            return status && status !== message.request.status
              ? { ...message, request: { ...message.request, status } }
              : message
          }),
        )
      } catch (error) {
        if (!isAbortError(error) && requestId === requestsRequestRef.current) {
          setRequestsError(
            readableError(error, 'No pudimos recuperar tus solicitudes.'),
          )
        }
      } finally {
        if (!signal?.aborted && requestId === requestsRequestRef.current) {
          setRequestsLoading(false)
          setRequestsRefreshing(false)
        }
      }
    },
    [],
  )

  // Sólo sondeamos las solicitudes mientras su pestaña está abierta.
  useEffect(() => {
    if (activePanel !== 'requests') return

    const controller = new AbortController()
    const initialRefresh = window.setTimeout(
      () => void loadSupportRequests({ signal: controller.signal }),
      0,
    )
    // El seguimiento de solicitudes sólo consulta mientras la página está visible.
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadSupportRequests({ silent: true })
      }
    }
    const interval = window.setInterval(refreshIfVisible, 15_000)
    window.addEventListener('focus', refreshIfVisible)
    document.addEventListener('visibilitychange', refreshIfVisible)

    return () => {
      controller.abort()
      window.clearTimeout(initialRefresh)
      window.clearInterval(interval)
      window.removeEventListener('focus', refreshIfVisible)
      document.removeEventListener('visibilitychange', refreshIfVisible)
    }
  }, [activePanel, loadSupportRequests])

  // El desplazamiento lleva al mensaje reciente al abrir la conversación o terminar de cargarla.
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || historyLoading || activePanel !== 'conversation') return
    viewport.scrollTo({
      top: viewport.scrollHeight,
      behavior: portalScrollBehavior(),
    })
  }, [activePanel, historyLoading, messages, sending, taskDrafts])

  // El texto se limita y se muestra como envío pendiente hasta recibir la respuesta del asistente.
  const sendPrompt = async (rawContent: string) => {
    const content = rawContent.trim()
    if (!content || sending || content.length > 2_000) return

    const temporaryId = `pending-${crypto.randomUUID()}`
    const optimisticMessage: VisibleMessage = {
      id: temporaryId,
      role: 'user',
      content,
      action: null,
      request: null,
      createdAt: new Date().toISOString(),
      status: 'pending',
    }

    setDraft('')
    setAnnouncement('Enviando mensaje a KUCO.')
    setMessages((current) => [...current, optimisticMessage])
    setSending(true)

    try {
      const reply = await sendKucoMessage(content)
      setMessages((current) => [
        ...current.filter((message) => message.id !== temporaryId),
        { ...reply.userMessage, status: 'sent' },
        { ...reply.assistantMessage, status: 'sent' },
      ])
      setOpenTaskCount(reply.openTaskCount)
      setAiProvider(reply.aiProvider)
      setAnnouncement('KUCO respondió tu mensaje.')
      void loadTaskDrafts()
    } catch (error) {
      setMessages((current) =>
        current.map((message) =>
          message.id === temporaryId
            ? { ...message, status: 'failed' }
            : message,
        ),
      )
      setAnnouncement(
        readableError(error, 'No pudimos enviar el mensaje a KUCO.'),
      )
    } finally {
      setSending(false)
      window.setTimeout(() => composerRef.current?.focus(), 0)
    }
  }

  // El formulario y el teclado utilizan el mismo envío del mensaje.
  const submitMessage = (event?: FormEvent) => {
    event?.preventDefault()
    void sendPrompt(draft)
  }

  // La pestaña elegida actualiza también el enlace para poder volver a ella.
  const selectPanel = (panel: KucoPanel) => {
    const nextHash = panel === 'requests' ? '#kuco-requests' : '#kuco'
    if (window.location.hash !== nextHash) {
      window.history.pushState(null, '', nextHash)
    }
    setActivePanel(panel)
  }

  // Enter envía y Shift+Enter conserva el salto de línea, respetando la composición del teclado.
  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault()
      submitMessage()
    }
  }

  // Un mensaje fallido se retira antes de reenviarlo para no dejar dos copias visibles.
  const retryMessage = (message: VisibleMessage) => {
    setMessages((current) =>
      current.filter((currentMessage) => currentMessage.id !== message.id),
    )
    void sendPrompt(message.content)
  }

  // Descartar un fallo sólo limpia esa tarjeta de la conversación local.
  const dismissFailedMessage = (messageId: string) => {
    setMessages((current) =>
      current.filter((message) => message.id !== messageId),
    )
  }

  // El formulario se abre únicamente cuando el mensaje trae una acción de solicitud válida.
  const openRequestForm = (message: VisibleMessage) => {
    if (message.action?.type !== 'manage_request' || message.request) return
    setRequestError('')
    setRequestForm({
      sourceMessageId: message.id,
      draft: { ...message.action.draft },
    })
  }

  // Los cambios del usuario se mantienen en el borrador editable antes de enviarlo.
  const updateRequestDraft = <Field extends keyof KucoRequestDraft>(
    field: Field,
    value: KucoRequestDraft[Field],
  ) => {
    setRequestForm((current) =>
      current
        ? { ...current, draft: { ...current.draft, [field]: value } }
        : current,
    )
  }

  // Abrimos una copia editable del pendiente sugerido y conservamos su referencia de confirmación.
  const openTaskForm = ({
    draftId,
    sourceMessageId,
    draft: taskDraft,
  }: TaskFormState) => {
    setTaskError('')
    setTaskForm({
      draftId,
      sourceMessageId,
      draft: {
        ...taskDraft,
        dueAt: toDateTimeLocal(taskDraft.dueAt),
      },
    })
  }

  // Descartar requiere confirmación y espera a que el servidor invalide el borrador.
  const discardTaskDraft = async (draftItem: KucoDraft) => {
    if (discardingDraftId) return
    const confirmed = window.confirm(
      `¿Quieres descartar el borrador “${normalizeTaskDraft(draftItem.payload).title || 'sin título'}”?`,
    )
    if (!confirmed) return

    setDiscardingDraftId(draftItem.id)
    setDraftsError('')
    try {
      const cancelledDraft = await cancelKucoDraft(draftItem.id)
      setTaskDrafts((current) =>
        current.map((item) =>
          item.id === draftItem.id
            ? {
                ...item,
                ...cancelledDraft,
                status: 'cancelled',
                updatedAt:
                  cancelledDraft?.updatedAt ?? new Date().toISOString(),
              }
            : item,
        ),
      )
      setMessages((current) =>
        current.map((message) =>
          message.action?.type === 'create_task' &&
          (message.action.draftId === draftItem.id ||
            (!message.action.draftId &&
              message.id === draftItem.sourceMessageId))
            ? {
                ...message,
                action: {
                  ...message.action,
                  draftId: draftItem.id,
                  draftStatus: 'cancelled',
                },
              }
            : message,
        ),
      )
      setAnnouncement('Borrador descartado. No se creó ningún pendiente.')
    } catch (error) {
      const message = readableError(error, 'No pudimos descartar el borrador.')
      setDraftsError(message)
      setAnnouncement(message)
    } finally {
      setDiscardingDraftId(null)
    }
  }

  // La edición del formulario no modifica el borrador original que llegó en el mensaje.
  const updateTaskDraft = <Field extends keyof KucoTaskDraft>(
    field: Field,
    value: KucoTaskDraft[Field],
  ) => {
    setTaskForm((current) =>
      current
        ? { ...current, draft: { ...current.draft, [field]: value } }
        : current,
    )
  }

  // La creación del pendiente envía los datos revisados junto con el borrador que los originó.
  const submitTask = async (event: FormEvent) => {
    event.preventDefault()
    if (!taskForm || taskSubmitting) return

    setTaskSubmitting(true)
    setTaskError('')
    try {
      const dueDate = taskForm.draft.dueAt
        ? new Date(taskForm.draft.dueAt)
        : null
      if (dueDate && Number.isNaN(dueDate.getTime())) {
        setTaskError('La fecha del pendiente no es válida.')
        return
      }

      const createdTask = await createKucoTask(
        {
          draftId: taskForm.draftId,
          sourceMessageId: taskForm.sourceMessageId,
        },
        {
          ...taskForm.draft,
          title: taskForm.draft.title.trim(),
          description: taskForm.draft.description.trim(),
          courseName: taskForm.draft.courseName?.trim() || null,
          dueAt: dueDate?.toISOString() ?? null,
        },
      )
      setMessages((current) =>
        current.map((message) => {
          if (
            message.action?.type !== 'create_task' ||
            !(
              (taskForm.draftId &&
                message.action.draftId === taskForm.draftId) ||
              (!taskForm.draftId && message.id === taskForm.sourceMessageId)
            )
          ) {
            return message
          }
          return {
            ...message,
            action: {
              ...message.action,
              draftStatus: 'confirmed',
              task: createdTask,
            },
          }
        }),
      )
      if (taskForm.draftId) {
        setTaskDrafts((current) =>
          current.map((item) =>
            item.id === taskForm.draftId
              ? {
                  ...item,
                  status: 'confirmed',
                  completedResourceId: createdTask.id,
                  updatedAt: new Date().toISOString(),
                }
              : item,
          ),
        )
      }
      setOpenTaskCount((current) => (current ?? 0) + 1)
      setTaskForm(null)
      setAnnouncement(
        'Pendiente creado. Ya está disponible en tu espacio académico.',
      )
    } catch (error) {
      setTaskError(readableError(error, 'No pudimos crear el pendiente.'))
    } finally {
      setTaskSubmitting(false)
    }
  }

  // Confirmar convierte el formulario revisado en una solicitud y bloquea un doble envío.
  const submitSupportRequest = async (event: FormEvent) => {
    event.preventDefault()
    if (!requestForm || requestSubmitting) return

    setRequestSubmitting(true)
    setRequestError('')
    try {
      const createdRequest = await createKucoSupportRequest(
        requestForm.sourceMessageId,
        requestForm.draft,
      )
      setMessages((current) =>
        current.map((message) =>
          message.id === requestForm.sourceMessageId
            ? {
                ...message,
                request: {
                  id: createdRequest.id,
                  status: createdRequest.status,
                },
              }
            : message,
        ),
      )
      setSupportRequests((current) => [
        createdRequest,
        ...current.filter((item) => item.id !== createdRequest.id),
      ])
      setRequestForm(null)
      setAnnouncement(
        'Solicitud enviada. El equipo institucional ya puede revisarla.',
      )
    } catch (error) {
      setRequestError(readableError(error, 'No pudimos enviar la solicitud.'))
    } finally {
      setRequestSubmitting(false)
    }
  }

  // Borrar el historial exige una decisión explícita y actualiza los borradores que dependían de él.
  const clearHistory = async () => {
    const confirmed = window.confirm(
      '¿Quieres borrar toda tu conversación con KUCO? Esta acción no se puede deshacer.',
    )
    if (!confirmed) return

    setClearing(true)
    setAnnouncement('Borrando historial de KUCO.')
    try {
      const result = await clearKucoMessages()
      setMessages([])
      setAnnouncement(
        result.deletedCount > 0
          ? 'Historial de KUCO eliminado.'
          : 'El historial ya estaba vacío.',
      )
    } catch (error) {
      setAnnouncement(
        readableError(error, 'No pudimos borrar el historial de KUCO.'),
      )
    } finally {
      setClearing(false)
    }
  }

  const firstName =
    currentUser.displayName.trim().split(/\s+/)[0] || currentUser.displayName
  const hasMessages = messages.length > 0
  // Las solicitudes con novedades recientes se presentan primero.
  const byRecentUpdate = (
    left: KucoSupportRequest,
    right: KucoSupportRequest,
  ) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()
  const activeRequests = supportRequests
    .filter(
      (request) =>
        request.status === 'pending' || request.status === 'reviewing',
    )
    .sort(byRecentUpdate)
  const finishedRequests = supportRequests
    .filter(
      (request) =>
        request.status === 'resolved' || request.status === 'rejected',
    )
    .sort(byRecentUpdate)

  const storedDraftById = new Map(taskDrafts.map((item) => [item.id, item]))
  const storedDraftBySourceMessageId = new Map(
    taskDrafts
      .filter((item) => item.sourceMessageId)
      .map((item) => [item.sourceMessageId as string, item]),
  )
  const messageTaskDrafts = new Map<
    string,
    {
      action: KucoCreateTaskAction
      draftId: string | null
      sourceMessageId: string
      draft: KucoTaskDraft
      status: KucoDraftStatus
      persistentDraft: KucoDraft | null
    }
  >()
  const latestMessageIdByDraftId = new Map<string, string>()
  const linkedDraftIds = new Set<string>()

  messages.forEach((message) => {
    if (message.action?.type !== 'create_task') return
    const action = message.action
    const persistentDraft = action.draftId
      ? (storedDraftById.get(action.draftId) ?? null)
      : (storedDraftBySourceMessageId.get(message.id) ?? null)
    const draftId = action.draftId ?? persistentDraft?.id ?? null
    const status = action.task
      ? 'confirmed'
      : (persistentDraft?.status ?? action.draftStatus ?? 'ready_for_review')
    const resolved = {
      action,
      draftId,
      sourceMessageId: message.id,
      draft: normalizeTaskDraft({
        ...action.draft,
        ...persistentDraft?.payload,
      }),
      status,
      persistentDraft,
    }
    messageTaskDrafts.set(message.id, resolved)
    if (draftId) {
      linkedDraftIds.add(draftId)
      latestMessageIdByDraftId.set(draftId, message.id)
    }
  })

  const orphanTaskDrafts = taskDrafts
    .filter((item) => item.kind === 'task' && !linkedDraftIds.has(item.id))
    .sort(
      (left, right) =>
        new Date(left.updatedAt).getTime() -
        new Date(right.updatedAt).getTime(),
    )
  const hasConversationContent = hasMessages || orphanTaskDrafts.length > 0
  const providerLabel =
    aiProvider === 'openai'
      ? 'IA OpenAI'
      : aiProvider === 'ollama'
        ? 'IA local · Ollama'
        : aiProvider === 'local'
          ? 'Reglas locales'
          : 'Comprobando IA'
  const providerPrivacyCopy =
    aiProvider === 'openai'
      ? 'Para responder, KUCO envía a OpenAI el contexto reciente necesario. Evita incluir contraseñas, documentos o datos sensibles.'
      : aiProvider === 'ollama'
        ? 'Las respuestas de IA se procesan con Ollama en este equipo; los borradores siguen guardándose en Konea.'
        : 'KUCO usa reglas de Konea en este servidor. Tú siempre revisas y confirmas antes de crear o enviar algo.'

  // El botón depende del estado persistido del borrador, no de lo que diga el texto del asistente.
  const renderTaskMessageAction = (message: VisibleMessage) => {
    const resolved = messageTaskDrafts.get(message.id)
    if (!resolved) return null
    if (
      resolved.draftId &&
      latestMessageIdByDraftId.get(resolved.draftId) !== message.id
    ) {
      return null
    }

    const isPersistent = Boolean(
      resolved.draftId || resolved.action.draftStatus,
    )
    if (!isPersistent) {
      return resolved.action.task ? (
        <span className="kuco-request-sent">
          <Icon name="check" /> Pendiente creado
        </span>
      ) : (
        <button
          type="button"
          onClick={() =>
            openTaskForm({
              draftId: null,
              sourceMessageId: message.id,
              draft: resolved.draft,
            })
          }
        >
          <Icon name="tasks" />
          {resolved.action.label}
        </button>
      )
    }

    const persistentDraft =
      resolved.persistentDraft ??
      (resolved.draftId
        ? {
            id: resolved.draftId,
            kind: 'task',
            status: resolved.status,
            payload: resolved.draft,
            sourceMessageId: message.id,
            completedResourceId: resolved.action.task?.id ?? null,
            expiresAt: null,
            createdAt: message.createdAt,
            updatedAt: message.createdAt,
          }
        : null)

    return (
      <TaskDraftCard
        draft={resolved.draft}
        status={resolved.status}
        onReview={
          resolved.status === 'ready_for_review'
            ? () =>
                openTaskForm({
                  draftId: resolved.draftId,
                  sourceMessageId: message.id,
                  draft: resolved.draft,
                })
            : undefined
        }
        onDiscard={
          persistentDraft &&
          (resolved.status === 'ready_for_review' ||
            resolved.status === 'collecting_information')
            ? () => void discardTaskDraft(persistentDraft)
            : undefined
        }
        discarding={discardingDraftId === resolved.draftId}
      />
    )
  }

  return (
    <section className="kuco-layout" aria-label="Asistente académico KUCO">
      <aside className={`kuco-about${aboutExpanded ? ' is-expanded' : ''}`}>
        <div className="kuco-about__identity">
          <span className="kuco-about__mark" aria-hidden="true">
            <Icon name="assistant" />
          </span>
          <div>
            <span className="kuco-mode-pill">
              <span aria-hidden="true" />
              {providerLabel}
            </span>
            <h2>KUCO</h2>
            <p>Tu compañero para organizar la vida académica.</p>
          </div>
        </div>

        <button
          type="button"
          className="kuco-about__toggle"
          aria-expanded={aboutExpanded}
          aria-controls="kuco-about-tools"
          onClick={() => setAboutExpanded((expanded) => !expanded)}
        >
          <Icon name="sparkles" />
          <span>{aboutExpanded ? 'Cerrar herramientas' : 'Herramientas'}</span>
          <Icon name="arrow" />
        </button>

        <div className="kuco-about__tools" id="kuco-about-tools">
          <div className="kuco-privacy-card">
            <span className="kuco-privacy-card__icon">
              <Icon name="privacy" />
            </span>
            <div>
              <strong>Privado por diseño</strong>
              <p>{providerPrivacyCopy}</p>
            </div>
          </div>

          <AvaCalendarSync />

          {/* Los accesos rápidos permiten iniciar acciones desde preguntas concretas. */}
          <div className="kuco-actions" aria-labelledby="kuco-actions-title">
            <span id="kuco-actions-title">Acciones rápidas</span>
            {quickActions.map((action) => (
              <button
                type="button"
                key={action.label}
                onClick={() => {
                  selectPanel('conversation')
                  void sendPrompt(action.prompt)
                }}
                disabled={sending || historyLoading}
              >
                <span className="kuco-actions__icon">
                  <Icon name={action.icon} />
                </span>
                <span>{action.label}</span>
                <Icon name="arrow" />
              </button>
            ))}
          </div>

          <p className="kuco-about__note">
            KUCO organiza tu carga académica y prepara formularios, pero no
            realiza tus trabajos ni hace gestiones sin tu confirmación.
          </p>
        </div>
      </aside>

      <div className="kuco-chat">
        <header className="kuco-chat__header">
          <div className="kuco-chat__status">
            <AssistantAvatar />
            <span>
              <strong>KUCO</strong>
              <small>
                <span aria-hidden="true" />
                Asistente disponible
              </small>
            </span>
          </div>
          {/* Conversación y solicitudes conservan la pestaña activa reconocible. */}
          <div
            className="kuco-view-tabs"
            role="tablist"
            aria-label="Secciones de KUCO"
          >
            <button
              id="kuco-conversation-tab"
              type="button"
              role="tab"
              aria-selected={activePanel === 'conversation'}
              aria-controls="kuco-conversation-panel"
              className={activePanel === 'conversation' ? 'is-active' : ''}
              onClick={() => selectPanel('conversation')}
            >
              Conversación
            </button>
            <button
              id="kuco-requests-tab"
              type="button"
              role="tab"
              aria-selected={activePanel === 'requests'}
              aria-controls="kuco-requests-panel"
              className={activePanel === 'requests' ? 'is-active' : ''}
              onClick={() => selectPanel('requests')}
            >
              Mis solicitudes
              {activeRequests.length > 0 && (
                <span
                  aria-label={`${activeRequests.length} solicitudes activas`}
                >
                  {activeRequests.length > 99 ? '99+' : activeRequests.length}
                </span>
              )}
            </button>
          </div>
          <div className="kuco-chat__header-actions">
            {openTaskCount !== null && (
              <span className="kuco-task-count">
                {openTaskCount} {openTaskCount === 1 ? 'tarea' : 'tareas'}
              </span>
            )}
            {activePanel === 'conversation' ? (
              <button
                className="kuco-clear-button"
                type="button"
                onClick={() => void clearHistory()}
                disabled={!hasMessages || clearing || sending}
                aria-label="Borrar historial de KUCO"
              >
                <Icon name="trash" />
                <span>{clearing ? 'Borrando…' : 'Borrar historial'}</span>
              </button>
            ) : (
              <button
                className="kuco-refresh-button"
                type="button"
                onClick={() => void loadSupportRequests({ silent: true })}
                disabled={requestsLoading || requestsRefreshing}
              >
                <Icon name="refresh" />
                <span>
                  {requestsRefreshing ? 'Actualizando…' : 'Actualizar'}
                </span>
              </button>
            )}
          </div>
        </header>

        {activePanel === 'conversation' && (
          <>
            {/* El historial desplaza sus mensajes sin mover el compositor. */}
            <div
              id="kuco-conversation-panel"
              role="tabpanel"
              aria-labelledby="kuco-conversation-tab"
              className="kuco-messages"
              ref={viewportRef}
              aria-live="polite"
              aria-relevant="additions"
              aria-label="Conversación con KUCO"
            >
              {historyLoading || draftsLoading ? (
                <div className="kuco-loading-history" role="status">
                  <span className="kuco-loading-history__mark">
                    <Icon name="assistant" />
                  </span>
                  <span className="kuco-loading-history__line" />
                  <span className="kuco-loading-history__line kuco-loading-history__line--short" />
                  <span className="kuco-sr-only">Cargando conversación…</span>
                </div>
              ) : historyError && !hasConversationContent ? (
                <div className="kuco-history-error" role="alert">
                  <span>
                    <Icon name="refresh" />
                  </span>
                  <h3>No pudimos abrir tu conversación</h3>
                  <p>{historyError}</p>
                  <button type="button" onClick={() => void loadHistory()}>
                    <Icon name="refresh" />
                    Intentar nuevamente
                  </button>
                </div>
              ) : !hasConversationContent ? (
                <div className="kuco-welcome">
                  <span className="kuco-welcome__mark">
                    <Icon name="sparkles" />
                  </span>
                  <p className="kuco-welcome__eyebrow">Asistente Konea</p>
                  <h3>¡Hola, {firstName}!</h3>
                  <p>
                    Puedo revisar tus pendientes y preparar una solicitud
                    editable cuando necesites ayuda institucional.
                  </p>
                  <div className="kuco-suggestions" aria-label="Sugerencias">
                    {quickActions.slice(0, 2).map((action) => (
                      <button
                        type="button"
                        key={action.prompt}
                        onClick={() => void sendPrompt(action.prompt)}
                        disabled={sending}
                      >
                        {action.prompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {messages.map((message) => (
                    <article
                      className={`kuco-message kuco-message--${message.role}${message.status === 'failed' ? ' kuco-message--failed' : ''}`}
                      key={message.id}
                    >
                      {message.role === 'assistant' ? (
                        <AssistantAvatar />
                      ) : (
                        <UserAvatar user={currentUser} />
                      )}
                      <div className="kuco-message__column">
                        <div className="kuco-message__meta">
                          <strong>
                            {message.role === 'assistant'
                              ? 'KUCO'
                              : currentUser.displayName}
                          </strong>
                          {message.status === 'pending' ? (
                            <span>Enviando…</span>
                          ) : (
                            <time dateTime={message.createdAt}>
                              {formatTime(message.createdAt)}
                            </time>
                          )}
                        </div>
                        <div className="kuco-message__bubble">
                          <p>{message.content}</p>
                        </div>
                        {message.action && message.status === 'sent' && (
                          <div className="kuco-message__request-action">
                            {message.action.type === 'manage_request' ? (
                              message.request ? (
                                <span className="kuco-request-sent">
                                  <Icon name="privacy" />
                                  Solicitud enviada ·{' '}
                                  {requestStatusLabels[message.request.status]}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => openRequestForm(message)}
                                >
                                  <Icon name="tasks" />
                                  {message.action.label}
                                </button>
                              )
                            ) : (
                              renderTaskMessageAction(message)
                            )}
                          </div>
                        )}
                        {message.status === 'failed' && (
                          <div className="kuco-message__failure" role="alert">
                            <span>No se pudo enviar.</span>
                            <button
                              type="button"
                              onClick={() => retryMessage(message)}
                              disabled={sending}
                            >
                              <Icon name="refresh" />
                              Reintentar
                            </button>
                            <button
                              type="button"
                              onClick={() => dismissFailedMessage(message.id)}
                              disabled={sending}
                            >
                              Descartar
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  ))}

                  {orphanTaskDrafts.length > 0 && (
                    <section
                      className="kuco-orphan-drafts"
                      aria-labelledby="kuco-saved-drafts-title"
                    >
                      <header>
                        <Icon name="tasks" />
                        <div>
                          <h3 id="kuco-saved-drafts-title">
                            Borradores guardados
                          </h3>
                          <p>
                            Se mantienen disponibles aunque borres la
                            conversación.
                          </p>
                        </div>
                      </header>
                      <div className="kuco-orphan-drafts__list">
                        {orphanTaskDrafts.map((item) => {
                          const taskDraft = normalizeTaskDraft(item.payload)
                          return (
                            <TaskDraftCard
                              key={item.id}
                              draft={taskDraft}
                              status={item.status}
                              onReview={
                                item.status === 'ready_for_review'
                                  ? () =>
                                      openTaskForm({
                                        draftId: item.id,
                                        sourceMessageId: item.sourceMessageId,
                                        draft: taskDraft,
                                      })
                                  : undefined
                              }
                              onDiscard={
                                item.status === 'ready_for_review' ||
                                item.status === 'collecting_information'
                                  ? () => void discardTaskDraft(item)
                                  : undefined
                              }
                              discarding={discardingDraftId === item.id}
                            />
                          )
                        })}
                      </div>
                    </section>
                  )}
                </>
              )}

              {draftsError && (
                <div className="kuco-drafts-error" role="alert">
                  <span>{draftsError}</span>
                  <button type="button" onClick={() => void loadTaskDrafts()}>
                    Reintentar
                  </button>
                </div>
              )}

              {sending && (
                <div className="kuco-typing" role="status">
                  <AssistantAvatar />
                  <span className="kuco-typing__bubble">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className="kuco-sr-only">KUCO está escribiendo…</span>
                </div>
              )}
            </div>

            {/* Texto y envío permanecen juntos al pie de la conversación. */}
            <form className="kuco-composer" onSubmit={submitMessage}>
              <label className="kuco-sr-only" htmlFor="kuco-message-input">
                Escribe un mensaje para KUCO
              </label>
              <div className="kuco-composer__field">
                <textarea
                  id="kuco-message-input"
                  ref={composerRef}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={handleComposerKeyDown}
                  placeholder="¿Qué necesitas organizar?"
                  maxLength={2_000}
                  rows={1}
                  disabled={historyLoading || clearing}
                />
                <button
                  type="submit"
                  disabled={
                    !draft.trim() || sending || historyLoading || clearing
                  }
                  aria-label="Enviar mensaje"
                >
                  <Icon name="send" />
                </button>
              </div>
              <div className="kuco-composer__hint">
                <span>
                  <Icon name="privacy" />
                  Ninguna solicitud se envía sin tu confirmación
                </span>
                <span>{draft.length}/2000</span>
              </div>
            </form>
          </>
        )}

        {activePanel === 'requests' && (
          <div
            id="kuco-requests-panel"
            className="kuco-requests-panel"
            role="tabpanel"
            aria-labelledby="kuco-requests-tab"
          >
            <header className="kuco-requests-panel__intro">
              <div>
                <span>Seguimiento institucional</span>
                <h3>Mis solicitudes</h3>
                <p>
                  Aquí puedes revisar qué solicitudes siguen activas y cuáles ya
                  fueron atendidas.
                </p>
              </div>
              <span className="kuco-requests-panel__total">
                {supportRequests.length}{' '}
                {supportRequests.length === 1 ? 'solicitud' : 'solicitudes'}
              </span>
            </header>

            {requestsLoading && !requestsLoaded ? (
              <div className="kuco-requests-state" role="status">
                <span className="kuco-loading-history__mark">
                  <Icon name="inbox" />
                </span>
                <p>Cargando tus solicitudes…</p>
              </div>
            ) : requestsError && supportRequests.length === 0 ? (
              <div className="kuco-requests-state" role="alert">
                <span>
                  <Icon name="refresh" />
                </span>
                <h4>No pudimos cargar tus solicitudes</h4>
                <p>{requestsError}</p>
                <button
                  type="button"
                  onClick={() => void loadSupportRequests()}
                >
                  Intentar nuevamente
                </button>
              </div>
            ) : supportRequests.length === 0 ? (
              <div className="kuco-requests-state kuco-requests-state--empty">
                <span>
                  <Icon name="inbox" />
                </span>
                <h4>Aún no tienes solicitudes</h4>
                <p>
                  Cuando confirmes un formulario preparado por KUCO aparecerá
                  aquí para que puedas seguir su estado.
                </p>
                <button
                  type="button"
                  onClick={() => selectPanel('conversation')}
                >
                  Volver a la conversación
                </button>
              </div>
            ) : (
              <div className="kuco-request-groups">
                {requestsError && (
                  <p className="kuco-requests-inline-error" role="alert">
                    {requestsError}
                  </p>
                )}

                <section aria-labelledby="kuco-active-requests-title">
                  <header className="kuco-request-group__title">
                    <div>
                      <span className="kuco-request-group__dot" />
                      <h4 id="kuco-active-requests-title">Activas</h4>
                    </div>
                    <span>{activeRequests.length}</span>
                  </header>
                  {activeRequests.length > 0 ? (
                    <div className="kuco-request-cards">
                      {activeRequests.map((request) => (
                        <SupportRequestCard
                          key={request.id}
                          request={request}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="kuco-request-group__empty">
                      No tienes solicitudes pendientes o en revisión.
                    </p>
                  )}
                </section>

                <section aria-labelledby="kuco-finished-requests-title">
                  <header className="kuco-request-group__title kuco-request-group__title--finished">
                    <div>
                      <Icon name="check" />
                      <h4 id="kuco-finished-requests-title">Finalizadas</h4>
                    </div>
                    <span>{finishedRequests.length}</span>
                  </header>
                  {finishedRequests.length > 0 ? (
                    <div className="kuco-request-cards">
                      {finishedRequests.map((request) => (
                        <SupportRequestCard
                          key={request.id}
                          request={request}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="kuco-request-group__empty">
                      Las solicitudes resueltas o rechazadas aparecerán aquí.
                    </p>
                  )}
                </section>
              </div>
            )}
          </div>
        )}

        <p className="kuco-sr-only" aria-live="assertive" aria-atomic="true">
          {announcement}
        </p>
      </div>

      {requestForm && (
        <div
          className="kuco-request-modal"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !requestSubmitting) {
              setRequestForm(null)
            }
          }}
        >
          <div
            ref={requestDialogRef}
            className="kuco-request-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="kuco-request-title"
            tabIndex={-1}
          >
            <header>
              <span className="kuco-request-dialog__mark">
                <Icon name="tasks" />
              </span>
              <div>
                <p>Borrador preparado por KUCO</p>
                <h3 id="kuco-request-title">Gestionar solicitud</h3>
              </div>
            </header>

            <p className="kuco-request-dialog__intro">
              Revisa y modifica los datos. La solicitud solo se enviará cuando
              confirmes este formulario.
            </p>

            <form onSubmit={submitSupportRequest}>
              <div className="kuco-request-form__row">
                <label>
                  Tipo de solicitud
                  <select
                    value={requestForm.draft.category}
                    onChange={(event) =>
                      updateRequestDraft(
                        'category',
                        event.target.value as KucoRequestCategory,
                      )
                    }
                    disabled={requestSubmitting}
                  >
                    {(
                      Object.entries(requestCategoryLabels) as Array<
                        [KucoRequestCategory, string]
                      >
                    ).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Urgencia
                  <select
                    value={requestForm.draft.urgency}
                    onChange={(event) =>
                      updateRequestDraft(
                        'urgency',
                        event.target.value as KucoRequestDraft['urgency'],
                      )
                    }
                    disabled={requestSubmitting}
                  >
                    <option value="low">Baja</option>
                    <option value="medium">Media</option>
                    <option value="high">Alta</option>
                  </select>
                </label>
              </div>

              <label>
                Asunto
                <input
                  value={requestForm.draft.subject}
                  onChange={(event) =>
                    updateRequestDraft('subject', event.target.value)
                  }
                  minLength={3}
                  maxLength={160}
                  required
                  disabled={requestSubmitting}
                />
              </label>

              <label>
                Descripción de la situación
                <textarea
                  value={requestForm.draft.description}
                  onChange={(event) =>
                    updateRequestDraft('description', event.target.value)
                  }
                  minLength={10}
                  maxLength={2_000}
                  rows={5}
                  required
                  disabled={requestSubmitting}
                />
                <small>{requestForm.draft.description.length}/2000</small>
              </label>

              <label>
                ¿Qué resultado esperas? <span>(opcional)</span>
                <textarea
                  value={requestForm.draft.desiredOutcome}
                  onChange={(event) =>
                    updateRequestDraft('desiredOutcome', event.target.value)
                  }
                  maxLength={1_000}
                  rows={3}
                  disabled={requestSubmitting}
                />
              </label>

              {requestError && (
                <p className="kuco-request-form__error" role="alert">
                  {requestError}
                </p>
              )}

              <footer>
                <button
                  type="button"
                  className="kuco-request-form__cancel"
                  onClick={() => setRequestForm(null)}
                  disabled={requestSubmitting}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="kuco-request-form__submit"
                  disabled={requestSubmitting}
                >
                  <Icon name="send" />
                  {requestSubmitting ? 'Enviando…' : 'Confirmar y enviar'}
                </button>
              </footer>
            </form>
          </div>
        </div>
      )}

      {taskForm && (
        <div
          className="kuco-request-modal"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !taskSubmitting) {
              setTaskForm(null)
            }
          }}
        >
          <div
            ref={taskDialogRef}
            className="kuco-request-dialog kuco-task-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="kuco-task-title"
            tabIndex={-1}
          >
            <header>
              <span className="kuco-request-dialog__mark">
                <Icon name="tasks" />
              </span>
              <div>
                <p>Borrador preparado por KUCO</p>
                <h3 id="kuco-task-title">Crear pendiente</h3>
              </div>
            </header>

            <p className="kuco-request-dialog__intro">
              Revisa los datos antes de añadir este pendiente a “Próximas
              tareas”. KUCO no realizará la entrega por ti.
            </p>

            <form onSubmit={submitTask}>
              <label>
                Título
                <input
                  value={taskForm.draft.title}
                  onChange={(event) =>
                    updateTaskDraft('title', event.target.value)
                  }
                  minLength={2}
                  maxLength={160}
                  required
                  autoFocus
                  disabled={taskSubmitting}
                />
              </label>

              <div className="kuco-request-form__row kuco-task-form__row">
                <label>
                  Asignatura <span>(opcional)</span>
                  <input
                    value={taskForm.draft.courseName ?? ''}
                    onChange={(event) =>
                      updateTaskDraft('courseName', event.target.value || null)
                    }
                    maxLength={300}
                    placeholder="Ej. Fundamentos de Matemáticas"
                    disabled={taskSubmitting}
                  />
                </label>
                <label>
                  Prioridad
                  <select
                    value={taskForm.draft.priority}
                    onChange={(event) =>
                      updateTaskDraft(
                        'priority',
                        event.target.value as KucoTaskDraft['priority'],
                      )
                    }
                    disabled={taskSubmitting}
                  >
                    <option value="low">Baja</option>
                    <option value="medium">Media</option>
                    <option value="high">Alta</option>
                  </select>
                </label>
              </div>

              <label>
                Fecha de entrega <span>(opcional)</span>
                <input
                  type="datetime-local"
                  value={taskForm.draft.dueAt ?? ''}
                  onChange={(event) =>
                    updateTaskDraft('dueAt', event.target.value || null)
                  }
                  disabled={taskSubmitting}
                />
              </label>

              <label>
                Descripción <span>(opcional)</span>
                <textarea
                  value={taskForm.draft.description}
                  onChange={(event) =>
                    updateTaskDraft('description', event.target.value)
                  }
                  maxLength={1_000}
                  rows={4}
                  disabled={taskSubmitting}
                />
                <small>{taskForm.draft.description.length}/1000</small>
              </label>

              {taskError && (
                <p className="kuco-request-form__error" role="alert">
                  {taskError}
                </p>
              )}

              <footer>
                <button
                  type="button"
                  className="kuco-request-form__cancel"
                  onClick={() => setTaskForm(null)}
                  disabled={taskSubmitting}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="kuco-request-form__submit"
                  disabled={
                    taskSubmitting || taskForm.draft.title.trim().length < 2
                  }
                >
                  <Icon name="check" />
                  {taskSubmitting ? 'Creando…' : 'Confirmar y crear'}
                </button>
              </footer>
            </form>
          </div>
        </div>
      )}
    </section>
  )
}

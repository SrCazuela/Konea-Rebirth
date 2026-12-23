// La lectura del código sólo mantiene activa la cámara mientras está abierto su diálogo.

import { useEffect, useRef, useState } from 'react'
import { useModalDialog } from '../hooks/useModalDialog'
import { releaseCamera } from './qr-camera'
import './QrScanner.css'

type QrScannerProps = {
  onDetected: (code: string) => void
  onClose: () => void
}

type DetectedBarcode = { rawValue: string }
type BarcodeDetectorConstructor = new (options: { formats: string[] }) => {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>
}

// Aceptamos el código personal solo o con el prefijo de Konea, siempre con seis caracteres.
function extractKoneaCode(value: string) {
  const normalized = value.trim().toUpperCase()
  const match = normalized.match(/(?:^|KONEA:)([A-Z0-9]{6})$/)
  return match?.[1] ?? null
}

// Los fallos de permisos y cámara se explican con un mensaje específico.
function cameraErrorMessage(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') {
      return 'El navegador no tiene permiso para usar la cámara.'
    }
    if (error.name === 'NotFoundError') {
      return 'No encontramos una cámara disponible en este equipo.'
    }
  }
  return 'No pudimos iniciar la cámara. Puedes ingresar el código manualmente.'
}

// La lectura QR mantiene la cámara sólo durante el diálogo y entrega un único código válido.
export function QrScanner({ onDetected, onClose }: QrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const detectedRef = useRef(false)
  const onDetectedRef = useRef(onDetected)
  const [status, setStatus] = useState<'starting' | 'scanning' | 'error'>(
    'starting',
  )
  const [error, setError] = useState('')
  const dialogRef = useModalDialog<HTMLElement>({
    open: true,
    onClose,
  })

  // La referencia mantiene el callback vigente sin reiniciar la cámara por cada render.
  useEffect(() => {
    onDetectedRef.current = onDetected
  }, [onDetected])

  // La apertura y la limpieza de la cámara pertenecen al ciclo de vida de este diálogo.
  useEffect(() => {
    let cancelled = false

    // Se liberan tanto el temporizador de lectura como las pistas de la cámara.
    const stop = () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = null
      releaseCamera(streamRef.current, videoRef.current)
      streamRef.current = null
    }

    // La cámara se abre sólo si el navegador ofrece un contexto seguro y un lector compatible.
    const start = async () => {
      const Detector = (
        window as Window & { BarcodeDetector?: BarcodeDetectorConstructor }
      ).BarcodeDetector

      if (!window.isSecureContext && window.location.hostname !== 'localhost') {
        setStatus('error')
        setError(
          'La cámara requiere HTTPS. Usa el código manual como alternativa.',
        )
        return
      }
      if (!navigator.mediaDevices?.getUserMedia || !Detector) {
        setStatus('error')
        setError(
          'Este navegador no admite lectura QR desde la cámara. Usa el código manual.',
        )
        return
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' } },
        })
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }

        streamRef.current = stream
        const video = videoRef.current
        if (!video) {
          stop()
          return
        }
        video.srcObject = stream
        await video.play()
        if (cancelled) {
          stop()
          return
        }
        setStatus('scanning')

        const detector = new Detector({ formats: ['qr_code'] })
        // Cada pasada busca un código válido y se detiene antes de notificarlo dos veces.
        const scan = async () => {
          if (cancelled || detectedRef.current) return
          try {
            const barcodes = await detector.detect(video)
            for (const barcode of barcodes) {
              const code = extractKoneaCode(barcode.rawValue)
              if (code) {
                detectedRef.current = true
                stop()
                onDetectedRef.current(code)
                return
              }
            }
          } catch {
            // Algunos navegadores fallan mientras se prepara el vídeo; seguimos intentando la lectura.
          }
          timerRef.current = window.setTimeout(() => void scan(), 350)
        }
        void scan()
      } catch (cameraError) {
        stop()
        if (!cancelled) {
          setStatus('error')
          setError(cameraErrorMessage(cameraError))
        }
      }
    }

    void start()
    return () => {
      cancelled = true
      stop()
    }
  }, [])

  return (
    <div
      className="qr-scanner-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        ref={dialogRef}
        className="qr-scanner-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-scanner-title"
        tabIndex={-1}
      >
        <header>
          <div>
            <span>Conexión Konea</span>
            <h2 id="qr-scanner-title">Escanear código QR</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar escáner">
            ×
          </button>
        </header>

        {/* La cámara mantiene un encuadre previsible durante la lectura. */}
        <div className="qr-scanner-viewport">
          <video
            ref={videoRef}
            muted
            playsInline
            aria-label="Vista de la cámara"
          />
          {status === 'scanning' && (
            <div className="qr-scanner-frame" aria-hidden="true">
              <span />
            </div>
          )}
          {status === 'starting' && (
            <div className="qr-scanner-state" role="status">
              <span className="qr-scanner-spinner" aria-hidden="true" />
              Iniciando cámara…
            </div>
          )}
          {status === 'error' && (
            <div
              className="qr-scanner-state qr-scanner-state--error"
              role="alert"
            >
              <strong>Cámara no disponible</strong>
              <p>{error}</p>
            </div>
          )}
        </div>

        {/* La ayuda acompaña el vídeo sin ocultar la zona de lectura. */}
        <p className="qr-scanner-help">
          Centra el código de seis caracteres dentro del recuadro. La cámara se
          apaga automáticamente al cerrar esta ventana.
        </p>
        <button className="qr-scanner-cancel" type="button" onClick={onClose}>
          Usar código manual
        </button>
      </section>
    </div>
  )
}

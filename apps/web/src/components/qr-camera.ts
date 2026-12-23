// La cámara necesita una limpieza explícita para no dejar el dispositivo capturando.

type CameraStream = Pick<MediaStream, 'getTracks'>
type CameraVideo = Pick<HTMLVideoElement, 'srcObject'>

// Detener todas las pistas libera la cámara y elimina la referencia del vídeo.
export function releaseCamera(
  stream: CameraStream | null,
  video: CameraVideo | null,
) {
  stream?.getTracks().forEach((track) => track.stop())
  if (video) video.srcObject = null
}

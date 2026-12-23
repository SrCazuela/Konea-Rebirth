// Las reglas locales detectan expresiones concretas antes de publicar; no sustituyen la
// revisión humana del contenido.

import { ApiError } from '../errors/api-error.js'

// Estas expresiones son el filtro local de publicaciones; los casos que necesitan criterio
// siguen en moderación.
const blockedPatterns = [
  /te voy a (matar|golpear|hacer da[ñn]o|lastimar|violar)/i,
  /\b(hijo de puta|imb[eé]cil|pendejo)\b/i,
  /(eres un in[uú]til|no sirves para nada|deber[ií]as desaparecer)/i,
]

// Aplicamos el filtro local de contenido antes de aceptar el texto para publicación.
export function ensureLocallyAppropriate(content: string) {
  if (blockedPatterns.some((pattern) => pattern.test(content))) {
    throw new ApiError(
      422,
      'CONTENT_REJECTED',
      'El contenido fue rechazado por las reglas de convivencia de Konea.',
    )
  }
}

// Las comparaciones de texto usan una forma común para ignorar mayúsculas y acentos sin
// modificar el valor original.

/**
 * Normaliza texto en español para comparaciones sin distinción de acentos
 * ni mayúsculas/minúsculas. Aplica descomposición NFD para cubrir variantes
 * como "Gráfico" ↔ "Grafico".
 */
export function normalizeText(value: string) {
  return value
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

// Unificamos Unicode y espacios en los nombres de materias antes de guardarlos, mostrarlos o
// compararlos.

const MAX_COURSE_NAME_CHARACTERS = 300

// Acotamos el nombre contando puntos Unicode, sin partir los pares que representan un mismo
// punto.
function truncateCourseName(value: string) {
  return Array.from(value).slice(0, MAX_COURSE_NAME_CHARACTERS).join('')
}

// Unificamos Unicode y los espacios, retirando también los que sobran al principio y al final.
export function cleanCourseName(value: string) {
  return truncateCourseName(
    value.normalize('NFKC').trim().replaceAll(/\s+/gu, ' '),
  )
}

// Para comparar materias usamos el nombre limpio en minúsculas, con las reglas de escritura de
// es-CL.
export function normalizeCourseName(value: string) {
  return truncateCourseName(cleanCourseName(value).toLocaleLowerCase('es-CL'))
}

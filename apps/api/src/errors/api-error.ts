// Los errores de negocio llevan un estado HTTP y un código estable que la interfaz puede
// reconocer.

export class ApiError extends Error {
  // El constructor conserva el mensaje y los datos públicos que el manejador HTTP puede
  // devolver.
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

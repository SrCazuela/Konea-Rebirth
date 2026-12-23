// Registro, acceso y cambios de identidad comparten las reglas de sesión y la protección de
// contraseñas del servidor.

import { eq, or } from 'drizzle-orm'
import { Router, type Request } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { db, isUniqueViolation } from '../db/client.js'
import { profiles, users, userSessions } from '../db/schema.js'
import { ApiError } from '../errors/api-error.js'
import { parseBody } from '../http/validation.js'
import {
  getAuthenticatedUser,
  requireAuthentication,
} from '../middleware/authentication.js'
import { hashPassword, verifyPassword } from '../security/password.js'
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  findUserBySession,
  readSessionToken,
  setSessionCookie,
} from '../security/session.js'

// Normalizamos el correo y aplicamos su límite antes de usarlo como identidad de acceso.
const emailSchema = z.string().trim().toLowerCase().email().max(320)
// El identificador público se valida con el alfabeto y las longitudes que acepta la cuenta.
const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(30)
  .regex(/^[a-z0-9._]+$/, {
    message: 'Username may only contain letters, numbers, dots and underscores',
  })

// El registro admite datos de estudiante validados; los privilegios no vienen de este cuerpo.
const registrationSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(10).max(128),
  username: usernameSchema,
  displayName: z.string().trim().min(2).max(100),
})

// Acotamos identificador y contraseña antes de buscar la cuenta y comprobar su hash.
const loginSchema = z.strictObject({
  identifier: z.union([emailSchema, usernameSchema]),
  password: z.string().min(1).max(128),
})

// La edición de identidad incluye la contraseña actual como confirmación de la persona.
const accountSchema = z.strictObject({
  email: emailSchema,
  username: usernameSchema,
  displayName: z.string().trim().min(2).max(100),
  currentPassword: z.string().min(1).max(128),
})

// La contraseña nueva debe cumplir el límite previsto y acompañarse de la actual.
const passwordChangeSchema = z.strictObject({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(10).max(128),
})

// El cupo se calcula por cuenta autenticada para limitar esta operación sin mezclar usuarios de
// la misma conexión.
const accountWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: (_request, response) => getAuthenticatedUser(response).id,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: {
      code: 'TOO_MANY_ATTEMPTS',
      message: 'Demasiados intentos. Intenta nuevamente más tarde.',
    },
  },
})

type AuthTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

// Comprobamos la contraseña actual y volvemos a validar la sesión después de bloquear la
// cuenta.
async function verifyAccountChange(
  transaction: AuthTransaction,
  userId: string,
  request: Request,
  password: string,
) {
  // El acceso y los cambios de cuenta comparten el bloqueo de esta fila.
  // Después de obtenerlo, revisamos la sesión por si otra petición la revocó.
  const [credentials] = await transaction
    .select({ passwordHash: users.passwordHash, status: users.status })
    .from(users)
    .where(eq(users.id, userId))
    .for('update')
  const token = readSessionToken(request)
  const sessionUser = token && (await findUserBySession(token, transaction))
  if (
    !credentials ||
    credentials.status !== 'active' ||
    !sessionUser ||
    sessionUser.id !== userId
  ) {
    throw new ApiError(
      401,
      'INVALID_SESSION',
      'La sesión ya no es válida. Inicia sesión nuevamente.',
    )
  }
  if (!(await verifyPassword(password, credentials.passwordHash))) {
    throw new ApiError(
      400,
      'CURRENT_PASSWORD_INCORRECT',
      'La contraseña actual no es correcta.',
    )
  }
}

// Revocamos las sesiones anteriores y creamos la que continuará usando este navegador.
async function rotateAccountSessions(
  transaction: AuthTransaction,
  userId: string,
) {
  await transaction.delete(userSessions).where(eq(userSessions.userId, userId))
  return createSession(userId, transaction)
}

// Acotamos la frecuencia de esta operación para no dejarla abierta a una ráfaga de peticiones.
const authWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: {
      code: 'TOO_MANY_ATTEMPTS',
      message: 'Demasiados intentos de acceso. Intenta nuevamente más tarde.',
    },
  },
})

export const authRouter = Router()

// Cuenta, perfil y sesión se preparan juntos; los campos de rol del cliente no conceden
// privilegios.
authRouter.post('/register', authWriteLimiter, async (request, response) => {
  const input = parseBody(registrationSchema, request.body)
  const passwordHash = await hashPassword(input.password)

  let user

  try {
    user = await db.transaction(async (transaction) => {
      // Usuario, perfil y sesión se confirman juntos; si falla el registro no debe quedar una
      // cuenta incompleta.
      const [createdUser] = await transaction
        .insert(users)
        .values({
          email: input.email,
          passwordHash,
        })
        .returning({
          id: users.id,
          email: users.email,
          role: users.role,
          status: users.status,
          createdAt: users.createdAt,
        })

      if (!createdUser) {
        throw new Error('Database did not return the created user')
      }

      await transaction.insert(profiles).values({
        userId: createdUser.id,
        username: input.username,
        displayName: input.displayName,
      })

      return {
        ...createdUser,
        username: input.username,
        displayName: input.displayName,
        bio: null,
        institution: null,
        career: null,
        avatarUrl: null,
        coverUrl: null,
        campus: null,
        website: null,
        education: [],
        projects: [],
        achievements: [],
      }
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ApiError(
        409,
        'ACCOUNT_ALREADY_EXISTS',
        'El correo o nombre de usuario ya está en uso.',
      )
    }

    throw error
  }

  const session = await createSession(user.id)
  setSessionCookie(response, session)

  response.status(201).json({ user })
})

// Buscamos por correo o usuario y comprobamos el hash antes de emitir una sesión nueva.
authRouter.post('/login', authWriteLimiter, async (request, response) => {
  const input = parseBody(loginSchema, request.body)

  const { user, session } = await db.transaction(async (transaction) => {
    // La sesión se emite sobre las credenciales releídas bajo el bloqueo que coordina acceso y
    // cambios de cuenta.
    const [credentials] = await transaction
      .select({
        id: users.id,
        passwordHash: users.passwordHash,
        status: users.status,
      })
      .from(users)
      .innerJoin(profiles, eq(users.id, profiles.userId))
      .where(
        or(
          eq(users.email, input.identifier),
          eq(profiles.username, input.identifier),
        ),
      )
      .limit(1)
      .for('update', { of: users })

    if (!credentials) {
      await hashPassword(input.password)
      throw new ApiError(
        401,
        'INVALID_CREDENTIALS',
        'Correo, usuario o contraseña incorrectos.',
      )
    }
    if (
      credentials.status !== 'active' ||
      !(await verifyPassword(input.password, credentials.passwordHash))
    ) {
      throw new ApiError(
        401,
        'INVALID_CREDENTIALS',
        'Correo, usuario o contraseña incorrectos.',
      )
    }

    const session = await createSession(credentials.id, transaction)
    const user = await findUserBySession(session.token, transaction)
    // Mientras esperamos el bloqueo pueden cambiar el usuario o el correo.
    // Comprobamos el perfil actualizado antes de confirmar la nueva sesión.
    if (
      !user ||
      (input.identifier !== user.email && input.identifier !== user.username)
    ) {
      throw new ApiError(
        401,
        'INVALID_CREDENTIALS',
        'Correo, usuario o contraseña incorrectos.',
      )
    }
    return { user, session }
  })
  setSessionCookie(response, session)

  response.json({ user })
})

// Cambiar correo o usuario requiere confirmar la contraseña actual y resolver conflictos sin
// dejar cambios parciales.
authRouter.patch(
  '/account',
  requireAuthentication,
  accountWriteLimiter,
  async (request, response) => {
    const currentUser = getAuthenticatedUser(response)
    const input = parseBody(accountSchema, request.body)
    let result
    try {
      result = await db.transaction(async (transaction) => {
        // Correo, usuario y renovación de sesiones se confirman juntos para no dejar una
        // identidad a medio cambiar.
        await verifyAccountChange(
          transaction,
          currentUser.id,
          request,
          input.currentPassword,
        )
        const now = new Date()
        await transaction
          .update(users)
          .set({ email: input.email, updatedAt: now })
          .where(eq(users.id, currentUser.id))
        await transaction
          .update(profiles)
          .set({
            username: input.username,
            displayName: input.displayName,
            updatedAt: now,
          })
          .where(eq(profiles.userId, currentUser.id))
        const session = await rotateAccountSessions(transaction, currentUser.id)
        const user = await findUserBySession(session.token, transaction)
        if (!user) throw new Error('Updated account not found')
        return { user, session }
      })
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiError(
          409,
          'ACCOUNT_ALREADY_EXISTS',
          'El correo o nombre de usuario ya está en uso.',
        )
      }
      throw error
    }
    setSessionCookie(response, result.session)
    response.json({ user: result.user })
  },
)

// La clave nueva se guarda junto a la revocación de sesiones para que la anterior deje de
// permitir acceso.
authRouter.post(
  '/password',
  requireAuthentication,
  accountWriteLimiter,
  async (request, response) => {
    const currentUser = getAuthenticatedUser(response)
    const input = parseBody(passwordChangeSchema, request.body)
    const passwordHash = await hashPassword(input.newPassword)
    const session = await db.transaction(async (transaction) => {
      // Guardamos el hash nuevo y renovamos las sesiones en la misma operación.
      await verifyAccountChange(
        transaction,
        currentUser.id,
        request,
        input.currentPassword,
      )
      if (input.currentPassword === input.newPassword) {
        throw new ApiError(
          400,
          'PASSWORD_UNCHANGED',
          'La nueva contraseña debe ser distinta de la actual.',
        )
      }
      await transaction
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(users.id, currentUser.id))
      return rotateAccountSessions(transaction, currentUser.id)
    })
    setSessionCookie(response, session)
    response.json({
      message: 'Contraseña actualizada. Se cerraron las demás sesiones.',
    })
  },
)

// La interfaz recibe el perfil de la sesión comprobada por el middleware.
authRouter.get('/me', async (request, response) => {
  const token = readSessionToken(request)

  if (!token) {
    throw new ApiError(401, 'AUTHENTICATION_REQUIRED', 'Debes iniciar sesión.')
  }

  const user = await findUserBySession(token)

  if (!user) {
    clearSessionCookie(response)
    throw new ApiError(
      401,
      'INVALID_SESSION',
      'La sesión no es válida o expiró.',
    )
  }

  response.json({ user })
})

// Revocamos el token del servidor y retiramos la cookie, en lugar de limitar la salida a la
// interfaz.
authRouter.post('/logout', async (request, response) => {
  const token = readSessionToken(request)

  if (token) {
    await deleteSession(token)
  }

  clearSessionCookie(response)
  response.status(204).send()
})

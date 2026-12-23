// La carga verifica tamaño, firma y cuota; la descarga comprueba el acceso antes de leer el
// disco o el bucket privado.

import { randomUUID } from 'node:crypto'
import { basename, extname } from 'node:path'
import { Router, type NextFunction, type Request, type Response } from 'express'
import { and, eq, gte, isNull, or, sql } from 'drizzle-orm'
import { ipKeyGenerator, rateLimit } from 'express-rate-limit'
import multer, { MulterError } from 'multer'
import { db } from '../db/client.js'
import {
  chatParticipants,
  chats,
  messages,
  posts,
  profiles,
  reports,
  uploadedFiles,
} from '../db/schema.js'
import { ApiError } from '../errors/api-error.js'
import {
  getAuthenticatedUser,
  requireAuthentication,
} from '../middleware/authentication.js'
import { getPostForUser } from '../services/post-service.js'
import { getUploadStorage } from '../services/upload-storage.js'

export { UPLOAD_DIRECTORY } from '../services/upload-storage.js'

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
const MAX_USER_UPLOAD_BYTES = 100 * 1024 * 1024

// Tomamos el usuario autenticado como clave del límite, evitando compartir su cupo con otras
// cuentas de la misma IP.
function authenticatedUserKey(request: Request) {
  const userId: unknown = request.res?.locals.currentUser?.id
  return typeof userId === 'string'
    ? `user:${userId}`
    : `ip:${ipKeyGenerator(request.ip ?? 'unknown')}`
}

// Acotamos la frecuencia de esta operación para no dejarla abierta a una ráfaga de peticiones.
const uploadIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1_000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: {
      code: 'TOO_MANY_UPLOADS',
      message: 'Demasiadas cargas de archivos. Intenta nuevamente mas tarde.',
    },
  },
})

// El cupo se calcula por cuenta autenticada para limitar esta operación sin mezclar usuarios de
// la misma conexión.
const uploadUserLimiter = rateLimit({
  windowMs: 60 * 60 * 1_000,
  limit: 20,
  keyGenerator: authenticatedUserKey,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: {
      code: 'TOO_MANY_UPLOADS',
      message: 'Alcanzaste el limite temporal de cargas de archivos.',
    },
  },
})

const acceptedFiles = {
  'application/pdf': { extension: '.pdf', signature: 'pdf' },
  'image/gif': { extension: '.gif', signature: 'gif' },
  'image/jpeg': { extension: '.jpg', signature: 'jpeg' },
  'image/png': { extension: '.png', signature: 'png' },
  'image/webp': { extension: '.webp', signature: 'webp' },
} as const

type AcceptedMimeType = keyof typeof acceptedFiles
type FileSignature = (typeof acceptedFiles)[AcceptedMimeType]['signature']

// La lista de tipos permitidos se comparte con la recepción del archivo.
function isAcceptedMimeType(value: string): value is AcceptedMimeType {
  return Object.hasOwn(acceptedFiles, value)
}

// Contrastamos la cabecera binaria con el tipo anunciado para no aceptar un archivo solo por su
// extensión.
function hasExpectedSignature(buffer: Buffer, signature: FileSignature) {
  switch (signature) {
    case 'gif':
      return ['GIF87a', 'GIF89a'].includes(
        buffer.subarray(0, 6).toString('ascii'),
      )
    case 'jpeg':
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
    case 'pdf':
      return buffer.subarray(0, 5).toString('ascii') === '%PDF-'
    case 'png':
      return buffer
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    case 'webp':
      return (
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      )
  }
}

// Convertimos los errores de recepción en una respuesta de API sin detalles internos del
// almacenamiento.
function uploadError(error: unknown) {
  if (error instanceof ApiError) return error

  if (error instanceof MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return new ApiError(
        413,
        'UPLOAD_TOO_LARGE',
        'El archivo supera el límite de 5 MB.',
      )
    }

    return new ApiError(
      400,
      'INVALID_UPLOAD',
      error.code === 'LIMIT_UNEXPECTED_FILE'
        ? 'Envía un único archivo en el campo "file".'
        : 'No se pudo procesar el archivo.',
    )
  }

  return error
}

const upload = multer({
  // Ambos adaptadores reciben un único archivo de hasta 5 MB. Revisamos su
  // firma y la cuota antes de persistirlo, sin depender del disco temporal del hosting.
  storage: multer.memoryStorage(),
  fileFilter: (_request, file, callback) => {
    if (!isAcceptedMimeType(file.mimetype)) {
      callback(
        new ApiError(
          415,
          'UNSUPPORTED_FILE_TYPE',
          'Solo se aceptan imágenes JPEG, PNG, WebP, GIF o archivos PDF.',
        ),
      )
      return
    }

    callback(null, true)
  },
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
    fields: 0,
  },
})

// Recibimos un único archivo limitado antes de revisar su contenido y la cuota acumulada.
function receiveSingleFile(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  upload.single('file')(request, response, (error: unknown) => {
    if (error) {
      next(uploadError(error))
      return
    }

    void finishUpload(request, response).catch(next)
  })
}

// Guardamos bytes y metadatos con control de cuota; si falla la transacción, intentamos retirar
// el archivo huérfano.
async function finishUpload(request: Request, response: Response) {
  const currentUser = getAuthenticatedUser(response)
  const file = request.file

  if (!file || !isAcceptedMimeType(file.mimetype)) {
    throw new ApiError(
      400,
      'FILE_REQUIRED',
      'Envía un archivo en el campo "file".',
    )
  }

  const header = file.buffer.subarray(0, 16)
  const expectedSignature = acceptedFiles[file.mimetype].signature

  if (!hasExpectedSignature(header, expectedSignature)) {
    throw new ApiError(
      415,
      'FILE_SIGNATURE_MISMATCH',
      'El contenido del archivo no coincide con su tipo declarado.',
    )
  }

  const originalName = basename(file.originalname).slice(0, 255)
  const storedName = `${randomUUID()}${acceptedFiles[file.mimetype].extension}`
  const storage = getUploadStorage()
  let persisted = false

  try {
    await db.transaction(async (transaction) => {
      // Serializa las cargas del mismo usuario para que dos peticiones
      // concurrentes no puedan superar la cuota al leer el mismo total.
      await transaction.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`upload-quota:${currentUser.id}`}))`,
      )
      const [usage] = await transaction
        .select({
          total: sql<number>`coalesce(sum(${uploadedFiles.size}), 0)`,
        })
        .from(uploadedFiles)
        .where(eq(uploadedFiles.ownerId, currentUser.id))
      const usedBytes = Number(usage?.total ?? 0)

      if (usedBytes + file.size > MAX_USER_UPLOAD_BYTES) {
        throw new ApiError(
          413,
          'UPLOAD_QUOTA_EXCEEDED',
          'Alcanzaste la cuota total de 100 MB de archivos.',
        )
      }

      await storage.put(storedName, file.buffer, file.mimetype)
      persisted = true
      await transaction.insert(uploadedFiles).values({
        ownerId: currentUser.id,
        storedName,
        originalName,
        mimeType: file.mimetype,
        size: file.size,
      })
    })
  } catch (error) {
    if (persisted) {
      // Intentamos limpiar sin ocultar el error original de base o proveedor.
      // Un objeto huérfano no puede leerse por la API sin su registro autorizado.
      await storage.remove(storedName).catch(() => undefined)
    }
    throw error
  }

  response.status(201).json({
    file: {
      name: storedName,
      originalName,
      mimeType: file.mimetype,
      size: file.size,
      url: `/api/v1/uploads/files/${storedName}`,
    },
  })
}

// El nombre solicitado debe seguir el formato generado por Konea, sin rutas ni segmentos
// adicionales.
function parseStoredFileName(value: string | undefined) {
  if (
    !value ||
    value !== basename(value) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(gif|jpe?g|pdf|png|webp)$/.test(
      value,
    )
  ) {
    throw new ApiError(
      400,
      'INVALID_FILE_NAME',
      'Se requiere un nombre de archivo válido.',
    )
  }

  return value
}

// La extensión controlada determina el tipo que devolveremos al servir un archivo registrado.
function mimeTypeForFile(fileName: string) {
  const extension = extname(fileName).toLowerCase()
  const entry = Object.entries(acceptedFiles).find(
    ([, value]) => value.extension === extension,
  )
  return entry?.[0]
}

// La lectura se autoriza por propiedad o por un recurso visible que use el archivo.
async function canAccessUpload(fileName: string, response: Response) {
  const currentUser = getAuthenticatedUser(response)
  const [upload] = await db
    .select({ ownerId: uploadedFiles.ownerId })
    .from(uploadedFiles)
    .where(eq(uploadedFiles.storedName, fileName))
    .limit(1)

  if (!upload) return false
  if (upload.ownerId === currentUser.id) return true

  const fileUrl = `/api/v1/uploads/files/${fileName}`
  const [profileReference, messageReference, chatReference, postReferences] =
    await Promise.all([
      db
        .select({ userId: profiles.userId })
        .from(profiles)
        .where(
          or(eq(profiles.avatarUrl, fileUrl), eq(profiles.coverUrl, fileUrl)),
        )
        .limit(1),
      db
        .select({ id: messages.id })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .innerJoin(
          chatParticipants,
          and(
            eq(chatParticipants.chatId, messages.chatId),
            eq(chatParticipants.userId, currentUser.id),
            isNull(chatParticipants.archivedAt),
          ),
        )
        .where(
          and(
            eq(messages.fileUrl, fileUrl),
            or(
              eq(chats.type, 'direct'),
              eq(chatParticipants.role, 'owner'),
              gte(messages.createdAt, chatParticipants.joinedAt),
            ),
          ),
        )
        .limit(1),
      db
        .select({ id: chats.id })
        .from(chats)
        .innerJoin(
          chatParticipants,
          and(
            eq(chatParticipants.chatId, chats.id),
            eq(chatParticipants.userId, currentUser.id),
            isNull(chatParticipants.archivedAt),
          ),
        )
        .where(eq(chats.avatarUrl, fileUrl))
        .limit(1),
      db
        .select({ id: posts.id })
        .from(posts)
        .where(eq(posts.imageUrl, fileUrl)),
    ])

  if (
    profileReference.length > 0 ||
    messageReference.length > 0 ||
    chatReference.length > 0
  ) {
    return true
  }

  const [portfolioReference] = await db
    .select({ userId: profiles.userId })
    .from(profiles)
    .where(
      or(
        sql`${profiles.projects} @> ${JSON.stringify([{ imageUrl: fileUrl }])}::jsonb`,
        sql`${profiles.achievements} @> ${JSON.stringify([{ imageUrl: fileUrl }])}::jsonb`,
      ),
    )
    .limit(1)

  if (portfolioReference) return true

  if (currentUser.role === 'moderator' || currentUser.role === 'admin') {
    const [reportedPrivateResource] = await db
      .select({ id: reports.id })
      .from(reports)
      .leftJoin(
        messages,
        and(
          eq(reports.resourceType, 'message'),
          eq(reports.resourceId, messages.id),
        ),
      )
      .leftJoin(
        chats,
        and(eq(reports.resourceType, 'chat'), eq(reports.resourceId, chats.id)),
      )
      .where(or(eq(messages.fileUrl, fileUrl), eq(chats.avatarUrl, fileUrl)))
      .limit(1)

    if (reportedPrivateResource) return true
  }

  for (const post of postReferences) {
    if (await getPostForUser(post.id, currentUser)) return true
  }

  return false
}

export const uploadsRouter = Router()

uploadsRouter.use(requireAuthentication)

// Recibimos un archivo limitado y comprobamos firma y cuota antes de registrar la carga.
uploadsRouter.post(
  '/files',
  uploadIpLimiter,
  uploadUserLimiter,
  receiveSingleFile,
)

// La autorización va antes del acceso al almacenamiento; no entregamos una URL pública del
// bucket.
uploadsRouter.get('/files/:fileName', async (request, response) => {
  const fileName = parseStoredFileName(request.params.fileName)
  const mimeType = mimeTypeForFile(fileName)

  if (!mimeType || !(await canAccessUpload(fileName, response))) {
    throw new ApiError(404, 'UPLOAD_NOT_FOUND', 'El archivo no existe.')
  }

  // Solo después de comprobar el acceso leemos el almacenamiento; no emitimos enlaces firmados
  // al cliente.
  const file = await getUploadStorage().get(fileName)
  response.set({
    'Cache-Control': 'private, no-store',
    'Content-Type': mimeType,
    'X-Content-Type-Options': 'nosniff',
  })
  response.send(file)
})

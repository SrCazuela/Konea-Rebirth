// El perfil editable incluye portafolio y medios propios; la identidad de acceso se modifica
// por la ruta de cuenta.

import { eq } from 'drizzle-orm'
import { Router } from 'express'
import { z } from 'zod'
import { db, isUniqueViolation } from '../db/client.js'
import { profiles, users } from '../db/schema.js'
import {
  canonicalCatalogValue,
  profileCatalog,
} from '../domain/profile-catalog.js'
import { ApiError } from '../errors/api-error.js'
import { parseBody } from '../http/validation.js'
import {
  httpOrLocalUploadUrlSchema,
  httpUrlSchema,
} from '../http/url-schemas.js'
import {
  getAuthenticatedUser,
  requireAuthentication,
} from '../middleware/authentication.js'
import { requireOwnedLocalUpload } from '../services/upload-service.js'

const optionalText = (maximumLength: number) =>
  z
    .union([z.string().trim().max(maximumLength), z.null()])
    .transform((value) => value || null)
    .optional()

const nullableUrl = z
  .union([httpUrlSchema, z.literal(''), z.null()])
  .transform((value) => value || null)

const optionalUrl = nullableUrl.optional()

// Cada formación del portafolio mantiene sus campos y longitudes dentro de límites conocidos.
const educationSchema = z
  .strictObject({
    id: z.string().uuid(),
    institution: z.string().trim().min(2).max(160),
    program: z.string().trim().min(2).max(160),
    startYear: z.number().int().min(1950).max(2100).nullable(),
    endYear: z.number().int().min(1950).max(2100).nullable(),
    current: z.boolean(),
  })
  .refine(
    (value) =>
      value.current ||
      !value.startYear ||
      !value.endYear ||
      value.endYear >= value.startYear,
    { message: 'El año de término debe ser posterior al de inicio.' },
  )

// Los proyectos validan texto, fechas y enlaces antes de comprobar la propiedad de sus
// imágenes.
const projectSchema = z.strictObject({
  id: z.string().uuid(),
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().min(2).max(1_000),
  url: nullableUrl,
  repositoryUrl: nullableUrl,
  imageUrl: z
    .union([httpOrLocalUploadUrlSchema, z.literal(''), z.null()])
    .transform((value) => value || null),
  technologies: z.array(z.string().trim().min(1).max(30)).max(12),
})

// Los logros y certificaciones admiten sus datos y medios con límites de entrada definidos.
const achievementSchema = z.strictObject({
  id: z.string().uuid(),
  title: z.string().trim().min(2).max(160),
  issuer: z.string().trim().min(2).max(160),
  issuedAt: z
    .union([z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), z.null()])
    .transform((value) => value || null),
  description: z.string().trim().max(600),
  credentialUrl: nullableUrl,
  imageUrl: z
    .union([httpOrLocalUploadUrlSchema, z.literal(''), z.null()])
    .transform((value) => value || null),
})

const uniqueEntryIds = <T extends { id: string }>(entries: T[]) =>
  new Set(entries.map((entry) => entry.id)).size === entries.length

// El perfil valida también el catálogo y los límites del portafolio, no solo los campos de
// texto.
const updateProfileSchema = z.strictObject({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(30)
    .regex(/^[a-z0-9._]+$/)
    .optional(),
  displayName: z.string().trim().min(2).max(100).optional(),
  bio: optionalText(280),
  institution: optionalText(160),
  career: optionalText(160),
  avatarUrl: z
    .union([httpOrLocalUploadUrlSchema, z.literal(''), z.null()])
    .transform((value) => value || null)
    .optional(),
  coverUrl: z
    .union([httpOrLocalUploadUrlSchema, z.literal(''), z.null()])
    .transform((value) => value || null)
    .optional(),
  campus: optionalText(160),
  website: optionalUrl,
  education: z
    .array(educationSchema)
    .max(6)
    .refine(uniqueEntryIds, 'Las formaciones no pueden repetirse.')
    .optional(),
  projects: z
    .array(projectSchema)
    .max(12)
    .refine(uniqueEntryIds, 'Los proyectos no pueden repetirse.')
    .optional(),
  achievements: z
    .array(achievementSchema)
    .max(12)
    .refine(uniqueEntryIds, 'Los logros no pueden repetirse.')
    .optional(),
})

export const profileRouter = Router()

profileRouter.use(requireAuthentication)

// La interfaz obtiene los valores permitidos de institución, sede y carrera para sus búsquedas.
profileRouter.get('/catalog', (_request, response) => {
  response.json({ catalog: profileCatalog })
})

// La edición valida catálogo, portafolio y archivos propios; los cambios de identidad tienen su
// confirmación aparte.
profileRouter.patch('/', async (request, response) => {
  const currentUser = getAuthenticatedUser(response)
  const parsedInput = parseBody(updateProfileSchema, request.body)
  if (
    parsedInput.username !== undefined &&
    parsedInput.username !== currentUser.username
  ) {
    throw new ApiError(
      409,
      'ACCOUNT_SETTINGS_REQUIRED',
      'Cambia tu nombre de usuario desde Configuración de cuenta y confirma tu contraseña actual.',
    )
  }
  // Los clientes anteriores incluyen el usuario sin cambios al guardar el perfil.
  // Lo aceptamos sin reescribir la identidad ni revertir una edición simultánea.
  const { username: _username, ...profileInput } = parsedInput
  const institution = canonicalCatalogValue(
    parsedInput.institution,
    profileCatalog.institutions,
  )
  const campus = canonicalCatalogValue(
    parsedInput.campus,
    profileCatalog.campuses,
  )
  const career = canonicalCatalogValue(
    parsedInput.career,
    profileCatalog.careers,
  )

  if (parsedInput.institution && !institution) {
    throw new ApiError(
      400,
      'INVALID_INSTITUTION',
      'Selecciona una institución disponible en el catálogo.',
    )
  }
  if (parsedInput.campus && !campus) {
    throw new ApiError(
      400,
      'INVALID_CAMPUS',
      'Selecciona una sede o campus disponible en el catálogo.',
    )
  }
  if (parsedInput.career && !career) {
    throw new ApiError(
      400,
      'INVALID_CAREER',
      'Selecciona una carrera disponible en el catálogo.',
    )
  }

  const education = parsedInput.education?.map((entry) => {
    const educationInstitution = canonicalCatalogValue(
      entry.institution,
      profileCatalog.institutions,
    )
    const program = canonicalCatalogValue(entry.program, profileCatalog.careers)
    if (!educationInstitution || !program) {
      throw new ApiError(
        400,
        'INVALID_EDUCATION',
        'La institución y carrera de cada formación deben seleccionarse del catálogo.',
      )
    }
    return { ...entry, institution: educationInstitution, program }
  })

  const input = {
    ...profileInput,
    ...(parsedInput.institution !== undefined ? { institution } : {}),
    ...(parsedInput.campus !== undefined ? { campus } : {}),
    ...(parsedInput.career !== undefined ? { career } : {}),
    ...(education ? { education } : {}),
  }
  await Promise.all([
    requireOwnedLocalUpload(currentUser.id, input.avatarUrl, 'image'),
    requireOwnedLocalUpload(currentUser.id, input.coverUrl, 'image'),
    ...(input.projects ?? []).map((project) =>
      requireOwnedLocalUpload(currentUser.id, project.imageUrl, 'image'),
    ),
    ...(input.achievements ?? []).map((achievement) =>
      requireOwnedLocalUpload(currentUser.id, achievement.imageUrl, 'image'),
    ),
  ])

  try {
    await db
      .update(profiles)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(profiles.userId, currentUser.id))
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ApiError(
        409,
        'USERNAME_ALREADY_EXISTS',
        'Ese nombre de usuario ya está en uso.',
      )
    }
    throw error
  }

  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      status: users.status,
      username: profiles.username,
      displayName: profiles.displayName,
      bio: profiles.bio,
      institution: profiles.institution,
      career: profiles.career,
      avatarUrl: profiles.avatarUrl,
      coverUrl: profiles.coverUrl,
      campus: profiles.campus,
      website: profiles.website,
      education: profiles.education,
      projects: profiles.projects,
      achievements: profiles.achievements,
      createdAt: users.createdAt,
    })
    .from(users)
    .innerJoin(profiles, eq(users.id, profiles.userId))
    .where(eq(users.id, currentUser.id))
    .limit(1)

  if (!user) {
    throw new ApiError(404, 'PROFILE_NOT_FOUND', 'El perfil no existe.')
  }

  response.json({ user })
})

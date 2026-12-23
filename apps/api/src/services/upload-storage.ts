// Disco y S3 ofrecen el mismo contrato; las rutas de la API conservan la decisión sobre quién
// puede leer cada archivo.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { env } from '../config/env.js'
import { ApiError } from '../errors/api-error.js'

export const UPLOAD_DIRECTORY =
  env.UPLOAD_DIRECTORY ??
  fileURLToPath(new URL('../../../../.local/uploads/', import.meta.url))

export interface UploadStorage {
  put(name: string, bytes: Buffer, mimeType: string): Promise<void>
  get(name: string): Promise<Buffer>
  remove(name: string): Promise<void>
}

// El almacenamiento solo recibe nombres generados con UUID y una extensión admitida.
function assertStoredName(name: string) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(gif|jpe?g|pdf|png|webp)$/.test(
      name,
    )
  ) {
    throw new ApiError(
      400,
      'INVALID_FILE_NAME',
      'El nombre de archivo no es válido.',
    )
  }
}

// Devolvemos un error estable sin adjuntar credenciales ni direcciones internas del proveedor.
function storageFailure() {
  // El proveedor puede incluir URLs firmadas o credenciales en sus errores.
  // No los adjuntamos al error público ni los copiamos a la respuesta o al registro.
  return new ApiError(
    503,
    'UPLOAD_STORAGE_UNAVAILABLE',
    'El almacenamiento no está disponible. Intenta nuevamente más tarde.',
  )
}

// Un objeto ausente se presenta como archivo no encontrado, igual en disco y en S3.
function fileNotFound() {
  return new ApiError(404, 'UPLOAD_NOT_FOUND', 'El archivo no existe.')
}

// El adaptador de disco conserva nombres únicos y no sobrescribe archivos existentes.
export function createFilesystemUploadStorage(
  directory: string,
): UploadStorage {
  return {
    // La creación exclusiva impide que una carga reemplace un archivo ya existente.
    async put(name, bytes) {
      assertStoredName(name)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, name), bytes, { flag: 'wx', mode: 0o600 })
    },
    // Una ausencia en disco se devuelve igual que un objeto no encontrado en S3.
    async get(name) {
      assertStoredName(name)
      try {
        return await readFile(join(directory, name))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          throw fileNotFound()
        throw storageFailure()
      }
    },
    // La limpieza también puede repetirse si el archivo ya no existe.
    async remove(name) {
      assertStoredName(name)
      await rm(join(directory, name), { force: true })
    },
  }
}

// El bucket mantiene los objetos privados; la API sigue siendo el punto de lectura autorizado.
export function createS3UploadStorage(
  bucket: string,
  client: Pick<S3Client, 'send'>,
): UploadStorage {
  return {
    // Subimos los bytes con su clave controlada; no abrimos el bucket al navegador.
    async put(name, bytes, mimeType) {
      assertStoredName(name)
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: name,
            Body: bytes,
            ContentType: mimeType,
            CacheControl: 'private, no-store',
            // El bucket se configura como privado en el proveedor; aquí no pedimos una ACL
            // pública.
          }),
        )
      } catch {
        throw storageFailure()
      }
    },
    // Leemos el objeto privado y consumimos su cuerpo antes de devolver los bytes a la ruta.
    async get(name) {
      assertStoredName(name)
      try {
        const result = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: name }),
        )
        if (!result.Body) throw fileNotFound()
        return Buffer.from(await result.Body.transformToByteArray())
      } catch (error) {
        if (error instanceof ApiError) throw error
        const providerError = error as {
          name?: string
          $metadata?: { httpStatusCode?: number }
        }
        if (
          providerError.name === 'NoSuchKey' ||
          providerError.$metadata?.httpStatusCode === 404
        ) {
          throw fileNotFound()
        }
        throw storageFailure()
      }
    },
    // El proveedor ejecuta la limpieza; cualquier fallo se traduce al error público estable.
    async remove(name) {
      assertStoredName(name)
      try {
        await client.send(
          new DeleteObjectCommand({ Bucket: bucket, Key: name }),
        )
      } catch {
        throw storageFailure()
      }
    },
  }
}

// Reutilizamos el adaptador una vez configurado, en lugar de crear un cliente S3 por petición.
let storage: UploadStorage | undefined
// Creamos el adaptador al primer uso, después de que la ruta haya comprobado sesión y acceso.
export function getUploadStorage(): UploadStorage {
  storage ??=
    env.UPLOAD_STORAGE === 's3'
      ? createS3UploadStorage(
          env.S3_BUCKET!,
          new S3Client({
            endpoint: env.S3_ENDPOINT!,
            region: env.S3_REGION,
            forcePathStyle: true,
            maxAttempts: 2,
            requestChecksumCalculation: 'WHEN_REQUIRED',
            responseChecksumValidation: 'WHEN_REQUIRED',
            requestHandler: {
              connectionTimeout: 5_000,
              requestTimeout: 20_000,
            },
            credentials: {
              accessKeyId: env.S3_ACCESS_KEY_ID!,
              secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
            },
          }),
        )
      : createFilesystemUploadStorage(UPLOAD_DIRECTORY)
  return storage
}

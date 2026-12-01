import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import type { ProjectCredentials } from './credential-store'
import { validateProductCache, type ProjectProductCache } from './project-backup-cache'

// Versions 1 and 2 fix the same KDF parameters; files cannot request arbitrary work.
// Layout: magic(8), version(1), salt(32), nonce(12), tag(16), ciphertext.
const MAGIC = Buffer.from('IAPBACK!')
const HEADER_BYTES = 53
const TAG_BYTES = 16
export const MAX_BACKUP_BYTES = 32 * 1024 * 1024 + HEADER_BYTES + TAG_BYTES
export const BACKUP_PASSWORD_MIN = 12

export class BackupError extends Error {
  constructor(
    readonly code:
      | 'invalid'
      | 'version'
      | 'password'
      | 'passwordComplexity'
      | 'storage'
      | 'missing'
      | 'expired'
      | 'busy'
      | 'failed'
  ) {
    super(code)
  }
}

interface BackupBase {
  project: { name: string; description: string | null }
  credentials: ProjectCredentials
  settings: { googleDefaultLanguage: string | null; googleBaseRegion: string | null }
}
export type BackupPayload = BackupBase &
  ({ version: 1 } | { version: 2; products: ProjectProductCache })

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BackupError('invalid')
  return value as Record<string, unknown>
}
function string(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0'))
    throw new BackupError('invalid')
  return value
}
function nullable(value: unknown, max: number): string | null {
  return value === null ? null : string(value, max)
}

// Rebuild from an allowlist: no project IDs, paths or arbitrary properties
// from an archive can control persistence.
export function validatePayload(value: unknown): BackupPayload {
  const root = record(value)
  if (root.version !== 1 && root.version !== 2) throw new BackupError('version')
  const project = record(root.project)
  const credentials = record(root.credentials)
  const settings = record(root.settings)
  const name = string(project.name, 512)
  if (!name.trim()) throw new BackupError('invalid')
  const clean: ProjectCredentials = {}
  if (credentials.apple !== undefined) {
    const apple = record(credentials.apple)
    clean.apple = {
      keyId: string(apple.keyId, 1024),
      issuerId: string(apple.issuerId, 1024),
      appId: string(apple.appId, 1024),
      privateKey: string(apple.privateKey, 65536)
    }
  }
  if (credentials.google !== undefined) {
    const google = record(credentials.google)
    // Existing projects may have saved a package name before importing a key.
    const serviceAccountJson = string(google.serviceAccountJson ?? '', 524288)
    if (serviceAccountJson) {
      try {
        record(JSON.parse(serviceAccountJson))
      } catch {
        throw new BackupError('invalid')
      }
    }
    clean.google = { packageName: string(google.packageName ?? '', 1024), serviceAccountJson }
  }
  const base: BackupBase = {
    project: { name, description: nullable(project.description, 65536) },
    credentials: clean,
    settings: {
      googleDefaultLanguage: nullable(settings.googleDefaultLanguage, 128),
      googleBaseRegion: nullable(settings.googleBaseRegion, 128)
    }
  }
  if (root.version === 1) return { ...base, version: 1 }
  try {
    return { ...base, version: 2, products: validateProductCache(root.products) }
  } catch {
    throw new BackupError('invalid')
  }
}

export function validatePassword(password: unknown): asserts password is string {
  if (
    typeof password !== 'string' ||
    Buffer.byteLength(password, 'utf8') > 1024 ||
    [...password].length < BACKUP_PASSWORD_MIN
  ) {
    throw new BackupError('password')
  }
}

// Apply new complexity rules only when creating backups. Existing v1 backups
// must remain decryptable with their original, potentially simpler passwords.
export function validateExportPassword(password: unknown): asserts password is string {
  validatePassword(password)
  if (!/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    throw new BackupError('passwordComplexity')
  }
}

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      32,
      { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 },
      (error, key) => {
        if (error) reject(new BackupError('failed'))
        else resolve(key)
      }
    )
  })
}

export async function encryptBackup(payload: BackupPayload, password: string): Promise<Buffer> {
  validateExportPassword(password)
  const data = validatePayload(payload)
  const plain = Buffer.from(JSON.stringify(data), 'utf8')
  if (plain.length > MAX_BACKUP_BYTES - HEADER_BYTES - TAG_BYTES) {
    plain.fill(0)
    throw new BackupError('invalid')
  }
  let key: Buffer | undefined
  try {
    const header = Buffer.concat([
      MAGIC,
      Buffer.from([data.version]),
      randomBytes(32),
      randomBytes(12)
    ])
    key = await deriveKey(password, header.subarray(9, 41))
    const cipher = createCipheriv('aes-256-gcm', key, header.subarray(41, 53))
    cipher.setAAD(header)
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
    return Buffer.concat([header, cipher.getAuthTag(), ciphertext])
  } finally {
    plain.fill(0)
    key?.fill(0)
  }
}

export async function decryptBackup(file: Buffer, password: string): Promise<BackupPayload> {
  validatePassword(password)
  if (
    file.length <= HEADER_BYTES + TAG_BYTES ||
    file.length > MAX_BACKUP_BYTES ||
    !file.subarray(0, 8).equals(MAGIC)
  )
    throw new BackupError('invalid')
  if (file[8] !== 1 && file[8] !== 2) throw new BackupError('version')
  const key = await deriveKey(password, file.subarray(9, 41))
  let partial: Buffer | undefined
  let plain: Buffer | undefined
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, file.subarray(41, 53))
    decipher.setAAD(file.subarray(0, HEADER_BYTES))
    decipher.setAuthTag(file.subarray(HEADER_BYTES, HEADER_BYTES + TAG_BYTES))
    partial = decipher.update(file.subarray(HEADER_BYTES + TAG_BYTES))
    plain = Buffer.concat([partial, decipher.final()])
    const payload = validatePayload(JSON.parse(plain.toString('utf8')))
    if (payload.version !== file[8]) throw new BackupError('invalid')
    return payload
  } catch {
    // Never return parser / crypto errors: they can contain credential contents.
    throw new BackupError('invalid')
  } finally {
    key.fill(0)
    partial?.fill(0)
    plain?.fill(0)
  }
}

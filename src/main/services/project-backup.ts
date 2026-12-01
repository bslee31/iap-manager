import { safeStorage } from 'electron'
import { collectProductCache, restoreProductCache } from './project-backup-cache'
import { randomUUID } from 'node:crypto'
import { open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getDatabase } from '../db/database'
import { findProjectById } from '../db/repositories/project.repo'
import {
  getGoogleBaseRegion,
  getGoogleDefaultLanguage
} from '../db/repositories/google-settings.repo'
import { loadCredentials, saveCredentials, deleteCredentials } from './credential-store'
import {
  BackupError,
  MAX_BACKUP_BYTES,
  validatePayload,
  type BackupPayload
} from './project-backup-crypto'

export function requireSecureStorage(): void {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  ) {
    throw new BackupError('storage')
  }
}

export function collectProjectBackup(projectId: string): BackupPayload {
  // Resolve a database ID before it is used as a credential filename.
  if (typeof projectId !== 'string') throw new BackupError('missing')
  const project = findProjectById(projectId)
  if (!project) throw new BackupError('missing')
  requireSecureStorage()
  const credentials = loadCredentials(project.id)
  if ((project.has_apple && !credentials.apple) || (project.has_google && !credentials.google))
    throw new BackupError('missing')
  return validatePayload({
    version: 2,
    products: collectProductCache(getDatabase(), project.id),
    project: { name: project.name, description: project.description },
    credentials,
    settings: {
      googleDefaultLanguage: getGoogleDefaultLanguage(project.id),
      googleBaseRegion: getGoogleBaseRegion(project.id)
    }
  })
}

export function restoreProjectBackup(input: BackupPayload): { id: string; name: string } {
  const data = validatePayload(input)
  requireSecureStorage()
  const db = getDatabase()
  const id = randomUUID()
  const names = new Set(
    (db.prepare('SELECT name FROM projects').all() as { name: string }[]).map((row) => row.name)
  )
  let name = data.project.name
  for (let copy = 1; names.has(name); copy++) {
    name = `${data.project.name.slice(0, 480)}（匯入副本${copy === 1 ? '' : ` ${copy}`}）`
  }
  try {
    // Write with the destination machine's key before publishing the DB row.
    // A process crash can leave only an encrypted orphan, never a visible
    // project with missing credentials. Caught failures remove that file.
    saveCredentials(id, data.credentials)
    db.transaction(() => {
      const now = new Date().toISOString()
      const next = db
        .prepare(
          'SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM projects WHERE archived_at IS NULL'
        )
        .get() as { n: number }
      db.prepare(
        'INSERT INTO projects (id, name, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(id, name, data.project.description, next.n, now, now)
      db.prepare(
        'INSERT INTO project_credentials (project_id, has_apple, has_google, google_default_language, google_base_region) VALUES (?, ?, ?, ?, ?)'
      ).run(
        id,
        Number(!!data.credentials.apple),
        Number(!!data.credentials.google),
        data.settings.googleDefaultLanguage,
        data.settings.googleBaseRegion
      )
      if (data.version === 2) restoreProductCache(db, id, data.products)
    })()
    return { id, name }
  } catch {
    try {
      deleteCredentials(id)
    } catch {
      /* An encrypted orphan is safer than publishing an incomplete project. */
    }
    throw new BackupError('failed')
  }
}

export async function readBackupFile(path: string): Promise<Buffer> {
  const file = await open(path, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > MAX_BACKUP_BYTES) throw new BackupError('invalid')
    // Bound the read even if another process grows the file after stat().
    const buffer = Buffer.alloc(stat.size + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > stat.size) throw new BackupError('invalid')
    return buffer.subarray(0, length)
  } finally {
    await file.close()
  }
}

export async function writeBackupFile(path: string, encrypted: Buffer): Promise<void> {
  const temporary = join(dirname(path), `.iap-backup-${randomUUID()}.tmp`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(encrypted)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, path)
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

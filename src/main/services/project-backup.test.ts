// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
vi.mock('better-sqlite3', async () => {
  const { DatabaseSync } = await import('node:sqlite')

  class SqliteShim {
    private db: InstanceType<typeof DatabaseSync>
    constructor(path: string) {
      // node:sqlite enforces foreign keys by default and better-sqlite3 does
      // not, so start them off: that keeps database.ts's explicit PRAGMA the
      // thing under test rather than something the harness papers over.
      this.db = new DatabaseSync(path, { enableForeignKeyConstraints: false })
    }
    pragma(statement: string): void {
      this.db.exec(`PRAGMA ${statement}`)
    }
    exec(sql: string): void {
      this.db.exec(sql)
    }
    prepare(sql: string): unknown {
      return this.db.prepare(sql)
    }
    transaction<T>(fn: () => T): () => T {
      return () => {
        this.db.exec('BEGIN')
        try {
          const result = fn()
          this.db.exec('COMMIT')
          return result
        } catch (e) {
          this.db.exec('ROLLBACK')
          throw e
        }
      }
    }
    close(): void {
      this.db.close()
    }
  }

  return { default: SqliteShim }
})

const state = vi.hoisted(() => ({
  home: '',
  machine: 'A',
  available: true,
  fail: false,
  backend: 'gnome_libsecret'
}))
vi.mock('electron', () => ({
  app: { getPath: () => state.home },
  dialog: {},
  safeStorage: {
    isEncryptionAvailable: () => state.available,
    getSelectedStorageBackend: () => state.backend,
    // OS keychains are simulated. The real encrypt/decrypt backup is exercised.
    encryptString: (text: string) => {
      if (state.fail) throw new Error('SECRET')
      return Buffer.from(`${state.machine}:${text}`)
    },
    decryptString: (data: Buffer) => {
      if (!data.toString().startsWith(`${state.machine}:`)) throw new Error('Wrong machine')
      return data.toString().slice(2)
    }
  }
}))
import { getDatabase, closeDatabase } from '../db/database'
import {
  createProject,
  findAllProjects,
  findProjectById,
  archiveProject
} from '../db/repositories/project.repo'
import {
  getGoogleBaseRegion,
  getGoogleDefaultLanguage,
  setGoogleBaseRegion,
  setGoogleDefaultLanguage
} from '../db/repositories/google-settings.repo'
import { loadCredentials, saveCredentials } from './credential-store'
import {
  collectProjectBackup,
  restoreProjectBackup,
  readBackupFile,
  writeBackupFile,
  requireSecureStorage
} from './project-backup'
import {
  decryptBackup,
  encryptBackup,
  MAX_BACKUP_BYTES,
  type BackupPayload
} from './project-backup-crypto'

let directory: string
const payload: BackupPayload = {
  version: 1,
  project: { name: 'Example', description: 'Migration' },
  credentials: {
    apple: { appId: '123', keyId: 'KEYID', issuerId: 'ISSUER', privateKey: 'FAKE-APPLE-KEY' },
    google: { packageName: 'com.test', serviceAccountJson: '{"private_key":"FAKE-GOOGLE-KEY"}' }
  },
  settings: { googleDefaultLanguage: 'zh-TW', googleBaseRegion: 'TW' }
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'iap-backup-test-'))
  state.home = join(directory, 'computer-a')
  state.machine = 'A'
  state.available = true
  state.fail = false
  state.backend = 'gnome_libsecret'
})
afterEach(() => {
  closeDatabase()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rmSync(directory, { recursive: true, force: true })
})

describe('project backup persistence', () => {
  it('exports on A and restores on B with new IDs and destination credentials, including only the selected project caches', async () => {
    const source = createProject(payload.project as { name: string; description: string })
    saveCredentials(source.id, payload.credentials)
    setGoogleBaseRegion(source.id, 'TW')
    setGoogleDefaultLanguage(source.id, 'zh-TW')
    getDatabase()
      .prepare('INSERT INTO apple_products (id, project_id) VALUES (?, ?)')
      .run('cached-apple', source.id)
    getDatabase()
      .prepare('INSERT INTO google_products (id, project_id) VALUES (?, ?)')
      .run('cached-google', source.id)
    getDatabase()
      .prepare(
        'UPDATE apple_products SET product_id = ?, reference_name = ?, product_type = ?, state = ?, synced_at = ?, available = ?, territory_count = ?, sort_order = ?, base_price = ?, base_currency = ? WHERE project_id = ?'
      )
      .run(
        'coins',
        'Apple cache',
        'CONSUMABLE',
        'APPROVED',
        '2026-12-01T00:00:00Z',
        1,
        5,
        3,
        '30',
        'TWD',
        source.id
      )
    getDatabase()
      .prepare(
        'UPDATE google_products SET product_id = ?, name = ?, description = ?, status = ?, synced_at = ?, sort_order = ?, purchase_option_id = ?, purchase_option_count = ?, active_purchase_option_count = ?, base_price = ?, base_currency = ? WHERE project_id = ?'
      )
      .run(
        'coins',
        'Google cache',
        'Cached description',
        'ACTIVE',
        '2026-12-01T00:00:00Z',
        2,
        'buy',
        2,
        1,
        '30',
        'TWD',
        source.id
      )
    const sourceApple = getDatabase()
      .prepare('SELECT * FROM apple_products WHERE project_id = ?')
      .get(source.id) as Record<string, unknown>
    const sourceGoogle = getDatabase()
      .prepare('SELECT * FROM google_products WHERE project_id = ?')
      .get(source.id) as Record<string, unknown>
    const other = createProject({ name: 'Not included' })
    getDatabase()
      .prepare('INSERT INTO apple_products (id, project_id) VALUES (?, ?)')
      .run('other-apple', other.id)
    getDatabase()
      .prepare('INSERT INTO google_products (id, project_id) VALUES (?, ?)')
      .run('other-google', other.id)
    const collected = collectProjectBackup(source.id)
    expect(collected).toMatchObject({
      version: 2,
      products: { apple: [{ id: 'cached-apple' }], google: [{ id: 'cached-google' }] }
    })
    const archive = await encryptBackup(collected, 'A-strong-test-password1')
    const originalFile = readFileSync(
      join(state.home, '.iap-manager', 'credentials', `${source.id}.enc`)
    )
    closeDatabase()
    state.home = join(directory, 'computer-b')
    state.machine = 'B'
    const existing = createProject({ name: 'Example' })
    archiveProject(existing.id)
    const imported = restoreProjectBackup(await decryptBackup(archive, 'A-strong-test-password1'))
    expect(imported.id).not.toBe(source.id)
    expect(imported.name).toBe('Example（匯入副本）')
    expect(loadCredentials(imported.id)).toEqual(payload.credentials)
    const destinationFile = readFileSync(
      join(state.home, '.iap-manager', 'credentials', `${imported.id}.enc`)
    )
    expect(destinationFile.equals(originalFile)).toBe(false)
    expect(destinationFile.toString().startsWith('B:')).toBe(true)
    expect(getGoogleBaseRegion(imported.id)).toBe('TW')
    expect(getGoogleDefaultLanguage(imported.id)).toBe('zh-TW')
    expect(findProjectById(imported.id)).toMatchObject({
      has_apple: 1,
      has_google: 1,
      archived_at: null
    })
    // Simulate restarting the destination app before reading its restored caches.
    closeDatabase()
    expect(getDatabase().prepare('SELECT * FROM apple_products').all()).toEqual([
      { ...sourceApple, project_id: imported.id }
    ])
    expect(getDatabase().prepare('SELECT * FROM google_products').all()).toEqual([
      { ...sourceGoogle, project_id: imported.id }
    ])
    const again = restoreProjectBackup(payload)
    expect(again.name).toBe('Example（匯入副本 2）')
    expect(again.id).not.toBe(imported.id)
    expect(findProjectById(existing.id)?.archived_at).toBeTruthy()
  })
  it('rolls back DB inserts and removes new credential files if the DB write fails', () => {
    const existing = createProject({ name: 'Keep' })
    saveCredentials(existing.id, {})
    getDatabase().exec(
      "CREATE TRIGGER fail_import BEFORE INSERT ON project_credentials BEGIN SELECT RAISE(ABORT, 'SECRET'); END"
    )
    expect(() => restoreProjectBackup(payload)).toThrow('failed')
    expect(findAllProjects().map((p) => p.id)).toEqual([existing.id])
    expect(readdirSync(join(state.home, '.iap-manager', 'credentials'))).toEqual([
      `${existing.id}.enc`
    ])
  })
  it('imports the same backup twice on the source computer without losing any project cache', async () => {
    const source = createProject({ name: 'Same project' })
    getDatabase()
      .prepare('INSERT INTO apple_products (id, project_id) VALUES (?, ?)')
      .run('shared', source.id)
    getDatabase()
      .prepare('INSERT INTO google_products (id, project_id) VALUES (?, ?)')
      .run('shared', source.id)
    const original = collectProjectBackup(source.id)
    const archive = await encryptBackup(original, 'A-strong-test-password1')
    const restored = await decryptBackup(archive, 'A-strong-test-password1')
    const first = restoreProjectBackup(restored)
    const second = restoreProjectBackup(restored)
    closeDatabase()
    for (const id of [source.id, first.id, second.id]) {
      const actual = collectProjectBackup(id)
      expect(actual.version).toBe(2)
      if (actual.version !== 2 || original.version !== 2) throw new Error('Expected v2 cache')
      expect(actual.products).toEqual(original.products)
    }
  })
  it('rolls back project, both caches and credentials if restoring the Google cache fails', () => {
    const source = createProject({ name: 'Keep' })
    saveCredentials(source.id, {})
    getDatabase()
      .prepare('INSERT INTO apple_products (id, project_id) VALUES (?, ?)')
      .run('apple', source.id)
    getDatabase()
      .prepare('INSERT INTO google_products (id, project_id) VALUES (?, ?)')
      .run('google', source.id)
    const original = collectProjectBackup(source.id)
    getDatabase().exec(
      "CREATE TRIGGER fail_google_import BEFORE INSERT ON google_products BEGIN SELECT RAISE(ABORT, 'restore failure'); END"
    )
    expect(() => restoreProjectBackup(original)).toThrow('failed')
    expect(findAllProjects().map((p) => p.id)).toEqual([source.id])
    for (const table of ['apple_products', 'google_products'])
      expect(getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toMatchObject({
        n: 1
      })
    expect(readdirSync(join(state.home, '.iap-manager', 'credentials'))).toEqual([
      `${source.id}.enc`
    ])
    expect(collectProjectBackup(source.id)).toEqual(original)
  })
  it('restores legacy backups with empty caches', () => {
    const imported = restoreProjectBackup(payload)
    const exported = collectProjectBackup(imported.id)
    expect(exported).toMatchObject({ version: 2, products: { apple: [], google: [] } })
  })
  it('does not create a project when keychain encryption fails', () => {
    state.fail = true
    expect(() => restoreProjectBackup(payload)).toThrow('failed')
    expect(findAllProjects()).toEqual([])
  })
  it('refuses unavailable storage and Linux plaintext fallback', () => {
    state.available = false
    expect(() => restoreProjectBackup(payload)).toThrow('storage')
    state.available = true
    state.backend = 'basic_text'
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    expect(() => requireSecureStorage()).toThrow('storage')
    expect(findAllProjects()).toEqual([])
  })
  it('refuses missing credentials instead of silently exporting an incomplete project', () => {
    const source = createProject({ name: 'Missing' })
    getDatabase()
      .prepare('UPDATE project_credentials SET has_apple = 1 WHERE project_id = ?')
      .run(source.id)
    expect(() => collectProjectBackup(source.id)).toThrow('missing')
    expect(() => collectProjectBackup('../../outside')).toThrow('missing')
  })
  it('restores projects without keys and preserves partial Google configuration', () => {
    const empty = restoreProjectBackup({ ...payload, credentials: {} })
    expect(loadCredentials(empty.id)).toEqual({})
    expect(findProjectById(empty.id)).toMatchObject({ has_apple: 0, has_google: 0 })
    const partial = restoreProjectBackup({
      ...payload,
      credentials: { google: { packageName: 'com.partial', serviceAccountJson: '' } }
    })
    expect(loadCredentials(partial.id).google?.packageName).toBe('com.partial')
  })
})

describe('backup files', () => {
  it('writes only encrypted content, replaces the approved file and removes temporary files', async () => {
    const path = join(directory, 'project.iap-project')
    writeFileSync(path, 'old')
    const encrypted = await encryptBackup(payload, 'A-strong-test-password1')
    await writeBackupFile(path, encrypted)
    expect(await readBackupFile(path)).toEqual(encrypted)
    expect(readdirSync(directory)).toEqual(['project.iap-project'])
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
  })
  it('rejects oversized files and directories, cleans up on rename failure', async () => {
    const path = join(directory, 'large.iap-project')
    writeFileSync(path, Buffer.alloc(MAX_BACKUP_BYTES + 1))
    await expect(readBackupFile(path)).rejects.toThrow('invalid')
    await expect(readBackupFile(directory)).rejects.toThrow()
    await expect(writeBackupFile(directory, Buffer.from('ciphertext'))).rejects.toThrow()
    expect(readdirSync(directory)).toEqual(['large.iap-project'])
  })
})

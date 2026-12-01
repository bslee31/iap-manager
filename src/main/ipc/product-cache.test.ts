// @vitest-environment node
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { IpcMainInvokeEvent } from 'electron'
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
    transaction<Args extends unknown[], T>(fn: (...args: Args) => T): (...args: Args) => T {
      return (...args: Args) => {
        this.db.exec('BEGIN')
        try {
          const result = fn(...args)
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
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>(),
  apple: vi.fn(),
  google: vi.fn(),
  availability: vi.fn(),
  update: vi.fn(),
  prices: vi.fn(),
  batch: vi.fn(),
  importProducts: vi.fn()
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron', () => ({
  app: { getPath: () => state.home },
  ipcMain: {
    handle: (
      name: string,
      handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>
    ) => state.handlers.set(name, handler)
  },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {}
}))
vi.mock('../services/apple/apple-iap', () => ({
  listInAppPurchases: state.apple,
  getExistingAvailability: state.availability,
  updateInAppPurchase: state.update,
  getIapAllTerritoryPrices: state.prices,
  batchSetAvailability: state.batch,
  updateIapAvailability: vi.fn()
}))
vi.mock('../services/google/google-product', () => ({ listOneTimeProducts: state.google }))
vi.mock('../services/apple/apple-import', () => ({ executeImport: state.importProducts }))
import { getDatabase, closeDatabase } from '../db/database'
import { createProject, deleteProject } from '../db/repositories/project.repo'
import { registerAppleHandlers } from './apple.handlers'
import { registerGoogleHandlers } from './google.handlers'

const invoke = (name: string, ...args: unknown[]) =>
  state.handlers.get(name)!({ sender: {} } as IpcMainInvokeEvent, ...args)
const appleResult = (name: string) => [
  {
    iap: {
      id: 'shared-apple',
      attributes: {
        productId: 'coins',
        referenceName: name,
        inAppPurchaseType: 'CONSUMABLE',
        state: 'APPROVED'
      }
    }
  }
]
beforeEach(() => {
  state.home = mkdtempSync(join(tmpdir(), 'iap-product-cache-'))
  vi.clearAllMocks()
  state.handlers.clear()
  registerAppleHandlers()
  registerGoogleHandlers()
})
afterEach(() => {
  closeDatabase()
  rmSync(state.home, { recursive: true, force: true })
})

function legacyDatabase(): DatabaseSync {
  const dir = join(state.home, '.iap-manager')
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'data.db'))
  db.exec(readFileSync(join(import.meta.dirname, '../db/fixtures/schema-v12.sql'), 'utf8'))
  db.exec(
    "INSERT INTO projects (id,name) VALUES ('legacy','Original'); INSERT INTO project_credentials (project_id) VALUES ('legacy');"
  )
  db.exec(
    "INSERT INTO apple_products (id,project_id,product_id,reference_name,product_type,state,synced_at,available,territory_count,sort_order,base_price,base_currency) VALUES ('shared-apple','legacy','coins','Original','CONSUMABLE','APPROVED','2026-12-01',1,5,7,'30','TWD');"
  )
  db.exec(
    "INSERT INTO google_products (id,project_id,product_id,name,description,status,synced_at,sort_order,purchase_option_id,purchase_option_count,active_purchase_option_count,base_price,base_currency) VALUES ('coins','legacy','coins','Original','Description','ACTIVE','2026-12-01',4,'buy',2,1,'30','TWD');"
  )
  return db
}

describe('project product caches', () => {
  it('keeps Apple products under both the original and imported project after reopening the database', async () => {
    const original = createProject({ name: 'Original' })
    const imported = createProject({ name: 'Imported' })
    state.apple
      .mockResolvedValueOnce(appleResult('Original'))
      .mockResolvedValueOnce(appleResult('Imported'))
    expect(await invoke('apple:fetch-products', original.id)).toMatchObject({ success: true })
    expect(await invoke('apple:fetch-products', imported.id)).toMatchObject({ success: true })
    closeDatabase()
    expect(await invoke('apple:get-cached-products', original.id)).toMatchObject({
      success: true,
      data: [{ referenceName: 'Original' }]
    })
    expect(await invoke('apple:get-cached-products', imported.id)).toMatchObject({
      success: true,
      data: [{ referenceName: 'Imported' }]
    })
  })
  it('does not move Google products from the original to the imported project', async () => {
    const original = createProject({ name: 'Original' })
    const imported = createProject({ name: 'Imported' })
    state.google
      .mockResolvedValueOnce([
        { productId: 'coins', name: 'Original', description: '', status: 'ACTIVE' }
      ])
      .mockResolvedValueOnce([
        { productId: 'coins', name: 'Imported', description: '', status: 'ACTIVE' }
      ])
    expect(await invoke('google:fetch-products', original.id)).toMatchObject({ success: true })
    expect(await invoke('google:fetch-products', imported.id)).toMatchObject({ success: true })
    closeDatabase()
    expect(await invoke('google:get-cached-products', original.id)).toMatchObject({
      success: true,
      data: [{ name: 'Original' }]
    })
    expect(await invoke('google:get-cached-products', imported.id)).toMatchObject({
      success: true,
      data: [{ name: 'Imported' }]
    })
    deleteProject(imported.id)
    expect(await invoke('google:get-cached-products', original.id)).toMatchObject({
      data: [{ name: 'Original' }]
    })
  })
  it('scopes Apple detail and batch cache updates to the selected project', async () => {
    const original = createProject({ name: 'Original' })
    const imported = createProject({ name: 'Imported' })
    state.apple.mockResolvedValue(appleResult('Unchanged'))
    await invoke('apple:fetch-products', original.id)
    await invoke('apple:fetch-products', imported.id)
    const before = getDatabase()
      .prepare('SELECT * FROM apple_products WHERE project_id = ?')
      .get(original.id)
    state.update.mockResolvedValue({ attributes: { referenceName: 'Changed' } })
    state.availability.mockResolvedValue({ territoryIds: ['USA', 'TWN'] })
    state.prices.mockResolvedValue({ basePrice: '50', baseCurrency: 'TWD' })
    state.batch.mockResolvedValue({ success: ['shared-apple'], failed: [] })
    const operations: [string, ...unknown[]][] = [
      ['apple:update-product', { referenceName: 'Changed' }],
      ['apple:sync-availability'],
      ['apple:update-availability', ['USA'], false],
      ['apple:sync-base-price'],
      ['apple:get-all-territory-prices']
    ]
    for (const [channel, ...args] of operations) {
      expect(await invoke(channel, imported.id, 'shared-apple', ...args)).toMatchObject({
        success: true
      })
      expect(
        getDatabase().prepare('SELECT * FROM apple_products WHERE project_id = ?').get(original.id)
      ).toEqual(before)
    }
    expect(
      await invoke('apple:batch-availability', imported.id, ['shared-apple'], false)
    ).toMatchObject({ success: true })
    expect(
      await invoke('apple:batch-set-availability', imported.id, ['shared-apple'], ['USA'], false)
    ).toMatchObject({ success: true })
    expect(
      getDatabase().prepare('SELECT * FROM apple_products WHERE project_id = ?').get(original.id)
    ).toEqual(before)
    expect(await invoke('apple:get-cached-products', imported.id)).toMatchObject({
      data: [{ referenceName: 'Changed', basePrice: '50', territoryCount: 1 }]
    })
  })
  it('keeps product-import cache upserts scoped to the selected project', async () => {
    const original = createProject({ name: 'Original' })
    const imported = createProject({ name: 'Imported' })
    state.apple.mockResolvedValue(appleResult('Original'))
    await invoke('apple:fetch-products', original.id)
    state.importProducts.mockResolvedValue({
      results: [
        {
          productId: 'coins',
          iapId: 'shared-apple',
          created: true,
          availabilityApplied: true,
          priceApplied: true,
          createdState: 'MISSING_METADATA'
        }
      ]
    })
    const products = [
      {
        productId: 'coins',
        referenceName: 'Imported product',
        type: 'CONSUMABLE',
        availability: { territories: ['TWN'] },
        priceSchedule: { basePrice: '90', baseTerritory: 'TWN' }
      }
    ]
    for (let i = 0; i < 2; i++)
      expect(
        await invoke('apple:import-execute', imported.id, products, { TWN: 'TWD' })
      ).toMatchObject({ success: true })
    closeDatabase()
    expect(await invoke('apple:get-cached-products', original.id)).toMatchObject({
      data: [{ referenceName: 'Original' }]
    })
    expect(await invoke('apple:get-cached-products', imported.id)).toMatchObject({
      data: [
        {
          referenceName: 'Imported product',
          basePrice: '90',
          baseCurrency: 'TWD',
          territoryCount: 1
        }
      ]
    })
  })
  it('upgrades existing caches without losing columns and preserves deletion isolation', () => {
    const legacy = legacyDatabase()
    const apple = legacy.prepare('SELECT * FROM apple_products').get()
    const google = legacy.prepare('SELECT * FROM google_products').get()
    legacy.close()
    const db = getDatabase()
    expect(db.prepare('SELECT * FROM apple_products').get()).toEqual(apple)
    expect(db.prepare('SELECT * FROM google_products').get()).toEqual(google)
    const copy = createProject({ name: 'Copy' })
    db.prepare('INSERT INTO apple_products (id,project_id) VALUES (?,?)').run(
      'shared-apple',
      copy.id
    )
    db.prepare('INSERT INTO google_products (id,project_id) VALUES (?,?)').run('coins', copy.id)
    deleteProject(copy.id)
    expect(db.prepare('SELECT * FROM apple_products').get()).toEqual(apple)
    expect(db.prepare('SELECT * FROM google_products').get()).toEqual(google)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    closeDatabase()
    expect(getDatabase().prepare('SELECT * FROM apple_products').get()).toEqual(apple)
  })
  it('rolls back the entire migration if recording its completion fails, and permits retry', () => {
    const legacy = legacyDatabase()
    legacy.exec(
      "CREATE TRIGGER fail_migration BEFORE INSERT ON migrations WHEN NEW.name = '013-project-product-cache-keys' BEGIN SELECT RAISE(ABORT, 'test failure'); END"
    )
    legacy.close()
    expect(() => getDatabase()).toThrow('test failure')
    const inspect = new DatabaseSync(join(state.home, '.iap-manager', 'data.db'))
    expect(
      inspect
        .prepare('PRAGMA table_info(apple_products)')
        .all()
        .find((c) => c.name === 'project_id')?.pk
    ).toBe(0)
    expect(inspect.prepare('SELECT COUNT(*) AS n FROM apple_products').get()).toMatchObject({
      n: 1
    })
    inspect.exec('DROP TRIGGER fail_migration')
    inspect.close()
    expect(getDatabase().prepare('PRAGMA table_info(apple_products)').all()).toContainEqual(
      expect.objectContaining({ name: 'project_id', pk: 1 })
    )
  })
})

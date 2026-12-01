import type Database from 'better-sqlite3'

interface CommonProductCache {
  id: string
  product_id: string | null
  synced_at: string | null
  sort_order: number
  base_price: string | null
  base_currency: string | null
}
export interface AppleProductCache extends CommonProductCache {
  reference_name: string | null
  product_type: string | null
  state: string | null
  available: number
  territory_count: number
}
export interface GoogleProductCache extends CommonProductCache {
  name: string | null
  description: string | null
  status: string | null
  purchase_option_id: string | null
  purchase_option_count: number
  active_purchase_option_count: number
}
export interface ProjectProductCache {
  apple: AppleProductCache[]
  google: GoogleProductCache[]
}
const MAX_PRODUCTS = 100000
const appleColumns = [
  'id',
  'product_id',
  'reference_name',
  'product_type',
  'state',
  'synced_at',
  'available',
  'territory_count',
  'sort_order',
  'base_price',
  'base_currency'
] as const
const googleColumns = [
  'id',
  'product_id',
  'name',
  'description',
  'status',
  'synced_at',
  'sort_order',
  'purchase_option_id',
  'purchase_option_count',
  'active_purchase_option_count',
  'base_price',
  'base_currency'
] as const

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid cache')
  return value as Record<string, unknown>
}
function text(value: unknown, max = 1024): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || value.length > max || value.includes('\0'))
    throw new Error('invalid cache')
  return value
}
function integer(value: unknown, max = 2147483647): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max)
    throw new Error('invalid cache')
  return value
}
function common(row: Record<string, unknown>): CommonProductCache {
  const id = text(row.id)
  if (!id) throw new Error('invalid cache')
  return {
    id,
    product_id: text(row.product_id),
    synced_at: text(row.synced_at, 128),
    sort_order: integer(row.sort_order),
    base_price: text(row.base_price, 128),
    base_currency: text(row.base_currency, 32)
  }
}
function rows<T extends CommonProductCache>(
  value: unknown,
  parse: (row: Record<string, unknown>) => T
): T[] {
  if (!Array.isArray(value) || value.length > MAX_PRODUCTS) throw new Error('invalid cache')
  const ids = new Set<string>()
  return value.map((value) => {
    const row = parse(record(value))
    if (ids.has(row.id)) throw new Error('invalid cache')
    ids.add(row.id)
    return row
  })
}

// Only known cache fields are accepted. In particular, archive-supplied
// project IDs and SQL/schema content never control the destination database.
export function validateProductCache(value: unknown): ProjectProductCache {
  const cache = record(value)
  const apple = rows(cache.apple, (row) => ({
    ...common(row),
    reference_name: text(row.reference_name),
    product_type: text(row.product_type, 128),
    state: text(row.state, 128),
    available: integer(row.available, 1),
    territory_count: integer(row.territory_count)
  }))
  const google = rows(cache.google, (row) => ({
    ...common(row),
    name: text(row.name),
    description: text(row.description, 65536),
    status: text(row.status, 128),
    purchase_option_id: text(row.purchase_option_id),
    purchase_option_count: integer(row.purchase_option_count),
    active_purchase_option_count: integer(row.active_purchase_option_count)
  }))
  if (apple.length + google.length > MAX_PRODUCTS) throw new Error('invalid cache')
  return { apple, google }
}

export function collectProductCache(db: Database.Database, projectId: string): ProjectProductCache {
  return validateProductCache({
    apple: db
      .prepare(
        `SELECT ${appleColumns.join(', ')} FROM apple_products WHERE project_id = ? ORDER BY sort_order, id LIMIT ?`
      )
      .all(projectId, MAX_PRODUCTS + 1),
    google: db
      .prepare(
        `SELECT ${googleColumns.join(', ')} FROM google_products WHERE project_id = ? ORDER BY sort_order, id LIMIT ?`
      )
      .all(projectId, MAX_PRODUCTS + 1)
  })
}

// The caller wraps project metadata and both caches in one transaction.
export function restoreProductCache(
  db: Database.Database,
  projectId: string,
  products: ProjectProductCache
): void {
  const apple = db.prepare(
    `INSERT INTO apple_products (project_id, ${appleColumns.join(', ')}) VALUES (?, ${appleColumns.map(() => '?').join(', ')})`
  )
  for (const row of products.apple)
    apple.run(projectId, ...appleColumns.map((column) => row[column]))
  const google = db.prepare(
    `INSERT INTO google_products (project_id, ${googleColumns.join(', ')}) VALUES (?, ${googleColumns.map(() => '?').join(', ')})`
  )
  for (const row of products.google)
    google.run(projectId, ...googleColumns.map((column) => row[column]))
}

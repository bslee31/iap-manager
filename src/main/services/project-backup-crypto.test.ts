// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  decryptBackup,
  encryptBackup,
  MAX_BACKUP_BYTES,
  validatePayload,
  validatePassword,
  validateExportPassword,
  type BackupPayload
} from './project-backup-crypto'

const password = '密碼不會寫進備份檔-Password-123'
const payload: BackupPayload = {
  version: 1,
  project: { name: '跨電腦測試', description: '設定與金鑰' },
  credentials: {
    apple: {
      appId: '123',
      keyId: 'KEYID',
      issuerId: 'ISSUER',
      privateKey: 'FAKE-APPLE-PRIVATE-KEY'
    },
    google: {
      packageName: 'com.test.app',
      serviceAccountJson: JSON.stringify({
        type: 'service_account',
        private_key: 'FAKE-GOOGLE-KEY',
        client_email: 'test@example.invalid'
      })
    }
  },
  settings: { googleDefaultLanguage: 'zh-TW', googleBaseRegion: 'TW' }
}

describe('portable encrypted backup', () => {
  it('round-trips all settings and credentials; randomizes each export without exposing contents', async () => {
    const a = await encryptBackup(payload, password)
    const b = await encryptBackup(payload, password)
    expect(a.equals(b)).toBe(false)
    for (const text of [
      password,
      payload.project.name,
      'FAKE-APPLE-PRIVATE-KEY',
      'FAKE-GOOGLE-KEY',
      'com.test.app'
    ])
      expect(a.includes(Buffer.from(text))).toBe(false)
    expect(await decryptBackup(a, password)).toEqual(payload)
    expect(await decryptBackup(b, password)).toEqual(payload)
  })
  it('rejects a wrong password and tampering with salt, nonce, tag and ciphertext', async () => {
    const file = await encryptBackup(payload, password)
    await expect(decryptBackup(file, 'incorrect-password')).rejects.toMatchObject({
      code: 'invalid'
    })
    for (const offset of [9, 41, 53, file.length - 1]) {
      const changed = Buffer.from(file)
      changed[offset] ^= 1
      await expect(decryptBackup(changed, password)).rejects.toMatchObject({ code: 'invalid' })
    }
    await expect(decryptBackup(file.subarray(0, file.length - 1), password)).rejects.toMatchObject({
      code: 'invalid'
    })
  }, 15000)
  it('rejects unsupported versions, oversized and non-backup files before expensive decryption', async () => {
    const file = await encryptBackup(payload, password)
    file[8] = 3
    await expect(decryptBackup(file, password)).rejects.toMatchObject({ code: 'version' })
    for (const invalid of [
      Buffer.from('{}'),
      Buffer.alloc(MAX_BACKUP_BYTES + 1),
      file.subarray(0, 60)
    ]) {
      await expect(decryptBackup(invalid, password)).rejects.toMatchObject({ code: 'invalid' })
    }
  })
  it('validates password length without normalizing the password', () => {
    for (const invalid of ['', '12345678901', 'x'.repeat(1025), '密'.repeat(342), null])
      expect(() => validatePassword(invalid)).toThrow()
    expect(() => validatePassword('密'.repeat(12))).not.toThrow()
  })
  it('enforces uppercase and digit rules on new exports, including direct encryption calls', async () => {
    for (const invalid of [
      'lowercase-password1',
      'Uppercase-no-digits',
      '123456789012',
      '密'.repeat(12),
      'Ａaaaaaaaaaa1'
    ]) {
      expect(() => validateExportPassword(invalid)).toThrow('passwordComplexity')
      await expect(encryptBackup(payload, invalid)).rejects.toMatchObject({
        code: 'passwordComplexity'
      })
    }
    expect(() => validateExportPassword('Abcdefghijk1')).not.toThrow()
    expect(() => validateExportPassword('ABCDEFGHIJK1')).not.toThrow()
    expect(() => validateExportPassword('密'.repeat(10) + 'A1')).not.toThrow()
    expect(() => validateExportPassword('Abc1')).toThrow('password')
  })
  it('decrypts a historical v1 backup with a password lacking uppercase letters and digits', async () => {
    const legacyFile = Buffer.from(
      'SUFQQkFDSyEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQECAgICAgICAgICAgJdd7qybmxGJm+HR+h6YbgC1OLWCaMN4wiVy4/4Tb662Vfa9FeJEjLaFAK+sg3TdkRZC3cHgM3AjUtd2Df4fnWF/AFP2C2ysWgxN+Ng+Zr8CNVjq/eRxuZcmMmjS+Gam78aWCVVkbH0u9MT5FHt3J2HT2dzILFhwh5nK+Z9//Puzndr+twvFrlNZCDGXZZcrXTq5RkVDOzkW+UZum57ueQ=',
      'base64'
    )
    await expect(decryptBackup(legacyFile, 'legacy-test-password')).resolves.toMatchObject({
      project: { name: 'Legacy' },
      credentials: {}
    })
  })
  it('allows empty or partially configured projects and drops IDs, paths and caches', () => {
    const clean = validatePayload({
      ...payload,
      id: '../../escape',
      products: ['secret'],
      credentials: { google: { packageName: 'com.partial' } }
    })
    expect(clean.credentials.google).toEqual({ packageName: 'com.partial', serviceAccountJson: '' })
    expect(clean).not.toHaveProperty('id')
    expect(clean).not.toHaveProperty('products')
    expect(validatePayload({ ...payload, credentials: {} }).credentials).toEqual({})
  })
  it('encrypts v2 cache data and authenticates the version header', async () => {
    const apple = {
      id: 'cached',
      product_id: 'coins',
      reference_name: 'Cache-only name',
      product_type: 'CONSUMABLE',
      state: 'APPROVED',
      synced_at: null,
      available: 1,
      territory_count: 2,
      sort_order: 0,
      base_price: '30',
      base_currency: 'TWD'
    }
    const v2: BackupPayload = { ...payload, version: 2, products: { apple: [apple], google: [] } }
    const archive = await encryptBackup(v2, password)
    expect(archive[8]).toBe(2)
    expect(archive.includes(Buffer.from(apple.reference_name))).toBe(false)
    expect(await decryptBackup(archive, password)).toEqual(v2)
    archive[8] = 1
    await expect(decryptBackup(archive, password)).rejects.toMatchObject({ code: 'invalid' })
  })
  it('rejects malformed, duplicate and oversized v2 cache collections and ignores foreign project IDs', () => {
    const apple = {
      id: 'cached',
      product_id: 'coins',
      reference_name: 'Cache',
      product_type: 'CONSUMABLE',
      state: 'APPROVED',
      synced_at: null,
      available: 1,
      territory_count: 2,
      sort_order: 0,
      base_price: '30',
      base_currency: 'TWD'
    }
    const v2 = { ...payload, version: 2, products: { apple: [apple], google: [] } }
    for (const products of [
      null,
      {},
      { apple: [apple, apple], google: [] },
      { apple: [{ ...apple, sort_order: -1 }], google: [] },
      { apple: [{ ...apple, available: 2 }], google: [] },
      { apple: Array(100001).fill(apple), google: [] },
      { apple: [], google: [{ id: 'missing-fields' }] }
    ]) {
      expect(() => validatePayload({ ...v2, products })).toThrow('invalid')
    }
    const validated = validatePayload({
      ...v2,
      products: {
        apple: [{ ...apple, project_id: 'victim', sql: 'DROP TABLE projects' }],
        google: []
      }
    })
    expect(validated).toEqual(v2)
  })
  it('rejects malformed payloads and never surfaces JSON parser contents', () => {
    const malformed: unknown[] = [
      null,
      [],
      { ...payload, version: 99 },
      { ...payload, project: { name: '', description: null } },
      { ...payload, settings: [] },
      { ...payload, credentials: { apple: { privateKey: 123 } } },
      { ...payload, credentials: { google: { serviceAccountJson: 'SECRET malformed JSON' } } }
    ]
    for (const value of malformed) {
      expect(() => validatePayload(value)).toThrow()
      try {
        validatePayload(value)
      } catch (error) {
        expect(String(error)).not.toContain('SECRET')
      }
    }
  })
})

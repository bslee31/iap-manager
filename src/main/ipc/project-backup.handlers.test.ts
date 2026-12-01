// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { IpcMainInvokeEvent } from 'electron'
import type { BackupResult, ProjectBackupPreview } from '../../preload/project-backup.types'

type Handler = (
  event: IpcMainInvokeEvent,
  ...args: unknown[]
) => Promise<BackupResult<unknown>> | BackupResult<unknown>
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  open: vi.fn(),
  save: vi.fn(),
  collect: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  restore: vi.fn(),
  secure: vi.fn(),
  decrypt: vi.fn(),
  encrypt: vi.fn()
}))
vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { fromWebContents: (sender: unknown) => ({ webContents: sender }) },
  ipcMain: { handle: (channel: string, handler: Handler) => mocks.handlers.set(channel, handler) },
  dialog: { showOpenDialog: mocks.open, showSaveDialog: mocks.save }
}))
vi.mock('../services/project-backup', () => ({
  collectProjectBackup: mocks.collect,
  readBackupFile: mocks.read,
  writeBackupFile: mocks.write,
  restoreProjectBackup: mocks.restore,
  requireSecureStorage: mocks.secure
}))
vi.mock('../services/project-backup-crypto', async (original) => ({
  ...(await original<typeof import('../services/project-backup-crypto')>()),
  decryptBackup: mocks.decrypt,
  encryptBackup: mocks.encrypt
}))
import { registerProjectBackupHandlers } from './project-backup.handlers'
import { BackupError } from '../services/project-backup-crypto'

const secret = 'FAKE-PRIVATE-SECRET'
const payload = {
  version: 1,
  project: { name: 'Test', description: null },
  credentials: {
    apple: { appId: '123', keyId: 'KEY', issuerId: 'ISSUER', privateKey: secret },
    google: { packageName: 'com.test', serviceAccountJson: secret }
  },
  settings: {}
}
const senders: EventEmitter[] = []
function event(id = 1): IpcMainInvokeEvent {
  const sender = Object.assign(new EventEmitter(), {
    id,
    mainFrame: { url: 'http://localhost:5173/#/projects' },
    isDestroyed: () => false
  })
  senders.push(sender)
  return { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent
}
const invoke = (channel: string, e: IpcMainInvokeEvent, ...args: unknown[]) =>
  Promise.resolve(mocks.handlers.get(`project:backup-${channel}`)!(e, ...args))
async function preview(e: IpcMainInvokeEvent): Promise<ProjectBackupPreview> {
  const result = await invoke('preview', e, 'strong-test-password')
  expect(result.success).toBe(true)
  return (result as { data: ProjectBackupPreview }).data
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.handlers.clear()
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173')
  mocks.open.mockResolvedValue({ canceled: false, filePaths: ['/backup.iap-project'] })
  mocks.save.mockResolvedValue({ canceled: false, filePath: '/approved.iap-project' })
  mocks.read.mockResolvedValue(Buffer.from('encrypted'))
  mocks.decrypt.mockResolvedValue(payload)
  mocks.collect.mockReturnValue(payload)
  mocks.encrypt.mockResolvedValue(Buffer.from('encrypted'))
  mocks.restore.mockReturnValue({ id: 'new-id', name: 'Test' })
  registerProjectBackupHandlers()
})
afterEach(() => {
  for (const sender of senders.splice(0)) sender.emit('destroyed')
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('project backup IPC boundaries', () => {
  it('returns only a safe preview, requires confirmation, binds tokens to a window and rejects replay', async () => {
    const owner = event(1)
    const other = event(2)
    const summary = await preview(owner)
    expect(JSON.stringify(summary)).not.toContain(secret)
    expect(summary).toMatchObject({
      name: 'Test',
      appleAppId: '123',
      hasAppleKey: true,
      hasGoogleKey: true,
      includesProductCache: false,
      appleProductCount: 0,
      googleProductCount: 0
    })
    expect(mocks.restore).not.toHaveBeenCalled()
    expect((await invoke('import', other, summary.token)).success).toBe(false)
    expect((await invoke('import', owner, 'wrong-token')).success).toBe(false)
    expect((await invoke('import', owner, summary.token)).success).toBe(true)
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith(payload)
    expect((await invoke('import', owner, summary.token)).success).toBe(false)
  })
  it('previews cache counts without returning cached rows or credentials', async () => {
    mocks.decrypt.mockResolvedValue({
      ...payload,
      version: 2,
      products: { apple: [{ private: secret }], google: [{ private: secret }, { private: secret }] }
    })
    const summary = await preview(event())
    expect(summary).toMatchObject({
      includesProductCache: true,
      appleProductCount: 1,
      googleProductCount: 2
    })
    expect(summary).not.toHaveProperty('products')
    expect(JSON.stringify(summary)).not.toContain(secret)
  })
  it('expires decrypted previews and clears them on cancel and navigation', async () => {
    vi.useFakeTimers()
    const e = event()
    let summary = await preview(e)
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect((await invoke('import', e, summary.token)).success).toBe(false)
    summary = await preview(e)
    await invoke('cancel', e)
    expect((await invoke('import', e, summary.token)).success).toBe(false)
    summary = await preview(e)
    e.sender.emit('did-start-navigation', {}, 'http://elsewhere', false, true)
    expect((await invoke('import', e, summary.token)).success).toBe(false)
    expect(mocks.restore).not.toHaveBeenCalled()
  })
  it('rejects subframes and unexpected origins before decrypting or exporting', async () => {
    const e = event()
    const child = { ...e, senderFrame: { url: 'http://localhost:5173' } } as IpcMainInvokeEvent
    expect((await invoke('preview', child, 'strong-test-password')).success).toBe(false)
    Object.assign(e.sender.mainFrame, { url: 'https://attacker.invalid/' })
    expect((await invoke('export', e, 'id', 'Strong-test-password1')).success).toBe(false)
    expect(mocks.open).not.toHaveBeenCalled()
    expect(mocks.collect).not.toHaveBeenCalled()
  })
  it('does not decrypt on cancellation or write on save cancellation', async () => {
    mocks.open.mockResolvedValue({ canceled: true, filePaths: [] })
    mocks.save.mockResolvedValue({ canceled: true })
    const e = event()
    expect(await invoke('preview', e, 'strong-test-password')).toEqual({
      success: true,
      data: null
    })
    expect(await invoke('export', e, 'id', 'Strong-test-password1')).toEqual({
      success: true,
      data: null
    })
    expect(mocks.decrypt).not.toHaveBeenCalled()
    expect(mocks.write).not.toHaveBeenCalled()
  })
  it('bounds concurrent work and prevents canceled pending operations from publishing previews', async () => {
    let finish!: (value: unknown) => void
    mocks.open.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const e = event()
    const pending = invoke('preview', e, 'strong-test-password')
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalled())
    expect((await invoke('export', e, 'id', 'Strong-test-password1')).success).toBe(false)
    await invoke('cancel', e)
    finish({ canceled: false, filePaths: ['/backup.iap-project'] })
    expect((await pending).success).toBe(false)
    expect(mocks.decrypt).not.toHaveBeenCalled()
  })
  it('returns controlled errors without revealing private data', async () => {
    const e = event()
    mocks.decrypt.mockRejectedValue(new Error(secret))
    const result = await invoke('preview', e, 'strong-test-password')
    expect(result.success).toBe(false)
    expect(JSON.stringify(result)).not.toContain(secret)
    mocks.decrypt.mockRejectedValue(new BackupError('invalid'))
    expect(await invoke('preview', e, 'strong-test-password')).toMatchObject({
      success: false,
      error: '密碼錯誤，或備份檔案已損毀／格式不正確。'
    })
  })
  it('writes encrypted bytes to precisely the user-approved path and rejects short passwords', async () => {
    const e = event()
    expect((await invoke('export', e, 'id', 'short')).success).toBe(false)
    for (const invalid of ['lowercase-password1', 'Uppercase-no-digits', '123456789012']) {
      const rejected = await invoke('export', e, 'id', invalid)
      expect(rejected).toMatchObject({ success: false, error: expect.stringContaining('大寫字母') })
    }
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.collect).not.toHaveBeenCalled()
    mocks.save.mockResolvedValue({ canceled: false, filePath: '/user-approved.custom' })
    expect((await invoke('export', e, 'id', 'Strong-test-password1')).success).toBe(true)
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      '/user-approved.custom',
      Buffer.from('encrypted')
    )
  })
})

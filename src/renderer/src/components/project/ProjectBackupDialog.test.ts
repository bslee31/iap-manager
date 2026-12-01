import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import i18n from '../../i18n'
import ProjectBackupDialog from './ProjectBackupDialog.vue'

const api = {
  exportProjectBackup: vi.fn(),
  previewProjectBackup: vi.fn(),
  importProjectBackup: vi.fn(),
  cancelProjectBackup: vi.fn()
}
let app: App | undefined
let container: HTMLElement
let close: ReturnType<typeof vi.fn>
let imported: ReturnType<typeof vi.fn>
function mount(mode: 'export' | 'import') {
  app = createApp(ProjectBackupDialog, {
    mode,
    project: mode === 'export' ? { id: 'project-id', name: 'Test project' } : undefined,
    onClose: close,
    onImported: imported
  })
  app.use(createPinia())
  app.use(i18n)
  app.mount(container)
}
async function input(id: string, value: string) {
  const element = document.getElementById(id) as HTMLInputElement
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
async function submit() {
  document
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await nextTick()
  await nextTick()
}
beforeEach(() => {
  vi.resetAllMocks()
  Object.defineProperty(window, 'api', { configurable: true, value: api })
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (
    this: HTMLDialogElement
  ) {
    this.open = true
  })
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
    this: HTMLDialogElement
  ) {
    this.open = false
  })
  api.cancelProjectBackup.mockResolvedValue({ success: true, data: null })
  close = vi.fn()
  imported = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
})
afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('project backup dialog', () => {
  it('requires matching export passwords and clears the password after export', async () => {
    mount('export')
    await input('backup-password', 'Strong-test-password1')
    await input('backup-confirmation', 'Different-test-password2')
    await submit()
    expect(api.exportProjectBackup).not.toHaveBeenCalled()
    expect(document.querySelector('[role=alert]')?.textContent).toContain('不一致')
    api.exportProjectBackup.mockResolvedValue({ success: true, data: true })
    await input('backup-confirmation', 'Strong-test-password1')
    await submit()
    expect(api.exportProjectBackup).toHaveBeenCalledExactlyOnceWith(
      'project-id',
      'Strong-test-password1'
    )
    expect((document.getElementById('backup-password') as HTMLInputElement).value).toBe('')
    expect(close).toHaveBeenCalledOnce()
  })
  it('rejects export passwords without uppercase letters or digits before calling IPC', async () => {
    mount('export')
    expect(document.getElementById('backup-password-rules')?.textContent).toContain('至少 12')
    for (const invalid of ['lowercase-password1', 'Uppercase-no-digits', '123456789012']) {
      await input('backup-password', invalid)
      await input('backup-confirmation', invalid)
      await submit()
      expect(document.querySelector('[role=alert]')?.textContent).toContain('大寫字母')
      expect(api.exportProjectBackup).not.toHaveBeenCalled()
    }
  })
  it('previews before import and only submits the token after confirmation', async () => {
    api.previewProjectBackup.mockResolvedValue({
      success: true,
      data: {
        token: 'opaque-token',
        name: 'Imported',
        description: 'Description',
        appleAppId: '123',
        googlePackageName: null,
        hasAppleKey: true,
        hasGoogleKey: false,
        includesProductCache: true,
        appleProductCount: 30,
        googleProductCount: 17
      }
    })
    api.importProjectBackup.mockResolvedValue({
      success: true,
      data: { id: 'new', name: 'Imported' }
    })
    mount('import')
    await input('backup-password', 'strong-test-password')
    await submit()
    expect(api.previewProjectBackup).toHaveBeenCalledExactlyOnceWith('strong-test-password')
    expect(api.importProjectBackup).not.toHaveBeenCalled()
    expect(document.querySelector('section')?.textContent).toContain('Imported')
    expect(document.querySelector('section')?.textContent).toContain('Apple 商品快取：30 筆')
    expect(document.querySelector('section')?.textContent).toContain('Google 商品快取：17 筆')
    expect(document.querySelector('input[type=password]')).toBeNull()
    await submit()
    expect(api.importProjectBackup).toHaveBeenCalledExactlyOnceWith('opaque-token')
    expect(imported).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })
  it('explains when an older backup has no product cache', async () => {
    api.previewProjectBackup.mockResolvedValue({
      success: true,
      data: {
        token: 'legacy',
        name: 'Legacy',
        description: null,
        appleAppId: null,
        googlePackageName: null,
        hasAppleKey: false,
        hasGoogleKey: false,
        includesProductCache: false,
        appleProductCount: 0,
        googleProductCount: 0
      }
    })
    mount('import')
    await input('backup-password', 'legacy-test-password')
    await submit()
    expect(document.querySelector('section')?.textContent).toContain('舊版備份，未包含商品快取')
  })
  it('shows errors, allows retry, and clears the pending session when closed', async () => {
    api.previewProjectBackup.mockResolvedValue({ success: false, error: '密碼錯誤' })
    mount('import')
    await input('backup-password', 'strong-test-password')
    await submit()
    expect(document.querySelector('[role=alert]')?.textContent).toBe('密碼錯誤')
    expect((document.querySelector('button[type=submit]') as HTMLButtonElement).disabled).toBe(
      false
    )
    expect((document.getElementById('backup-password') as HTMLInputElement).value).toBe('')
    app?.unmount()
    app = undefined
    expect(api.cancelProjectBackup).toHaveBeenCalledOnce()
  })
})

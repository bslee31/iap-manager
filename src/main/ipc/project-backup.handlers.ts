import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { t } from '../i18n'
import {
  BackupError,
  decryptBackup,
  encryptBackup,
  validatePassword,
  validateExportPassword,
  type BackupPayload
} from '../services/project-backup-crypto'
import {
  collectProjectBackup,
  readBackupFile,
  requireSecureStorage,
  restoreProjectBackup,
  writeBackupFile
} from '../services/project-backup'
import type { BackupResult, ProjectBackupPreview } from '../../preload/project-backup.types'

const PREVIEW_LIFETIME = 5 * 60 * 1000
const filters = [{ name: 'IAP Manager 專案備份', extensions: ['iap-project'] }]

function buildProjectBackupFileName(projectName: string): string {
  // Limit to 60 Unicode code points (at most 240 UTF-8 bytes), leaving room
  // for the extension on macOS and Windows. Never interpret names as paths.
  let name = [...projectName.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')]
    .slice(0, 60)
    .join('')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
  if (!name) name = 'project'
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) name = `_${name}`
  return `${name}.iap-project`
}

export function registerProjectBackupHandlers(): void {
  const sessions = new WeakMap<
    WebContents,
    { token: string; payload: BackupPayload; expires: number; timer: ReturnType<typeof setTimeout> }
  >()
  const watched = new WeakSet<WebContents>()
  const generations = new WeakMap<WebContents, number>()
  let busy = false
  function clear(sender: WebContents): void {
    const session = sessions.get(sender)
    if (session) clearTimeout(session.timer)
    sessions.delete(sender)
    generations.set(sender, (generations.get(sender) ?? 0) + 1)
  }
  function owner(event: IpcMainInvokeEvent): BrowserWindow {
    const window = BrowserWindow.fromWebContents(event.sender)
    const expected =
      !app.isPackaged && process.env.ELECTRON_RENDERER_URL
        ? process.env.ELECTRON_RENDERER_URL
        : pathToFileURL(join(__dirname, '../renderer/index.html')).href
    const normalize = (url: string): string => {
      const parsed = new URL(url)
      parsed.hash = ''
      return parsed.href
    }
    if (
      !window ||
      event.senderFrame !== event.sender.mainFrame ||
      normalize(event.senderFrame.url) !== normalize(expected)
    )
      throw new BackupError('failed')
    if (!watched.has(event.sender)) {
      watched.add(event.sender)
      event.sender.once('destroyed', () => clear(event.sender))
      event.sender.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) clear(event.sender)
      })
    }
    return window
  }
  function register<T>(
    channel: string,
    operation: (
      event: IpcMainInvokeEvent,
      window: BrowserWindow,
      active: () => void,
      ...args: unknown[]
    ) => Promise<T> | T
  ): void {
    ipcMain.handle(channel, async (event, ...args): Promise<BackupResult<T>> => {
      let acquired = false
      try {
        const window = owner(event)
        if (busy) throw new BackupError('busy')
        busy = acquired = true
        const generation = generations.get(event.sender) ?? 0
        const active = (): void => {
          if (event.sender.isDestroyed() || (generations.get(event.sender) ?? 0) !== generation)
            throw new BackupError('expired')
        }
        return { success: true, data: await operation(event, window, active, ...args) }
      } catch (error) {
        return {
          success: false,
          error: t(`backup.error.${error instanceof BackupError ? error.code : 'failed'}`)
        }
      } finally {
        if (acquired) busy = false
      }
    })
  }
  register('project:backup-export', async (_event, window, active, id, password) => {
    validateExportPassword(password)
    const payload = collectProjectBackup(id as string)
    const { dialog } = await import('electron')
    const result = await dialog.showSaveDialog(window, {
      title: t('backup.exportTitle'),
      defaultPath: buildProjectBackupFileName(payload.project.name),
      filters
    })
    if (result.canceled || !result.filePath) return null
    active()
    const encrypted = await encryptBackup(payload, password)
    active()
    // Write exactly the path approved by the native overwrite dialog.
    await writeBackupFile(result.filePath, encrypted)
    return true
  })
  register(
    'project:backup-preview',
    async (event, window, active, password): Promise<ProjectBackupPreview | null> => {
      validatePassword(password)
      requireSecureStorage()
      const previous = sessions.get(event.sender)
      if (previous) clearTimeout(previous.timer)
      sessions.delete(event.sender)
      const { dialog } = await import('electron')
      const result = await dialog.showOpenDialog(window, {
        title: t('backup.importTitle'),
        properties: ['openFile'],
        filters
      })
      if (result.canceled || !result.filePaths[0]) return null
      active()
      const payload = await decryptBackup(await readBackupFile(result.filePaths[0]), password)
      active()
      const token = randomUUID()
      const timer = setTimeout(() => clear(event.sender), PREVIEW_LIFETIME)
      timer.unref()
      sessions.set(event.sender, {
        token,
        payload,
        expires: Date.now() + PREVIEW_LIFETIME,
        timer
      })
      return {
        token,
        name: payload.project.name,
        description: payload.project.description,
        appleAppId: payload.credentials.apple?.appId ?? null,
        googlePackageName: payload.credentials.google?.packageName ?? null,
        hasAppleKey: !!payload.credentials.apple?.privateKey,
        hasGoogleKey: !!payload.credentials.google?.serviceAccountJson,
        includesProductCache: payload.version === 2,
        appleProductCount: payload.version === 2 ? payload.products.apple.length : 0,
        googleProductCount: payload.version === 2 ? payload.products.google.length : 0
      }
    }
  )
  register('project:backup-import', (event, _window, _active, token) => {
    const session = sessions.get(event.sender)
    if (
      !session ||
      typeof token !== 'string' ||
      token !== session.token ||
      Date.now() >= session.expires
    )
      throw new BackupError('expired')
    clear(event.sender)
    return restoreProjectBackup(session.payload)
  })
  ipcMain.handle('project:backup-cancel', (event): BackupResult<null> => {
    try {
      owner(event)
      clear(event.sender)
      return { success: true, data: null }
    } catch {
      return { success: false, error: t('backup.error.failed') }
    }
  })
}

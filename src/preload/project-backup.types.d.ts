export type BackupResult<T> = { success: true; data: T } | { success: false; error: string }
export interface ProjectBackupPreview {
  token: string
  name: string
  description: string | null
  appleAppId: string | null
  googlePackageName: string | null
  hasAppleKey: boolean
  hasGoogleKey: boolean
  includesProductCache: boolean
  appleProductCount: number
  googleProductCount: number
}

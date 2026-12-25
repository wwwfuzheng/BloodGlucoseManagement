import { SCHEMA_VERSION, type BackupData } from './schema'
import type { EpochMs } from '../engine/types'
import type { Repository } from './repo'

export interface BackupFile { app: 'bg-trial'; schemaVersion: number; exportedAt: EpochMs; data: BackupData }

export class BackupError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'BackupError'
  }
}

const DAY_MS = 86_400_000
const DATA_ARRAYS = ['paramVersions', 'doses', 'meals', 'bgReadings', 'trials', 'foods'] as const

/** Build the backup file without touching meta (lastBackupAt is only marked after delivery). */
export async function buildBackup(repo: Repository, now: EpochMs): Promise<BackupFile> {
  return { app: 'bg-trial', schemaVersion: SCHEMA_VERSION, exportedAt: now, data: await repo.exportAll() }
}

export async function markBackedUp(repo: Repository, now: EpochMs): Promise<void> {
  await repo.saveMeta({ ...(await repo.getMeta()), lastBackupAt: now })
}

/** build + mark in one step (kept for compatibility; UI flows deliver the file before marking). */
export async function exportBackup(repo: Repository, now: EpochMs): Promise<BackupFile> {
  const file = await buildBackup(repo, now)
  await markBackedUp(repo, now)
  return file
}

export function parseBackup(text: string): BackupFile {
  const invalid = () => new BackupError('不是有效的备份文件')
  let raw: unknown
  try { raw = JSON.parse(text) } catch { throw invalid() }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw invalid()
  const o = raw as Record<string, unknown>
  if (o.app !== 'bg-trial') throw invalid()
  if (typeof o.schemaVersion !== 'number') throw invalid()
  if (o.schemaVersion > SCHEMA_VERSION) throw new BackupError('备份来自更新版本的应用，请先升级')
  const d = o.data
  if (typeof d !== 'object' || d === null || Array.isArray(d)) throw invalid()
  for (const k of DATA_ARRAYS) if (!Array.isArray((d as Record<string, unknown>)[k])) throw invalid()
  // 第 1 版备份没有运动，第 1、2 版没有专项校准
  for (const k of ['exercises', 'calibTests']) {
    const rows = (d as Record<string, unknown>)[k]
    if (rows !== undefined && !Array.isArray(rows)) throw invalid()
  }
  return raw as BackupFile
}

export async function importBackup(repo: Repository, file: BackupFile, mode: 'replace' | 'merge'): Promise<void> {
  try {
    await repo.importAll(file.data, mode)
  } catch (e) {
    throw new BackupError('备份内容有误，未导入任何数据', { cause: e })
  }
}

export function needsBackupReminder(
  lastBackupAt: EpochMs | undefined, setupAt: EpochMs, intervalDays: number, now: EpochMs,
): boolean {
  return now - (lastBackupAt ?? setupAt) >= intervalDays * DAY_MS
}

export function backupFileName(exportedAt: EpochMs): string {
  const d = new Date(exportedAt)
  const p = (n: number) => String(n).padStart(2, '0')
  return `血糖试算备份-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.json`
}

/** false only when the user cancelled the share sheet (AbortError); true otherwise. */
export async function downloadBackup(file: BackupFile): Promise<boolean> {
  const f = new File([JSON.stringify(file, null, 2)], backupFileName(file.exportedAt), { type: 'application/json' })
  if (navigator.canShare?.({ files: [f] })) {
    try {
      await navigator.share({ files: [f], title: '血糖试算备份' })
      return true
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return false
      // any other failure (e.g. NotAllowedError): fall back to <a download>
    }
  }
  const url = URL.createObjectURL(f)
  const a = document.createElement('a')
  a.href = url
  a.download = f.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  // revoke later: some mobile browsers/WebViews need the URL alive after click
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  return true
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false
  } catch {
    return false
  }
}

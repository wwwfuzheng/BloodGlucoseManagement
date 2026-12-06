// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { downloadBackup, backupFileName, requestPersistentStorage, type BackupFile } from '../../src/data/backup'
import { emptyData } from '../helpers'

const file: BackupFile = { app: 'bg-trial', schemaVersion: 1, exportedAt: new Date(2026, 11, 6, 9).getTime(), data: emptyData }
const name = backupFileName(file.exportedAt)

let click: ReturnType<typeof vi.spyOn>
let revoke: ReturnType<typeof vi.fn>
let downloads: string[]

beforeEach(() => {
  vi.useFakeTimers()
  downloads = []
  click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download) })
  revoke = vi.fn()
  vi.stubGlobal('URL', Object.assign(function () {}, { createObjectURL: () => 'blob:x', revokeObjectURL: revoke }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('downloadBackup', () => {
  it('shares when possible', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { canShare: () => true, share })
    await expect(downloadBackup(file)).resolves.toBe(true)
    expect(share).toHaveBeenCalledTimes(1)
    const arg = share.mock.calls[0][0]
    expect(arg.files[0].name).toBe(name)
    expect(arg.title).toBe('血糖试算备份')
    expect(click).not.toHaveBeenCalled()
  })

  it('falls back to anchor on NotAllowedError', async () => {
    vi.stubGlobal('navigator', { canShare: () => true, share: vi.fn().mockRejectedValue(new DOMException('x', 'NotAllowedError')) })
    await downloadBackup(file)
    expect(downloads).toEqual([name])
  })

  it('AbortError is silent with no fallback', async () => {
    vi.stubGlobal('navigator', { canShare: () => true, share: vi.fn().mockRejectedValue(new DOMException('x', 'AbortError')) })
    await expect(downloadBackup(file)).resolves.toBe(false)
    expect(click).not.toHaveBeenCalled()
  })

  it('anchor path defers revoke by 30s', async () => {
    vi.stubGlobal('navigator', {})
    await downloadBackup(file)
    expect(downloads).toEqual([name])
    expect(revoke).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30_000)
    expect(revoke).toHaveBeenCalledWith('blob:x')
  })
})

describe('requestPersistentStorage', () => {
  it('true when persist resolves true', async () => {
    vi.stubGlobal('navigator', { storage: { persist: async () => true } })
    expect(await requestPersistentStorage()).toBe(true)
  })
  it('false when persist throws', async () => {
    vi.stubGlobal('navigator', { storage: { persist: async () => { throw new Error('x') } } })
    expect(await requestPersistentStorage()).toBe(false)
  })
  it('false without storage', async () => {
    vi.stubGlobal('navigator', {})
    expect(await requestPersistentStorage()).toBe(false)
  })
})

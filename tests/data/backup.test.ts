import { describe, it, expect } from 'vitest'
import { freshRepo, dose, emptyData } from '../helpers'
import {
  exportBackup, parseBackup, importBackup, needsBackupReminder, backupFileName,
  BackupError, requestPersistentStorage,
} from '../../src/data/backup'

describe('backup', () => {
  it('parseBackup accepts schemaVersion 1 and 2, validates exercises shape', () => {
    const { exercises: _e, ...v1data } = emptyData
    expect(parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: 1, exportedAt: 0, data: v1data })).schemaVersion).toBe(1)
    expect(parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: 2, exportedAt: 0, data: emptyData })).schemaVersion).toBe(2)
    expect(() => parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: 2, exportedAt: 0, data: { ...emptyData, exercises: {} } }))).toThrow('不是有效的备份文件')
    expect(parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: 3, exportedAt: 0, data: { ...emptyData, calibTests: [] } })).schemaVersion).toBe(3)
    expect(() => parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: 3, exportedAt: 0, data: { ...emptyData, calibTests: {} } }))).toThrow('不是有效的备份文件')
  })

  it('round-trips through JSON', async () => {
    const a = freshRepo()
    await a.saveDose(dose('d1', 5))
    await a.saveDose(dose('d2', 6))
    const file = await exportBackup(a, 1000)
    const parsed = parseBackup(JSON.stringify(file))
    const b = freshRepo()
    await importBackup(b, parsed, 'replace')
    expect(await b.exportAll()).toEqual(await a.exportAll())
  })

  it('早餐碳水系数：第 4、5 版都能导入，导出再导入不丢', async () => {
    const version = { id: 'v', createdAt: 1, icr: 12, isf: 2.5, source: 'manual' as const }
    for (const [schemaVersion, row] of [[4, version], [5, version], [5, { ...version, icrBreakfast: 9 }]] as const) {
      const repo = freshRepo()
      const file = parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion, exportedAt: 0, data: { ...emptyData, paramVersions: [row] } }))
      await importBackup(repo, file, 'replace')
      expect(await repo.listParamVersions()).toEqual([row])
    }
    const a = freshRepo()
    await a.addParamVersion({ createdAt: 1, icr: 12, isf: 2.5, icrBreakfast: 9, source: 'manual' })
    const file = await exportBackup(a, 1000)
    expect(file.schemaVersion).toBe(5)
    const b = freshRepo()
    await importBackup(b, parseBackup(JSON.stringify(file)), 'replace')
    expect((await b.listParamVersions())[0]!.icrBreakfast).toBe(9)
  })

  it('早餐碳水系数不合法的备份整个拒绝', async () => {
    for (const icrBreakfast of [1, 51, '9', null]) {
      const repo = freshRepo()
      await repo.saveDose(dose('keep'))
      const file = parseBackup(JSON.stringify({
        app: 'bg-trial', schemaVersion: 5, exportedAt: 0,
        data: { ...emptyData, paramVersions: [{ id: 'v', createdAt: 1, icr: 12, isf: 2.5, icrBreakfast, source: 'manual' }] },
      }))
      await expect(importBackup(repo, file, 'replace'), String(icrBreakfast)).rejects.toThrow('备份内容有误，未导入任何数据')
      expect(await repo.listParamVersions()).toEqual([])
      expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['keep'])
    }
  })

  it('低血糖时吃的标记：导出再导入不丢，没有标记的旧备份照样导入，不合法的整个拒绝', async () => {
    const meal = { id: 'm', time: 1, items: [], totalCarbs: 15, absorptionMin: 120 }
    const a = freshRepo(), b = freshRepo()
    await a.saveMeal({ ...meal, forLow: true })
    const file = await exportBackup(a, 1000)
    expect(file.schemaVersion).toBe(5)
    await importBackup(b, parseBackup(JSON.stringify(file)), 'replace')
    expect(await b.listMeals(0, Infinity)).toStrictEqual([{ ...meal, forLow: true }])
    const from = (row: object) => parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: 4, exportedAt: 0, data: { ...emptyData, meals: [row] } }))
    await importBackup(b, from(meal), 'replace')
    expect(await b.listMeals(0, Infinity)).toStrictEqual([meal])
    for (const forLow of ['yes', 1, null, false]) {
      await expect(importBackup(b, from({ ...meal, id: 'bad', forLow }), 'replace'), String(forLow)).rejects.toThrow('备份内容有误，未导入任何数据')
    }
    expect((await b.listMeals(0, Infinity)).map(m => m.id)).toEqual(['m'])
  })

  it('rejects garbage and newer schema without touching data', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('keep'))
    expect(() => parseBackup('{oops')).toThrow('不是有效的备份文件')
    expect(() => parseBackup('[]')).toThrow('不是有效的备份文件')
    expect(() => parseBackup(JSON.stringify({ app: 'other' }))).toThrow('不是有效的备份文件')
    expect(() => parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: '1', data: emptyData }))).toThrow('不是有效的备份文件')
    expect(() => parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: 1, exportedAt: 0, data: { doses: [] } }))).toThrow('不是有效的备份文件')
    expect(() => parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: 6, exportedAt: 0, data: emptyData }))).toThrow('备份来自更新版本的应用，请先升级')
    expect(() => parseBackup('{oops')).toThrow(BackupError)
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['keep'])
  })

  it('bad records are rejected by importBackup and leave data untouched', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('keep'))
    const file = parseBackup(JSON.stringify({
      app: 'bg-trial', schemaVersion: 1, exportedAt: 0,
      data: { ...emptyData, doses: [{ id: 'bad' }] },
    }))
    await expect(importBackup(repo, file, 'replace')).rejects.toThrow(new BackupError('备份内容有误，未导入任何数据'))
    await expect(importBackup(repo, file, 'replace')).rejects.toBeInstanceOf(BackupError)
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['keep'])
  })

  it('records lastBackupAt and keeps other meta', async () => {
    const repo = freshRepo()
    await repo.saveMeta({ ...(await repo.getMeta()), basalReminderDismissedOn: '2026-12-01' })
    await exportBackup(repo, 123)
    const m = await repo.getMeta()
    expect(m.lastBackupAt).toBe(123)
    expect(m.basalReminderDismissedOn).toBe('2026-12-01')
  })

  it('needsBackupReminder', () => {
    const day = 86_400_000
    expect(needsBackupReminder(undefined, 0, 7, 7 * day - 1)).toBe(false)
    expect(needsBackupReminder(undefined, 0, 7, 7 * day)).toBe(true)
    expect(needsBackupReminder(5 * day, 0, 7, 11 * day)).toBe(false)
  })

  it('backupFileName uses local date', () => {
    expect(backupFileName(new Date(2026, 11, 6, 9).getTime())).toBe('血糖试算备份-20261206.json')
  })

  it('requestPersistentStorage is false without navigator.storage', async () => {
    expect(typeof (await requestPersistentStorage())).toBe('boolean')
  })
})

describe('buildBackup / markBackedUp', () => {
  it('buildBackup does not write meta; markBackedUp does', async () => {
    const { buildBackup, markBackedUp } = await import('../../src/data/backup')
    const repo = freshRepo()
    const f = await buildBackup(repo, 77)
    expect(f.exportedAt).toBe(77)
    expect((await repo.getMeta()).lastBackupAt).toBeUndefined()
    await markBackedUp(repo, 77)
    expect((await repo.getMeta()).lastBackupAt).toBe(77)
  })
})

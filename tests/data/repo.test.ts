import { describe, it, expect } from 'vitest'
import { freshRepo, dose, emptyData } from '../helpers'
import { useRepository, setRepository } from '../../src/data/repo'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import type { TrialRecord } from '../../src/data/schema'

function trial(id: string, createdAt: number, review?: TrialRecord['review']): TrialRecord {
  return {
    id, createdAt, form: {} as any, paramVersionId: 'pv', targets: DEFAULT_TARGETS,
    prediction: [], warnings: [], review,
  }
}

describe('DexieRepository', () => {
  it('lists doses in a time range, ascending', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('c', 3000)); await repo.saveDose(dose('a', 1000)); await repo.saveDose(dose('b', 2000))
    expect((await repo.listDoses(1500, 3000)).map(d => d.id)).toEqual(['b', 'c'])
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['a', 'b', 'c'])
  })
  it('param versions newest first', async () => {
    const repo = freshRepo()
    const v1 = await repo.addParamVersion({ createdAt: 100, icr: 10, isf: 2, source: 'estimated' })
    const v2 = await repo.addParamVersion({ createdAt: 200, icr: 9, isf: 2, source: 'manual' })
    expect((await repo.listParamVersions()).map(v => v.id)).toEqual([v2.id, v1.id])
    expect((await repo.getParamVersion(v1.id))!.icr).toBe(10)
  })
  it('listDueReviews returns only due and unfilled', async () => {
    const repo = freshRepo()
    await repo.saveTrial(trial('due', 1, { dueAt: 500 }))
    await repo.saveTrial(trial('filled', 2, { dueAt: 400, actualBg: 6 }))
    await repo.saveTrial(trial('future', 3, { dueAt: 5000 }))
    await repo.saveTrial(trial('none', 4))
    expect((await repo.listDueReviews(1000)).map(t => t.id)).toEqual(['due'])
    expect((await repo.listTrials()).map(t => t.id)).toEqual(['none', 'future', 'filled', 'due'])
  })
  it('getMeta defaults and persists', async () => {
    const repo = freshRepo()
    expect(await repo.getMeta()).toEqual({ key: 'meta', schemaVersion: 1 })
    await repo.saveMeta({ key: 'meta', schemaVersion: 1, lastBackupAt: 7 })
    expect((await repo.getMeta()).lastBackupAt).toBe(7)
  })
  it('importAll merge dedups by id; replace clears first', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('a')); await repo.saveDose(dose('b'))
    await repo.importAll({ ...emptyData, doses: [{ ...dose('b'), units: 9 }, dose('c')] }, 'merge')
    const merged = await repo.listDoses(0, Infinity)
    expect(merged.map(d => d.id).sort()).toEqual(['a', 'b', 'c']); expect(merged.find(d => d.id === 'b')!.units).toBe(9)
    await repo.importAll({ ...emptyData, doses: [dose('c')] }, 'replace')
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['c'])
  })
  it('importAll is atomic', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('a'))
    const bad = { ...emptyData, doses: [dose('b'), { id: 'c' } as any] }
    await expect(repo.importAll(bad, 'replace')).rejects.toThrow()
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['a'])
  })
  it('exportAll round-trips', async () => {
    const repo = freshRepo()
    await repo.saveDose(dose('a')); await repo.saveFood({ id: 'f', name: 'x', unit: 'g', carbsPerPortion: 10, portionDesc: '1', absorptionMin: 120, builtin: false })
    const data = await repo.exportAll()
    expect(data.profile).toBeUndefined()
    expect(data.doses.map(d => d.id)).toEqual(['a'])
    expect(data.foods.map(f => f.id)).toEqual(['f'])
    const other = freshRepo()
    await other.importAll(data, 'replace')
    expect((await other.listCustomFoods()).map(f => f.id)).toEqual(['f'])
  })
  it('useRepository throws until set', () => {
    const repo = freshRepo()
    setRepository(repo)
    expect(useRepository()).toBe(repo)
  })
})

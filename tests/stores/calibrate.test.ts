import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import type { CalibRecord } from '../../src/data/schema'
import { useCalibrateStore } from '../../src/stores/calibrate'
import { useProfileStore } from '../../src/stores/profile'
import { useRecordsStore } from '../../src/stores/records'
import type { InsulinId } from '../../src/engine/types'
import { freshRepo } from '../helpers'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const NOW = new Date(2026, 0, 5, 12, 0).getTime()

async function setup(insulin: InsulinId = 'aspart') {
  setRepository(freshRepo())
  setActivePinia(createPinia())
  const profile = useProfileStore()
  await profile.completeSetup({ // ICR 12.5, ISF 2.5
    bolusInsulinId: insulin, basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1, icr: 12.5, isf: 2.5,
  }, NOW - 30 * DAY)
  const calib = useCalibrateStore()
  await calib.load(NOW)
  return { calib, profile, repo: useRepository() }
}
const done = (over: Partial<CalibRecord>): CalibRecord => ({
  id: crypto.randomUUID(), kind: 'basal', insulinId: 'aspart', startedAt: NOW - 5 * HOUR, dueAt: NOW - HOUR, startBg: 8,
  status: 'done', finishedAt: NOW - HOUR, minBg: 7.5, maxBg: 8.5, ...over,
})
async function withBasalPass(insulin: InsulinId = 'aspart') {
  const s = await setup(insulin)
  await s.repo.saveCalibTest(done({ insulinId: insulin }))
  await s.calib.load(NOW)
  return s
}
const meal = { kind: 'meal' as const, bg: 10, trend: 'flat' as const, bgAt: NOW - 2 * MIN, carbs: 45, units: 3 }

beforeEach(() => { vi.restoreAllMocks() })

describe('calibrate store', () => {
  it('basal: starts, records the glucose, and passes when the range is small', async () => {
    const { calib, repo } = await setup()
    await calib.start({ kind: 'basal', bg: 8, trend: 'flat', bgAt: NOW - 3 * MIN }, NOW)
    expect(calib.running).toMatchObject({ kind: 'basal', startedAt: NOW, dueAt: NOW + 4 * HOUR, startBg: 8, status: 'running' })
    expect(await repo.listBg(0, NOW)).toMatchObject([{ time: NOW - 3 * MIN, value: 8, trend: 'flat', source: 'manual' }])
    expect(await repo.listDoses(0, NOW + DAY)).toEqual([])
    await expect(calib.finish({ minBg: 7.5, maxBg: 8.5 }, NOW + 3 * HOUR)).rejects.toThrow('还没到时间')
    const r = await calib.finish({ minBg: 8.2, maxBg: 8.9 }, NOW + 4 * HOUR)
    expect(r.test).toMatchObject({ status: 'done', minBg: 8, maxBg: 8.9, finishedAt: NOW + 4 * HOUR }) // the start is part of the range
    expect(calib.running).toBeUndefined()
    expect(calib.result(NOW + 4 * HOUR)!.basal).toBe('pass')
    expect(await repo.listCalibTests()).toHaveLength(1)
  })

  it('meal: writes glucose, dose, meal and test together; finishing stores the end glucose', async () => {
    const { calib, repo } = await withBasalPass()
    expect(calib.options('meal', 10, 45, NOW)).toEqual([3])
    await calib.start(meal, NOW)
    const [d] = await repo.listDoses(0, NOW + DAY), [m] = await repo.listMeals(0, NOW + DAY)
    expect(d).toMatchObject({ time: NOW, insulinId: 'aspart', units: 3, role: 'bolus', source: 'manual', note: '快速校准' })
    expect(m).toMatchObject({ time: NOW, totalCarbs: 45, absorptionMin: 180, items: [{ name: '定量餐', portions: 1, carbs: 45 }] })
    expect(calib.running).toMatchObject({ dueAt: NOW + 5 * HOUR, units: 3, carbs: 45, doseId: d!.id, mealId: m!.id })
    expect(useRecordsStore().doses.map(x => x.id)).toEqual([d!.id]) // the trial page sees it at once
    const r = await calib.finish({ endBg: 10.6 }, NOW + 6 * HOUR)
    expect(r).toMatchObject({ cause: null, test: { status: 'done', endBg: 10.6 } })
    expect((await repo.listBg(0, NOW + DAY)).map(b => [b.time, b.value])).toEqual([[NOW - 2 * MIN, 10], [NOW + 5 * HOUR, 10.6]])
  })

  it('regular insulin: 7 hours, and the meal comes 30 minutes later', async () => {
    const { calib, repo } = await withBasalPass('regular')
    await calib.start(meal, NOW)
    expect(calib.running!.dueAt).toBe(NOW + 7 * HOUR)
    expect((await repo.listMeals(0, NOW + DAY))[0]!.time).toBe(NOW + 30 * MIN)
    expect((await calib.finish({ endBg: 9 }, NOW + 7 * HOUR)).test.status).toBe('done')
  })

  it('correction: only a dose', async () => {
    const { calib, repo } = await withBasalPass()
    expect(calib.options('correction', 13, undefined, NOW)).toEqual([1, 2])
    await calib.start({ kind: 'correction', bg: 13, trend: 'flat', bgAt: NOW, units: 2 }, NOW)
    expect(await repo.listMeals(0, NOW + DAY)).toEqual([])
    await calib.finish({ endBg: 8 }, NOW + 5 * HOUR)
    expect(calib.result(NOW + 5 * HOUR)!.isf.count).toBe(1)
  })

  it('refuses to start: blocked, running, bad glucose, stale glucose, dose not offered, carbs out of range', async () => {
    const a = await setup()
    await expect(a.calib.start(meal, NOW)).rejects.toThrow('现在还不能开始')
    const { calib, repo } = await withBasalPass()
    await expect(calib.start({ ...meal, bg: 5 }, NOW)).rejects.toThrow('现在的血糖不适合开始')
    await expect(calib.start({ ...meal, trend: 'down' }, NOW)).rejects.toThrow('现在的血糖不适合开始')
    await expect(calib.start({ ...meal, bgAt: NOW - 16 * MIN }, NOW)).rejects.toThrow('血糖填了超过 15 分钟，请重新填')
    await expect(calib.start({ ...meal, units: 4 }, NOW)).rejects.toThrow('这个剂量不在可选范围里')
    await expect(calib.start({ ...meal, units: undefined }, NOW)).rejects.toThrow('这个剂量不在可选范围里')
    await expect(calib.start({ ...meal, carbs: 80 }, NOW)).rejects.toThrow('碳水应在 30–60 克之间')
    expect(await repo.listDoses(0, NOW + DAY)).toEqual([])
    await calib.start(meal, NOW)
    await expect(calib.start(meal, NOW)).rejects.toThrow('已经有一个测试在进行')
  })

  it('checks the records again at the moment of starting', async () => {
    const { calib, repo } = await withBasalPass()
    await repo.saveDose({ id: 'x', time: NOW - HOUR, insulinId: 'aspart', units: 2, role: 'bolus', source: 'manual' })
    expect(calib.blocks('meal', NOW)).toEqual([]) // the page has not seen it yet
    await expect(calib.start(meal, NOW)).rejects.toThrow('现在还不能开始')
  })

  it('a double tap starts one test and records one dose', async () => {
    const { calib, repo } = await withBasalPass()
    const r = await Promise.allSettled([calib.start(meal, NOW), calib.start(meal, NOW)])
    expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
    expect(await repo.listDoses(0, NOW + DAY)).toHaveLength(1)
    expect((await repo.listCalibTests()).filter(t => t.status === 'running')).toHaveLength(1)
  })

  it('a failed write leaves nothing behind', async () => {
    const { calib, repo } = await withBasalPass()
    vi.spyOn(repo, 'saveCalibTest').mockRejectedValueOnce(new Error('disk'))
    await expect(calib.start(meal, NOW)).rejects.toThrow('disk')
    expect(await repo.listDoses(0, NOW + DAY)).toEqual([])
    expect(await repo.listMeals(0, NOW + DAY)).toEqual([])
    expect(calib.running).toBeUndefined()
    await calib.start(meal, NOW) // not stuck
    expect(calib.running).toBeDefined()
  })

  it('anything else recorded during the test voids it; what came after does not', async () => {
    const { calib, repo } = await withBasalPass()
    await calib.start(meal, NOW)
    await repo.saveMeal({ id: 'snack', time: NOW + 2 * HOUR, items: [], totalCarbs: 15, absorptionMin: 60 })
    const r = await calib.finish({ endBg: 10.6 }, NOW + 5 * HOUR)
    expect(r).toMatchObject({ cause: 'meal', test: { status: 'void', voidReason: 'interfered' } })
    const s = await withBasalPass()
    await s.calib.start(meal, NOW)
    await s.repo.saveMeal({ id: 'dinner', time: NOW + 5 * HOUR + 10 * MIN, items: [], totalCarbs: 60, absorptionMin: 180 })
    expect((await s.calib.finish({ endBg: 10.6 }, NOW + 6 * HOUR)).cause).toBeNull()
  })

  it('uses the corrected dose; a deleted or moved record voids the test', async () => {
    const { calib, repo } = await withBasalPass()
    await calib.start(meal, NOW)
    const [d] = await repo.listDoses(0, NOW + DAY)
    await repo.saveDose({ ...d!, units: 2 })
    expect((await calib.finish({ endBg: 10.6 }, NOW + 5 * HOUR)).test).toMatchObject({ status: 'done', units: 2 })
    for (const change of ['delete', 'move'] as const) {
      const s = await withBasalPass()
      await s.calib.start(meal, NOW)
      const [own] = await s.repo.listDoses(0, NOW + DAY)
      if (change === 'delete') await s.repo.deleteDose(own!.id)
      else await s.repo.saveDose({ ...own!, time: NOW + 2 * HOUR })
      expect(await s.calib.finish({ endBg: 10.6 }, NOW + 5 * HOUR)).toMatchObject({ cause: 'record', test: { status: 'void' } })
    }
  })

  it('the user can say something interfered', async () => {
    const { calib } = await withBasalPass()
    await calib.start(meal, NOW)
    expect(await calib.finish({ endBg: 10.6, interfered: true }, NOW + 5 * HOUR)).toMatchObject({ cause: 'user', test: { status: 'void', voidReason: 'interfered' } })
  })

  it('finish rejects unreadable glucose', async () => {
    const { calib } = await withBasalPass()
    await calib.start(meal, NOW)
    for (const endBg of [undefined, NaN, 0.5, 40]) await expect(calib.finish({ endBg }, NOW + 5 * HOUR)).rejects.toThrow('血糖应在 1.1–33.3 之间')
    expect(calib.running).toBeDefined()
  })

  it('a low abort keeps the records, blocks for 24 h and makes the next dose smaller', async () => {
    const { calib, repo } = await withBasalPass()
    expect(calib.options('correction', 15, undefined, NOW + 2 * DAY)).toEqual([1, 2])
    await calib.start({ kind: 'correction', bg: 13, trend: 'flat', bgAt: NOW, units: 2 }, NOW)
    await calib.abort('low', NOW + 2 * HOUR)
    expect(calib.running).toBeUndefined()
    expect(await repo.listDoses(0, NOW + DAY)).toHaveLength(1)
    expect(calib.blocks('correction', NOW + 6 * HOUR)).toEqual([{ code: 'lowRecent', until: NOW + 26 * HOUR }])
    expect(calib.options('correction', 15, undefined, NOW + 2 * DAY)).toEqual([1]) // ISF is at least 4 now
  })

  it('basal marked as not taken today blocks, and so does an extra basal dose', async () => {
    const { calib, repo } = await setup()
    await repo.saveMeta({ key: 'meta', schemaVersion: 3, basalReminderDismissedOn: '2026-01-05' })
    await calib.load(NOW)
    expect(calib.blocks('basal', NOW)).toEqual([{ code: 'basalOff' }])
    await repo.saveDose({ id: 'b', time: NOW - 4 * HOUR, insulinId: 'glargineU300', units: 20, role: 'basal', source: 'manual' })
    await calib.load(NOW)
    expect(calib.blocks('basal', NOW)).toEqual([])
    await repo.saveDose({ id: 'b2', time: NOW - 20 * HOUR, insulinId: 'glargineU300', units: 20, role: 'basal', source: 'manual' })
    await calib.load(NOW)
    expect(calib.blocks('basal', NOW)).toEqual([{ code: 'basalOff' }])
  })

  it('save stores a calibrated version once; the same tests do not move it again', async () => {
    const { calib, profile, repo } = await withBasalPass()
    const corr = (h: number) => done({ kind: 'correction', startedAt: NOW - h * HOUR, startBg: 13, units: 2, endBg: 10.5, minBg: undefined, maxBg: undefined })
    await repo.saveCalibTest(corr(30)); await repo.saveCalibTest(corr(60))
    await calib.load(NOW)
    expect(calib.result(NOW)!.proposal).toMatchObject({ isf: 1.9, limited: ['isf'], changed: true })
    await calib.save(NOW)
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 1.9, source: 'calibrated' })
    expect(calib.result(NOW)!.proposal).toMatchObject({ isf: 1.9, changed: false })
    await expect(calib.save(NOW)).rejects.toThrow('没有要保存的改动')
    expect(await repo.listParamVersions()).toHaveLength(2)
  })

  it('restart removes earlier tests but keeps a recent low', async () => {
    const { calib, repo } = await withBasalPass()
    await repo.saveCalibTest(done({ id: 'low', kind: 'correction', status: 'void', voidReason: 'low', units: 2, finishedAt: NOW - HOUR }))
    await calib.load(NOW)
    await calib.restart(NOW)
    expect((await repo.listCalibTests()).map(t => t.id)).toEqual(['low'])
    expect(calib.tests.map(t => t.id)).toEqual(['low'])
  })
})

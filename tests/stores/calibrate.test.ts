import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import type { CalibRecord } from '../../src/data/schema'
import { useCalibrateStore } from '../../src/stores/calibrate'
import { useTrialStore } from '../../src/stores/trial'
import { runTrial } from '../../src/engine/trial'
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
    expect(d).toMatchObject({ time: NOW, insulinId: 'aspart', units: 3, role: 'bolus', source: 'manual', note: '专项校准' })
    expect(m).toMatchObject({ time: NOW, totalCarbs: 45, absorptionMin: 180, items: [{ name: '专项校准用餐', portions: 1, carbs: 45 }] })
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

  it('设了早餐系数后，早餐时间的定量餐开始不了，什么都不写', async () => {
    const { calib, profile, repo } = await withBasalPass()
    await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 6 }, NOW - DAY)
    const morning = NOW - 4 * HOUR // 08:00
    await expect(calib.start({ ...meal, bgAt: morning - 2 * MIN }, morning)).rejects.toThrow('现在还不能开始')
    expect(calib.blocks('meal', morning)).toEqual([{ code: 'breakfast', until: NOW - HOUR }])
    expect(await repo.listDoses(0, NOW + DAY)).toEqual([])
    expect(await repo.listMeals(0, NOW + DAY)).toEqual([])
    expect(await repo.listBg(0, NOW + DAY)).toEqual([])
    expect(await repo.listCalibTests()).toHaveLength(1) // 只有先前那次查长效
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

  async function withProposal() {
    const s = await withBasalPass()
    for (const h of [60, 30]) {
      await s.repo.saveCalibTest(done({ id: 'corr' + h, kind: 'correction', startedAt: NOW - h * HOUR, startBg: 13,
        units: 2, endBg: 10.5, minBg: undefined, maxBg: undefined }))
    }
    await s.calib.load(NOW)
    return s
  }

  it('专项测试中途补记过低血糖，不能再据此建立候选', async () => {
    const { calib, repo } = await withProposal()
    await repo.saveBg({ id: 'low', source: 'manual', time: NOW - 29 * HOUR, value: 3.1 })
    await expect(calib.observe(NOW)).rejects.toThrow('专项记录')
  })

  it('专测只保存候选，确认试算时独立对照，原预测和建议不变', async () => {
    const { calib, profile, repo } = await withProposal()
    const original = profile.params!
    expect(calib.result(NOW)!.proposal).toMatchObject({ isf: 1.9, limited: ['isf'], changed: true })
    await calib.observe(NOW)
    const c = (await repo.getProfile())!.candidate!
    expect(c).toMatchObject({ baseVersionId: original.id, icr: 12.5, isf: 1.9, createdAt: NOW })
    expect(c.testIds).toEqual(expect.arrayContaining(['corr30', 'corr60']))
    await expect(calib.observe(NOW)).rejects.toThrow('观察')
    expect(profile.params!.id).toBe(original.id)
    expect(await repo.listParamVersions()).toHaveLength(1)

    const trial = useTrialStore()
    const later = NOW + 20 * DAY // 核对的是建候选时的 14 天，后续观察不受此限制
    trial.resetForm(later)
    trial.form = { ...trial.form, bg: 8, units: 4, carbs: 45 }
    const result = trial.result
    const comparison = runTrial(trial.effectiveForm, { ...trial.context!, params: c })
    if (result.status !== 'ok' || comparison.status !== 'ok') throw new Error('expected ok')
    const t = (await repo.getTrial((await trial.confirm(later))!))!
    expect(t.shadow).toEqual({ candidateId: c.id, prediction: comparison.prediction.points })
    expect(t.shadow!.prediction).not.toEqual(t.prediction)
    expect(t.prediction).toEqual(result.prediction.points)
    expect(t.doseAdvice).toEqual(result.doseAdvice)
    expect(t.carbAdvice).toEqual(result.carbAdvice)
    expect(t.paramVersionId).toBe(original.id)
    expect(t.context?.contextKey).toEqual(c.contextKey)
    expect(profile.params!.id).toBe(original.id)
  })

  it('候选对照沿用当时的早餐系数', async () => {
    const { calib, profile, repo } = await withProposal()
    await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9 }, NOW - 10 * DAY)
    await calib.load(NOW)
    await calib.observe(NOW)
    const c = (await repo.getProfile())!.candidate!
    const trial = useTrialStore()
    const later = NOW + 20 * DAY - 4 * HOUR // 08:00
    trial.resetForm(later)
    trial.form = { ...trial.form, bg: 8, units: 4, carbs: 45 }
    const comparison = runTrial(trial.effectiveForm,
      { ...trial.context!, params: { icr: c.icr, isf: c.isf, icrBreakfast: 9 } })
    if (comparison.status !== 'ok') throw new Error('expected ok')
    const t = (await repo.getTrial((await trial.confirm(later))!))!
    expect(t.shadow!.prediction.at(-1)).toEqual(comparison.prediction.points.at(-1))
    expect(t.shadow!.prediction).toEqual(comparison.prediction.points)
  })

  it('选测试剂量时带上早餐系数', async () => {
    const { calib, profile } = await setup()
    const morning = NOW - 4 * HOUR // 08:00
    const all = () => [6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10].map(bg => calib.options('meal', bg, 45, morning))
    const without = all()
    await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 6 }, NOW - DAY)
    expect(all()).not.toEqual(without)
  })

  it('设置和版本变化或重新开始时清除候选，普通提醒设置保留候选', async () => {
    for (const change of ['settings', 'version', 'restart']) {
      const { calib, profile, repo } = await withProposal()
      await calib.observe(NOW)
      await profile.updateProfile({ backupIntervalDays: 14 })
      expect(profile.profile!.candidate).toBeDefined()
      if (change === 'version') await profile.setParams({ icr: 11, isf: 2 }, NOW + MIN)
      if (change === 'settings') await profile.updateProfile({ exerciseLevel: 'high' })
      if (change === 'restart') await calib.restart(NOW + MIN)
      expect(profile.profile!.candidate).toBeUndefined()
      expect((await repo.getProfile())!.candidate).toBeUndefined()
    }
  })

  it('建候选时及之前的试算、另一种短效均不留候选对照', async () => {
    const { calib, repo } = await withProposal()
    await calib.observe(NOW)
    const trial = useTrialStore()
    for (const at of [NOW - MIN, NOW, NOW + MIN]) {
      trial.resetForm(at)
      if (at > NOW) trial.setInsulin('lispro')
      trial.form = { ...trial.form, units: 2, bg: 9 }
      const t = (await repo.getTrial((await trial.confirm(at))!))!
      expect(t.review).toBeDefined()
      expect(t.shadow).toBeUndefined()
    }
  })

  it('实际专项测试的结束血糖有明确关联，改动后不再保存候选对照', async () => {
    const { calib, repo } = await withBasalPass()
    for (const at of [NOW, NOW + DAY]) {
      await calib.start({ kind: 'correction', bg: 13, trend: 'flat', bgAt: at, units: 2 }, at)
      await calib.finish({ endBg: 9 }, at + 5 * HOUR)
    }
    const last = calib.tests.at(-1)!
    const end = (await repo.listBg(last.dueAt, last.dueAt))[0]!
    expect(last.endBgId).toBe(end.id)
    await calib.observe(NOW + 2 * DAY)
    const trial = useTrialStore()
    for (const [day, edited] of [[3, false], [4, true]] as const) {
      if (edited) await repo.saveBg({ ...end, value: 9.5 })
      const at = NOW + day * DAY
      trial.resetForm(at)
      trial.setBg(7, at)
      const t = (await repo.getTrial((await trial.confirm(at))!))!
      expect(!!t.shadow).toBe(!edited)
    }
  })

  it('来源被删后不能观察，也不能继续写候选对照', async () => {
    for (const observe of [true, false]) {
      const { calib, repo } = await withProposal()
      if (observe) await calib.observe(NOW)
      await repo.deleteCalibTests(['corr30'])
      if (!observe) await expect(calib.observe(NOW)).rejects.toThrow()
      const trial = useTrialStore()
      trial.resetForm(NOW + MIN)
      trial.setBg(7, NOW + MIN)
      const t = (await repo.getTrial((await trial.confirm(NOW + MIN))!))!
      expect(t.shadow).toBeUndefined()
    }
  })

  it('保存失败时不改变候选和当前版本，重新开始失败时不丢失来源', async () => {
    const { calib, profile, repo } = await withProposal()
    vi.spyOn(repo, 'saveProfile').mockRejectedValueOnce(new Error('disk'))
    await expect(calib.observe(NOW)).rejects.toThrow('disk')
    expect(profile.profile!.candidate).toBeUndefined()
    await calib.observe(NOW)
    vi.spyOn(repo, 'saveProfile').mockRejectedValueOnce(new Error('disk'))
    await expect(calib.restart(NOW)).rejects.toThrow('disk')
    expect(await repo.listCalibTests()).toHaveLength(3)
    expect(profile.profile!.candidate).toBeDefined()
    expect(await repo.listParamVersions()).toHaveLength(1)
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

it('专项测试终点已有冲突读数或选中读数已删，保留测试，不能静默写入', async () => {
  const { calib, repo } = await withBasalPass()
  await calib.start(meal, NOW)
  const time = calib.running!.dueAt
  const b = { time, value: 8.2, id: 'manual', source: 'manual' as const }
  await repo.saveBg(b)
  await expect(calib.finish({ endBg: 7.4 }, time)).rejects.toThrow('同一分钟')
  await repo.deleteBg('manual')
  await expect(calib.finish({ endBg: b.value, endBgId: b.id }, time)).rejects.toThrow('已变化')
  expect(calib.running).toBeDefined()
  expect(await repo.listBg(time, time)).toHaveLength(0)
})

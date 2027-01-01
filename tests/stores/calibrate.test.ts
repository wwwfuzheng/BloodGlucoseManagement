import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import type { CalibRecord, Candidate, DoseRecord } from '../../src/data/schema'
import { useCalibrateStore } from '../../src/stores/calibrate'
import { useTrialStore } from '../../src/stores/trial'
import { runTrial } from '../../src/engine/trial'
import { useProfileStore, validSource } from '../../src/stores/profile'
import { useRecordsStore } from '../../src/stores/records'
import { breakfastFrom, dawnReportFrom, readReviewRows, readReviews } from '../../src/stores/reviews'
import type { BasalHabit, DawnRise, InsulinId } from '../../src/engine/types'
import { freshRepo, saveReviewedMeal, DAWN } from '../helpers'
import { compareCandidate } from '../../src/ui/reviewInsights'
import { predictedAt } from '../../src/engine/review'
import { paramsOf } from '../../src/engine/params'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const NOW = new Date(2026, 0, 5, 12, 0).getTime()
/** 1 月几号的几点；-1 是 12-30 */
const clock = (day: number, h: number, m = 0) => new Date(2026, 0, day, h, m).getTime()
const HABIT: BasalHabit = { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 }

async function setup(insulin: InsulinId = 'aspart', basalHabit = HABIT) {
  setRepository(freshRepo())
  setActivePinia(createPinia())
  const profile = useProfileStore()
  await profile.completeSetup({ // ICR 12.5, ISF 2.5
    bolusInsulinId: insulin, basalHabit,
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
const CHANGED_SETTINGS = '设置已改变，请重新打开'
type Setup = Awaited<ReturnType<typeof setup>>
/** 另一个页面：数据库是同一个，内存各存一份 */
async function otherTab() {
  setActivePinia(createPinia())
  const profile = useProfileStore(), calib = useCalibrateStore()
  await profile.load()
  await calib.load(NOW)
  return { calib, profile }
}
/** 保存的事务开始前，别的页面抢先写了东西 */
function justBefore(repo: Setup['repo'], write: () => Promise<unknown>) {
  const original = repo.transaction.bind(repo)
  vi.spyOn(repo, 'transaction').mockImplementationOnce(async fn => { await write(); return original(fn) })
}
const meal = { kind: 'meal' as const, bg: 10, trend: 'flat' as const, bgAt: NOW - 2 * MIN, carbs: 45, units: 3 }

beforeEach(() => { vi.restoreAllMocks() })

describe('calibrate store', () => {
  it('basal: starts, records the glucose, and passes when the range is small', async () => {
    const { calib, repo } = await setup()
    await calib.start({ kind: 'basal', bg: 8, trend: 'flat', bgAt: NOW - 3 * MIN, steady: true }, NOW)
    expect(calib.running).toMatchObject({ kind: 'basal', startedAt: NOW, dueAt: NOW + 4 * HOUR, startBg: 8, status: 'running', basal: HABIT })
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

  it('没做第 1 步也能直接测第 3、4 步，测完能观察候选', async () => {
    const { calib, profile, repo } = await setup()
    await calib.start(meal, NOW)
    await calib.finish({ endBg: 10.6 }, NOW + 5 * HOUR)
    for (const day of [1, 2]) {
      const at = NOW + day * DAY
      await calib.start({ kind: 'correction', bg: 13, trend: 'flat', bgAt: at, units: 2 }, at)
      await calib.finish({ endBg: 9 }, at + 5 * HOUR)
    }
    const now = NOW + 2 * DAY + 6 * HOUR
    expect(calib.result(now)).toMatchObject({ basal: 'none', proposal: { icr: 12.5, isf: 2 } })
    await calib.observe(now)
    expect(profile.profile?.candidate).toMatchObject({ icr: 12.5, isf: 2 })
    expect((await repo.listCalibTests()).map(t => t.kind)).toEqual(['meal', 'correction', 'correction'])
  })

  it('refuses to start: blocked, running, bad glucose, stale glucose, dose not offered, carbs out of range', async () => {
    const a = await setup()
    await a.repo.saveCalibTest(done({ startedAt: NOW - DAY, dueAt: NOW - DAY + 4 * HOUR, finishedAt: NOW - DAY + 4 * HOUR, maxBg: 10 })) // 第 1 步没通过
    await expect(a.calib.start(meal, NOW)).rejects.toThrow('现在还不能开始')
    expect(await a.repo.listDoses(0, NOW + DAY)).toEqual([])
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

  it('两个页面同时开始，只会开始一个', async () => {
    const { calib, repo } = await withBasalPass()
    const other = await otherTab()
    const r = await Promise.allSettled([calib.start(meal, NOW), other.calib.start(meal, NOW)])
    expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
    expect(r.find(x => x.status === 'rejected')).toMatchObject({ reason: { message: '已经有一个测试在进行' } })
    expect((await repo.listCalibTests()).filter(t => t.status === 'running')).toHaveLength(1)
    expect(await repo.listDoses(0, NOW + DAY)).toHaveLength(1)
    expect(await repo.listBg(0, NOW + DAY)).toHaveLength(1)
  })

  it('保存前别的页面又记了东西、改了设置，按最新的重新核对，什么都不写', async () => {
    const snack = { id: 'x', time: NOW - HOUR, items: [], totalCarbs: 20, absorptionMin: 60 }
    const writes: [string, (s: Setup) => Promise<unknown>][] = [
      ['现在还不能开始', s => s.repo.saveMeal(snack)],
      // 准备 30 分钟后吃的也算
      ['现在还不能开始', s => s.repo.saveMeal({ ...snack, time: NOW + 30 * MIN })],
      [CHANGED_SETTINGS, async s => s.repo.saveProfile({ ...(await s.repo.getProfile())!, maxBolus: 5 })],
    ]
    for (const [why, write] of writes) {
      const s = await withBasalPass()
      justBefore(s.repo, () => write(s))
      await expect(s.calib.start(meal, NOW)).rejects.toThrow(why)
      expect(await s.repo.listDoses(0, NOW + DAY)).toEqual([])
      expect(await s.repo.listBg(0, NOW + DAY)).toEqual([])
      expect(await s.repo.listCalibTests()).toHaveLength(1)
      expect(s.calib.running).toBeUndefined()
      expect(s.calib.busy).toBe(false)
    }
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
    expect(calib.blocks('basal', NOW)).toEqual([{ code: 'basalOff' }, { code: 'basalChanged' }])
  })

  it('近 5 天记过的长效和设置里的不一样，不能开始；72 小时以前的也看得到', async () => {
    const { calib, repo } = await setup()
    const shot = { id: 'old', insulinId: 'glargineU300' as const, units: 18, role: 'basal' as const, source: 'manual' as const }
    await repo.saveDose({ ...shot, time: clock(0, 8) }) // 12-31，5 天前
    await calib.load(NOW)
    expect(useRecordsStore().doses).toEqual([])
    expect(calib.blocks('basal', NOW)).toEqual([{ code: 'basalChanged' }])
    expect(calib.blocks('dawn', clock(5, 8)).map(b => b.code)).toEqual(['basalChanged'])
    await expect(calib.start({ kind: 'basal', bg: 8, trend: 'flat', bgAt: NOW, steady: true }, NOW)).rejects.toThrow('现在还不能开始')
    await repo.saveDose({ ...shot, time: clock(-1, 8) })
    await calib.load(NOW)
    expect(calib.blocks('basal', NOW)).toEqual([])
  })

  it('刚记下的、刚删掉的，不用重新读就算进开始条件', async () => {
    const { calib, repo } = await setup()
    const records = useRecordsStore()
    const food = { time: NOW - HOUR, items: [], totalCarbs: 20, absorptionMin: 60 }
    await records.addMeal(food, NOW)
    expect(calib.blocks('basal', NOW)).toEqual([{ code: 'mealRecent', until: NOW + 2 * HOUR }])
    const { id } = records.meals[0]!
    await repo.deleteMeal(id)
    records.forget(id)
    expect(calib.blocks('basal', NOW)).toEqual([])
    await records.addDose({ time: clock(3, 8), insulinId: 'glargineU300', units: 19, role: 'basal', source: 'manual' }, NOW)
    expect(calib.blocks('basal', NOW)).toEqual([{ code: 'basalChanged' }])
  })

  /** 两次单独纠正，各在几小时前开始 */
  async function withProposal(hoursAgo = [60, 30]) {
    const s = await withBasalPass()
    for (const h of hoursAgo) {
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

  async function withDawnCandidate() {
    const s = await withProposal([46, 22]) // 都是 14:00：早上会升的时段里测的不算
    const v = await s.repo.addParamVersion({ createdAt: NOW - 10 * DAY, icr: 12.5, isf: 2.5, dawn: DAWN, source: 'calibrated' })
    await s.repo.saveProfile({ ...(await s.repo.getProfile())!, currentParamVersionId: v.id })
    await s.profile.load()
    await s.calib.load(NOW)
    await s.calib.observe(NOW)
    return { ...s, candidate: (await s.repo.getProfile())!.candidate! }
  }

  it('候选对照沿用当时的「早上会升」', async () => {
    const { repo, candidate: c } = await withDawnCandidate()
    const trial = useTrialStore()
    const later = NOW + 20 * DAY - 4 * HOUR // 08:00
    trial.resetForm(later)
    trial.form = { ...trial.form, bg: 8, units: 4, carbs: 45 }
    const params = { icr: c.icr, isf: c.isf, icrBreakfast: undefined, dawn: DAWN }
    const comparison = runTrial(trial.effectiveForm, { ...trial.context!, params })
    const without = runTrial(trial.effectiveForm, { ...trial.context!, params: { ...params, dawn: undefined } })
    if (comparison.status !== 'ok' || without.status !== 'ok') throw new Error('expected ok')
    const t = (await repo.getTrial((await trial.confirm(later))!))!
    expect(t.shadow!.prediction).toEqual(comparison.prediction.points)
    expect(t.shadow!.prediction).not.toEqual(without.prediction.points)
  })

  /** 之后 3 天各复盘一次，结果都和候选算的一样，再启用候选 */
  async function reviewAndAdopt({ calib, profile, repo }: Setup, c: Candidate) {
    const trial = useTrialStore()
    for (let i = 1; i <= 3; i++) {
      const at = NOW + i * DAY
      trial.resetForm(at)
      trial.form = { ...trial.form, bg: 13, units: 2 }
      const t = (await repo.getTrial((await trial.confirm(at))!))!
      const time = t.review!.dueAt, value = predictedAt(t.shadow!.prediction, time), bgId = 'review' + i
      await repo.saveBg({ time, value, id: bgId, source: 'review' })
      await repo.saveTrial({ ...t, review: { ...t.review!, actualBg: value, measuredAt: time, filledAt: time, bgId } })
    }
    const now = NOW + 5 * DAY
    const report = compareCandidate(await readReviewRows(now), c, paramsOf(profile.params!))
    await calib.adopt(c, true, report, now)
  }

  it('启用候选系数时保留现在的「早上会升」', async () => {
    const { calib, profile, repo, candidate: c } = await withDawnCandidate()
    await reviewAndAdopt({ calib, profile, repo }, c)
    expect(profile.params).toMatchObject({ isf: c.isf, dawn: DAWN, source: 'calibrated', candidateId: c.id })
    expect((await repo.getParamVersion(profile.params!.id))!.dawn).toStrictEqual(DAWN)
  })

  it('近 14 天有做完的早上测试，候选照样能建立和启用；那次的读数改低了就失效', async () => {
    const s = await withProposal([46, 22])
    const fasting = done({ id: 'dawn', kind: 'dawn', startedAt: clock(2, 8, 5), dueAt: clock(2, 12, 5), finishedAt: clock(2, 12, 6), startBg: 8.9,
      readings: [8.5, 8.6, 8.8, 9], basal: HABIT, bgId: 'start', minBg: undefined, maxBg: undefined })
    await s.repo.saveBg({ id: 'start', time: clock(2, 8, 5), value: 8.9, trend: 'flat', source: 'manual' })
    await s.repo.saveCalibTest(fasting)
    // 改低以后算「在降」，之后下午又通过了：第 1 步还是通过，要靠读数本身挡住
    await s.repo.saveCalibTest(done({ id: 'pm', startedAt: clock(3, 12), dueAt: clock(3, 16), finishedAt: clock(3, 16), basal: HABIT }))
    await s.calib.load(NOW)
    await s.calib.observe(NOW)
    const c = s.profile.profile!.candidate!
    expect(c.testIds).toContain('dawn')
    expect(await validSource(s.profile.profile!, c)).toBe(true)
    await s.repo.saveCalibTest({ ...fasting, readings: [8.5, 3.5, 8.8, 9] })
    await s.calib.load(NOW)
    expect(s.calib.result(NOW)!.proposal).toMatchObject({ icr: c.icr, isf: c.isf, changed: true })
    expect(await validSource(s.profile.profile!, c)).toBe(false)
    await s.repo.saveCalibTest(fasting)
    await reviewAndAdopt(s, c)
    expect(s.profile.params).toMatchObject({ isf: c.isf, source: 'calibrated', candidateId: c.id })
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

  it('候选对照也不按早餐系数算低血糖时记下的食物', async () => {
    const shadow = async (forLow: boolean) => {
      const { calib, profile, repo } = await withProposal()
      await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9 }, NOW - 10 * DAY)
      await calib.load(NOW)
      await calib.observe(NOW)
      const trial = useTrialStore(), records = useRecordsStore()
      const later = NOW + 20 * DAY - 4 * HOUR // 08:00
      const honey = { time: later - 10 * MIN, items: [{ name: '蜂蜜', portions: 1, carbs: 15 }], totalCarbs: 15, absorptionMin: 120 }
      if (forLow) await records.logTreatment(honey, { time: honey.time, value: 3.7, source: 'manual' }, later)
      else await records.addMeal(honey, later)
      trial.resetForm(later)
      trial.form = { ...trial.form, bg: 8, units: 4, carbs: 45 }
      return (await repo.getTrial((await trial.confirm(later))!))!.shadow!.prediction.at(-1)!.bg
    }
    // 候选的敏感系数是 1.9：10 分钟里吸收了约 1%，剩下的按 12.5 而不是 9 算
    const left = 15 * (1 - 2 * (10 / 120) ** 2)
    expect(await shadow(false) - await shadow(true)).toBeCloseTo(left * 1.9 * (1 / 9 - 1 / 12.5), 6)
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

  it('重新开始：早上测试偏低停过的留 14 天，其他的照旧留 24 小时', async () => {
    const { calib, repo } = await setup()
    const low = (id: string, kind: CalibRecord['kind'], finishedAt: number) =>
      done({ id, kind, status: 'void', voidReason: 'low', startedAt: finishedAt - HOUR, finishedAt, basal: HABIT, minBg: undefined, maxBg: undefined })
    const tests = [
      low('dawn13', 'dawn', NOW - 13 * DAY), low('dawn15', 'dawn', NOW - 15 * DAY), low('basal2', 'basal', NOW - 2 * DAY),
      low('basal0', 'basal', NOW - HOUR), done({ id: 'rose', kind: 'dawn', startedAt: clock(3, 8), readings: [9, 9, 10, 11], basal: HABIT }),
    ]
    for (const t of tests) await repo.saveCalibTest(t)
    await calib.load(NOW)
    await calib.restart(NOW)
    expect((await repo.listCalibTests()).map(t => t.id)).toEqual(['dawn13', 'basal0'])
    expect(calib.tests.map(t => t.id)).toEqual(['dawn13', 'basal0'])
  })

  it('重新开始：启用后有该改小或停用的提示，要先处理', async () => {
    const steady = done({ id: 'steady', kind: 'dawn', startedAt: clock(3, 8), dueAt: clock(3, 12), startBg: 6, readings: [6, 6, 6, 6], basal: HABIT })
    const afternoonFail = done({ id: 'pm', startedAt: clock(3, 13), dueAt: clock(3, 17), maxBg: 10, basal: HABIT })
    const rose = done({ id: 'rose', kind: 'dawn', startedAt: clock(3, 8), dueAt: clock(3, 12), startBg: 6.1, readings: [6.7, 7.1, 9.4, 9.8], basal: HABIT })
    const run = async (enabled: boolean, test: CalibRecord) => {
      const { calib, profile, repo } = await setup()
      if (enabled) {
        const v = await repo.addParamVersion({ createdAt: NOW - 10 * DAY, icr: 12.5, isf: 2.5, dawn: { ...DAWN, basal: HABIT }, source: 'calibrated' })
        await repo.saveProfile({ ...(await repo.getProfile())!, currentParamVersionId: v.id })
      } // 页面上的系数是旧的也没关系，看存着的那一版
      await repo.saveCalibTest(test)
      await calib.load(NOW)
      const error = await calib.restart(NOW).then(() => '', (e: Error) => e.message)
      expect(await repo.listCalibTests()).toHaveLength(error ? 1 : 0)
      expect(calib.tests).toHaveLength(error ? 1 : 0)
      expect(calib.busy).toBe(false)
      return error
    }
    expect(await run(true, steady)).toBe('请先处理「早上会升」的提示')
    expect(await run(true, afternoonFail)).toBe('请先处理「早上会升」的提示')
    expect(await run(true, rose)).toBe('')
    expect(await run(false, steady)).toBe('')
  })
})

describe('早上不吃不打的测试', () => {
  const START = clock(5, 7, 30), DUE = clock(5, 11, 30)
  const go = { kind: 'dawn' as const, bg: 6.1, trend: 'up' as const, bgAt: START - 2 * MIN, steady: true }
  const RISE = [6.7, 7.1, 9.4, 9.8]
  const basalDose = (time: number, over: Partial<DoseRecord> = {}): DoseRecord =>
    ({ id: 'b' + time, time, insulinId: 'glargineU300', units: 20, role: 'basal', source: 'manual', ...over })
  const food = (time: number, id = 'food') => ({ id, time, items: [], totalCarbs: 15, absorptionMin: 60 })
  async function started() {
    const s = await setup()
    await s.calib.start(go, START)
    return s
  }

  it('开始：记下起点血糖和当时的长效习惯，4 小时后填', async () => {
    const { calib, repo } = await started()
    expect(calib.running).toMatchObject({ kind: 'dawn', status: 'running', startedAt: START, dueAt: DUE, startBg: 6.1, basal: HABIT })
    expect(await repo.listBg(0, NOW)).toMatchObject([{ id: calib.running!.bgId, time: START - 2 * MIN, value: 6.1, trend: 'up' }])
    expect(await repo.listDoses(0, NOW)).toEqual([])
    expect(await repo.listCalibTests()).toEqual(calib.tests)
  })
  it('第 1、2 步没确认长效没变过，不能开始；第 3、4 步不用', async () => {
    const { calib, repo } = await setup()
    const WHY = '请先确认长效这几天没有变过'
    await expect(calib.start({ ...go, steady: undefined }, START)).rejects.toThrow(WHY)
    await expect(calib.start({ ...go, steady: false }, START)).rejects.toThrow(WHY)
    await expect(calib.start({ kind: 'basal', bg: 8, trend: 'flat', bgAt: NOW }, NOW)).rejects.toThrow(WHY)
    expect(await repo.listCalibTests()).toEqual([])
    expect(await repo.listBg(0, NOW)).toEqual([])
    const passed = await withBasalPass()
    await passed.calib.start(meal, NOW)
    expect(passed.calib.running!.basal).toBeUndefined()
  })
  it('已经启用的时段会挡住第 3、4 步', async () => {
    const { calib, profile, repo } = await withBasalPass()
    const v = await repo.addParamVersion({ createdAt: NOW - 10 * DAY, icr: 12.5, isf: 2.5, dawn: DAWN, source: 'calibrated' })
    await repo.saveProfile({ ...(await repo.getProfile())!, currentParamVersionId: v.id })
    await profile.load()
    expect(calib.blocks('correction', clock(5, 11))).toEqual([{ code: 'dawnWindow', until: NOW }])
    expect(calib.blocks('correction', NOW)).toEqual([])
  })

  it('保存：满 4 小时才行，4 个读数只存在测试里', async () => {
    const { calib, repo } = await started()
    await expect(calib.finish({ readings: RISE }, DUE - 1)).rejects.toThrow('还没到时间')
    const r = await calib.finish({ readings: RISE }, NOW)
    expect(r).toMatchObject({ cause: null, test: { status: 'done', readings: RISE, finishedAt: NOW, basal: HABIT } })
    expect(await repo.listCalibTests()).toEqual([r.test])
    expect(calib.tests).toEqual([r.test])
    expect(await repo.listBg(0, NOW + DAY)).toHaveLength(1)
    // 同一天不能再测一次，也不能接着做第 1 步
    expect(calib.blocks('dawn', clock(5, 9, 59))).toEqual([{ code: 'fastedToday', until: clock(6, 5) }])
    expect(calib.blocks('basal', NOW).map(b => b.code)).toEqual(['fastedToday'])
  })
  it('读数少一个、多一个或不合理，不保存', async () => {
    const { calib } = await started()
    for (const readings of [undefined, [], RISE.slice(1), [...RISE, 9], [...RISE.slice(1), 40], [...RISE.slice(1), NaN]]) {
      await expect(calib.finish({ readings }, NOW)).rejects.toThrow('血糖应在 1.1–33.3 之间')
    }
    expect(calib.running).toBeDefined()
  })
  it('期间打了长效照样算；吃了东西、使用者说有干扰就作废', async () => {
    const { calib, repo } = await started()
    await repo.saveDose(basalDose(clock(5, 8)))
    expect(await calib.finish({ readings: RISE }, NOW)).toMatchObject({ cause: null, test: { status: 'done' } })
    const s = await started()
    await s.repo.saveMeal(food(clock(5, 9)))
    expect(await s.calib.finish({ readings: RISE }, NOW)).toMatchObject({ cause: 'meal', test: { status: 'void', voidReason: 'interfered' } })
    const u = await started()
    expect(await u.calib.finish({ readings: RISE, interfered: true }, NOW)).toMatchObject({ cause: 'user', test: { voidReason: 'interfered' } })
  })
  it('期间的长效没按平时的打，或者说过还没打：作废，不当成早上会升', async () => {
    const VOID = { cause: 'basal', test: { status: 'void', voidReason: 'interfered', readings: RISE } }
    const run = async (before: (s: Setup) => Promise<unknown>, readings = RISE, now = NOW) => {
      const s = await started()
      await before(s)
      return s.calib.finish({ readings }, now)
    }
    const dismissed = (s: Setup) => s.repo.saveMeta({ key: 'meta', schemaVersion: 6, basalReminderDismissedOn: '2026-01-05' })
    expect(await run(s => s.repo.saveDose(basalDose(clock(5, 8), { units: 12 })))).toMatchObject(VOID)
    expect(await run(s => s.repo.saveDose(basalDose(clock(5, 10, 30))))).toMatchObject(VOID)
    expect(await run(dismissed)).toMatchObject(VOID)
    expect(await run(async s => { await dismissed(s); await s.repo.saveDose(basalDose(clock(5, 8, 40))) })).toMatchObject({ cause: null, test: { status: 'done' } })
    // 晚上才来填：看到那天结束，第二天的不管
    expect(await run(s => s.repo.saveDose(basalDose(clock(5, 21), { units: 5 })), RISE, clock(5, 22))).toMatchObject(VOID)
    expect(await run(s => s.repo.saveDose(basalDose(clock(6, 8), { units: 12 })), RISE, clock(6, 9))).toMatchObject({ cause: null, test: { status: 'done' } })
    // 72 小时以前补记的也看得到
    expect(await run(s => s.repo.saveDose(basalDose(clock(0, 8), { units: 12 })))).toMatchObject(VOID)
    // 偏低仍然最先
    expect(await run(dismissed, [5, 3.8, 6, 6])).toMatchObject({ cause: null, test: { status: 'void', voidReason: 'low' } })
  })
  describe('前一天晚上点过「还没打」', () => {
    const EVENING: BasalHabit = { ...HABIT, times: ['21:00'] }
    const LAST_NIGHT = clock(4, 21, 10)
    /** 01-04 晚上 23:00 点的，记成 01-04 */
    async function dismissed(basalHabit = EVENING) {
      const s = await setup('aspart', basalHabit)
      const tap = () => s.repo.saveMeta({ key: 'meta', schemaVersion: 6, basalReminderDismissedOn: '2026-01-04' })
      return { ...s, tap }
    }

    it('那针一直没记：第二天早上不能开始；后来按平时的时间补记了就可以', async () => {
      const { calib, repo, tap } = await dismissed()
      await tap()
      await expect(calib.start(go, START)).rejects.toThrow('现在还不能开始')
      expect(calib.blocks('dawn', START)).toEqual([{ code: 'basalOff' }])
      expect(await repo.listCalibTests()).toEqual([])
      await repo.saveDose(basalDose(LAST_NIGHT))
      await calib.start(go, START)
      expect((await calib.finish({ readings: RISE }, NOW)).test.status).toBe('done')
    })
    it('早上打长效的：昨天那针没打，今天这针打了也不行', async () => {
      const { calib, repo, tap } = await dismissed(HABIT)
      const at = clock(5, 8, 10)
      await tap()
      await repo.saveDose(basalDose(clock(5, 8)))
      await calib.load(at)
      expect(calib.blocks('dawn', at)).toEqual([{ code: 'basalOff' }])
      await repo.saveDose(basalDose(clock(4, 8)))
      await calib.load(at)
      expect(calib.blocks('dawn', at)).toEqual([])
    })
    it('测的时候才发现：作废；偏低仍然最先', async () => {
      const run = async (readings: number[], dose = false) => {
        const { calib, repo, tap } = await dismissed()
        await calib.start(go, START)
        await tap() // 页面一直开着没刷新，过了半夜才点，还是记成前一天
        if (dose) await repo.saveDose(basalDose(LAST_NIGHT))
        return calib.finish({ readings }, NOW)
      }
      expect(await run(RISE)).toMatchObject({ cause: 'basal', test: { status: 'void', voidReason: 'interfered', readings: RISE } })
      expect(await run([5, 3.8, 6, 6])).toMatchObject({ cause: null, test: { status: 'void', voidReason: 'low' } })
      expect(await run(RISE, true)).toMatchObject({ cause: null, test: { status: 'done' } })
    })
    it('不能补记那个早上；后来按平时的时间补记了那针就可以', async () => {
      const { calib, repo, tap } = await dismissed()
      await tap()
      const morning = { startedAt: clock(5, 7, 30), readings: [6.1, ...RISE], steady: true }
      await expect(calib.logDawn(morning, NOW)).rejects.toThrow('那天的长效没按平时的时间和剂量打，这次不能用')
      expect(await repo.listCalibTests()).toEqual([])
      expect((await calib.logDawn({ ...morning, startedAt: clock(3, 7, 30) }, NOW)).status).toBe('done') // 点的前一天，不受影响
      await repo.saveDose(basalDose(LAST_NIGHT))
      expect((await calib.logDawn(morning, NOW)).status).toBe('done')
    })
    it('别的几步也一样：少了一针长效，测出来的系数会偏小', async () => {
      const { calib, repo, tap } = await dismissed()
      await repo.saveCalibTest(done({}))
      await tap()
      await calib.load(NOW)
      for (const kind of ['basal', 'meal', 'correction'] as const) expect(calib.blocks(kind, NOW)).toEqual([{ code: 'basalOff' }])
      await repo.saveDose(basalDose(LAST_NIGHT))
      await calib.load(NOW)
      for (const kind of ['basal', 'meal', 'correction'] as const) expect(calib.blocks(kind, NOW)).toEqual([])
    })
  })
  it('测到一半改了设置里的长效：按开始时的习惯看', async () => {
    const s = await started()
    await s.repo.saveDose(basalDose(clock(5, 8)))
    await s.profile.updateProfile({ basalHabit: { ...HABIT, unitsPerDose: 12 } }, clock(5, 9))
    expect(await s.calib.finish({ readings: RISE }, NOW)).toMatchObject({ cause: null, test: { status: 'done', basal: HABIT } })
  })
  it('有读数偏低，或者那 4 小时里手记过偏低：算中途偏低，记在低的那一刻，有干扰也一样', async () => {
    const low = [5.2, 3.8, 6, 6.2]
    const { calib, repo } = await started()
    await repo.saveMeal(food(clock(5, 9, 35))) // 补糖
    const r = await calib.finish({ readings: low, interfered: true }, NOW)
    expect(r).toMatchObject({ cause: null, test: { status: 'void', voidReason: 'low', finishedAt: clock(5, 9, 30), readings: low } })
    expect(calib.blocks('basal', clock(6, 9, 29)).map(b => b.code)).toContain('lowRecent')
    expect(calib.blocks('basal', clock(6, 9, 30)).map(b => b.code)).not.toContain('lowRecent')
    const s = await started()
    await s.repo.saveBg({ id: 'low', time: clock(5, 8, 10), value: 3.8, source: 'manual' })
    expect((await s.calib.finish({ readings: RISE }, NOW)).test).toMatchObject({ status: 'void', voidReason: 'low', finishedAt: clock(5, 8, 10) })
  })

  describe('补记', () => {
    const DAY30 = clock(-1, 8, 5) // 12-30 8:05
    const morning = { startedAt: DAY30, readings: [6.1, ...RISE], steady: true }
    const TOO_OLD = '只能补记 7 天内、已经满 4 小时的早上', HOURS = '开始时间要在 5:00–9:59 之间'
    /** before 里存好记录，再补记。没存下时返回原因，并核对什么都没写 */
    async function log(before: (s: Setup) => unknown = () => {}, over: Partial<typeof morning> = {}, now = NOW) {
      const s = await setup()
      await before(s)
      const all = async () => JSON.stringify(await s.repo.exportAll())
      const stored = await all()
      const error = await s.calib.logDawn({ ...morning, ...over }, now).then(() => '', (e: Error) => e.message)
      if (error) expect(await all()).toBe(stored)
      expect(s.calib.busy).toBe(false)
      if (!error) expect(s.calib.tests).toEqual(await s.repo.listCalibTests())
      return { ...s, error }
    }
    const why = async (...a: Parameters<typeof log>) => (await log(...a)).error

    it('存成做完的测试，血糖记录不变', async () => {
      const { calib, repo, error } = await log()
      expect(error).toBe('')
      expect(calib.tests).toEqual([{
        id: expect.any(String), kind: 'dawn', insulinId: 'aspart', startedAt: DAY30, dueAt: clock(-1, 12, 5), startBg: 6.1,
        readings: RISE, basal: HABIT, status: 'done', finishedAt: NOW,
      }])
      expect(await repo.listBg(0, NOW)).toEqual([])
      expect(calib.running).toBeUndefined()
    })
    it('7 天前整的还可以，再早一分钟不行；没满 4 小时的不行', async () => {
      const at = clock(5, 8, 5)
      expect(await why(undefined, { startedAt: clock(-2, 8, 5) }, at)).toBe('')
      expect(await why(undefined, { startedAt: clock(-2, 8, 4) }, at)).toBe(TOO_OLD)
      expect(await why(undefined, { startedAt: clock(5, 8) })).toBe('')
      expect(await why(undefined, { startedAt: clock(5, 8, 1) })).toBe(TOO_OLD)
      expect(await why(undefined, { startedAt: NaN })).toBe(TOO_OLD)
    })
    it('开始时间、确认、读数和起点', async () => {
      expect(await why(undefined, { startedAt: clock(-1, 4, 59) })).toBe(HOURS)
      expect(await why(undefined, { startedAt: clock(-1, 5) })).toBe('')
      expect(await why(undefined, { startedAt: clock(-1, 9, 59) })).toBe('')
      expect(await why(undefined, { startedAt: clock(-1, 10) })).toBe(HOURS)
      expect(await why(undefined, { steady: false })).toBe('请先确认长效这几天没有变过')
      for (const readings of [RISE, [6.1, ...RISE, 9], [6.1, ...RISE.slice(1), 40], [NaN, ...RISE]]) {
        expect(await why(undefined, { readings })).toBe('血糖应在 1.1–33.3 之间')
      }
      const RANGE = '开始时的血糖要在 5.5–10.0 之间，这次不能用'
      for (const bg of [3.9, 5.4, 10.1]) expect(await why(undefined, { readings: [bg, ...RISE] })).toBe(RANGE)
      for (const bg of [5.5, 10]) expect(await why(undefined, { readings: [bg, ...RISE] })).toBe('')
    })
    it('开始时就偏低：也存成中途偏低，记在开始那一刻；别的条件不合格时照样不存', async () => {
      const readings = [3.8, ...RISE]
      const { calib, error } = await log(undefined, { readings })
      expect(error).toBe('')
      expect(calib.tests).toMatchObject([{ status: 'void', voidReason: 'low', startBg: 3.8, readings: RISE, finishedAt: DAY30 }])
      expect(await why(s => s.repo.saveMeal(food(DAY30 - HOUR)), { readings })).toBe('开始前 3 小时内吃过东西，这次不能用')
    })
    it('开始那一刻也手记了同一个偏低的数：照样存成中途偏低；早一分钟的才算开始前', async () => {
      const readings = [3.8, ...RISE]
      const noted = (time: number) => (s: Setup) => s.repo.saveBg({ id: 'l', time, value: 3.8, source: 'manual' })
      const { calib, error } = await log(noted(DAY30), { readings })
      expect(error).toBe('')
      expect(calib.tests).toMatchObject([{ status: 'void', voidReason: 'low', startBg: 3.8, finishedAt: DAY30 }])
      expect(await why(noted(DAY30 - MIN), { readings })).toBe('开始前 24 小时内有过低血糖，这次不能用')
    })
    it('别的测试在那 4 小时里偏低停了，也算偏低', async () => {
      const stopped = (finishedAt: number) => (s: Setup) => s.repo.saveCalibTest(done({
        id: 'pm', startedAt: clock(-1, 11), dueAt: clock(-1, 15), status: 'void', voidReason: 'low', finishedAt, minBg: undefined, maxBg: undefined,
      }))
      const nine = { startedAt: clock(-1, 9) }
      const { calib, error } = await log(stopped(clock(-1, 12, 10)), nine)
      expect(error).toBe('')
      expect(calib.tests.find(t => t.kind === 'dawn')).toMatchObject({ status: 'void', voidReason: 'low', finishedAt: clock(-1, 12, 10) })
      const later = await log(stopped(clock(-1, 13, 10)), nine)
      expect(later.calib.tests.find(t => t.kind === 'dawn')).toMatchObject({ status: 'done' })
    })
    it('别的页面改过设置、开始了候选观察，不能补记', async () => {
      const candidate = { id: 'c', createdAt: NOW, baseVersionId: 'v', icr: 11, isf: 2, insulinId: 'aspart' as const, contextKey: 'k', testIds: ['t'] }
      const stale = (patch: object) => async (s: Setup) => s.repo.saveProfile({ ...(await s.repo.getProfile())!, ...patch })
      expect(await why(stale({ candidate }))).toBe(CHANGED_SETTINGS)
      expect(await why(stale({ basalHabit: { ...HABIT, unitsPerDose: 18 } }))).toBe(CHANGED_SETTINGS)
      expect(await why(async s => {
        const v = await s.repo.addParamVersion({ createdAt: NOW, icr: 12.5, isf: 2, source: 'manual' })
        await stale({ currentParamVersionId: v.id })(s)
      })).toBe(CHANGED_SETTINGS)
    })
    it('两个页面同时补记同一个早上，只存一条', async () => {
      const { calib, repo } = await setup()
      const other = await otherTab()
      const r = await Promise.allSettled([calib.logDawn(morning, NOW), other.calib.logDawn({ ...morning, startedAt: clock(-1, 8) }, NOW)])
      expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
      expect(r.find(x => x.status === 'rejected')).toMatchObject({ reason: { message: '这天已经测过了，不能再补记' } })
      expect(await repo.listCalibTests()).toHaveLength(1)
    })
    it('保存前别的页面又记了东西，按最新的重新核对', async () => {
      const s = await setup()
      justBefore(s.repo, () => s.repo.saveMeal(food(clock(-1, 9))))
      await expect(s.calib.logDawn(morning, NOW)).rejects.toThrow('那 4 小时里吃过东西')
      expect(await s.repo.listCalibTests()).toEqual([])
    })
    it('同时有几条不合格：按固定的顺序只说第一条', async () => {
      const running = (s: Setup) => s.repo.saveCalibTest(done({ id: 'run', status: 'running', startedAt: NOW - HOUR, dueAt: NOW + 3 * HOUR, finishedAt: undefined }))
      const bad = { startedAt: clock(-3, 4), readings: [3], steady: false }
      expect(await why(running, bad)).toBe('请先确认长效这几天没有变过')
      expect(await why(running, { ...bad, steady: true })).toBe(TOO_OLD)
      expect(await why(running, { startedAt: clock(-1, 4), readings: [3] })).toBe(HOURS)
      expect(await why(running, { readings: [3] })).toBe('血糖应在 1.1–33.3 之间')
      expect(await why(running, { readings: [3, ...RISE] })).toBe('已经有一个测试在进行')
      const ate = (s: Setup) => s.repo.saveMeal(food(DAY30 - HOUR))
      expect(await why(ate, { readings: [5, ...RISE] })).toContain('开始时的血糖要在')
      const lateShot = (s: Setup) => s.repo.saveDose(basalDose(clock(-1, 22)))
      expect(await why(async s => { await ate(s); await lateShot(s) })).toContain('开始前 3 小时内吃过东西')
      // 长效不合格先于偏低，偏低先于有干扰
      expect(await why(lateShot, { readings: [6.1, 5, 3.8, 6, 6] })).toContain('和现在设置里的不一样')
    })
    it('那天开始前的记录不合格', async () => {
      const row = (id: string, insulinId: InsulinId, time: number, units = 3): DoseRecord => ({ id, insulinId, time, units, role: 'bolus', source: 'manual' })
      expect(await why(s => s.repo.saveMeal(food(DAY30 - 2 * HOUR)))).toBe('开始前 3 小时内吃过东西，这次不能用')
      expect(await why(s => s.repo.saveDose(row('d', 'aspart', DAY30 - 4 * HOUR)))).toBe('开始前的短效还没起完作用，这次不能用')
      expect(await why(s => s.repo.saveExercise({ id: 'e', time: DAY30 - 11 * HOUR, kind: 'walk', durationMin: 30, source: 'manual' })))
        .toBe('开始前 12 小时内运动过，这次不能用')
      expect(await why(s => s.repo.saveBg({ id: 'l', time: DAY30 - 20 * HOUR, value: 3.8, source: 'manual' })))
        .toBe('开始前 24 小时内有过低血糖，这次不能用')
      expect(await why(s => s.repo.saveCalibTest(done({ id: 'l', kind: 'correction', units: 2, status: 'void', voidReason: 'low', startedAt: DAY30 - 20 * HOUR, finishedAt: DAY30 - 18 * HOUR }))))
        .toBe('开始前 24 小时内有过低血糖，这次不能用')
    })
    it('开始以后很久的不算', async () => {
      expect(await why(async s => {
        await s.repo.saveMeal(food(clock(-1, 13)))
        await s.repo.saveBg({ id: 'l', time: clock(-1, 14), value: 3.4, source: 'manual' })
        await s.repo.saveDose({ id: 'd', insulinId: 'aspart', time: clock(-1, 13), units: 3, role: 'bolus', source: 'manual' })
        await s.repo.saveExercise({ id: 'e', time: clock(-1, 15), kind: 'walk', durationMin: 30, source: 'manual' })
        await s.repo.saveCalibTest(done({ id: 't', status: 'void', voidReason: 'low', startedAt: clock(-1, 15), finishedAt: clock(-1, 16) }))
      })).toBe('')
    })
    it('长效：那天漏打，或者和现在设置里的不一样（开始以后打的也看）', async () => {
      const OFF = '那天的长效没按平时的时间和剂量打，这次不能用', CHANGED = '那天和之前 5 天记过的长效，和现在设置里的不一样，这次不能用'
      const skipped = (on: string) => (s: Setup) =>
        s.repo.saveMeta({ key: 'meta', schemaVersion: 6, basalReminderDismissedOn: on })
      expect(await why(skipped('2025-12-30'))).toBe(OFF)
      expect(await why(skipped('2025-12-30'), { startedAt: clock(-1, 7, 30) })).toBe(OFF) // 开始时还没到打长效的时间
      expect(await why(skipped('2025-12-30'), { startedAt: clock(-1, 5) })).toBe(OFF) // 测完还不到 10:00
      expect(await why(skipped('2026-01-05'))).toBe('') // 别的日子说过还没打，不影响
      expect(await why(async s => { await skipped('2025-12-30')(s); await s.repo.saveDose(basalDose(clock(-1, 8, 40))) })).toBe('') // 后来补记了，是按时打的
      expect(await why(s => s.repo.saveDose(basalDose(clock(-2, 14))))).toBe(OFF) // 前一天下午多打了一针
      const dose = (time: number, over: Partial<DoseRecord> = {}) => (s: Setup) => s.repo.saveDose(basalDose(time, over))
      expect(await why(dose(clock(-6, 8), { units: 18 }))).toBe(CHANGED) // 5 天前
      expect(await why(dose(clock(-7, 8), { units: 18 }))).toBe('')
      expect(await why(dose(clock(-1, 8, 10), { units: 18 }))).toBe(CHANGED)
      expect(await why(dose(clock(-1, 22), { units: 5 }))).toBe(CHANGED)
      expect(await why(dose(clock(0, 8), { units: 18 }))).toBe('') // 第二天才改的
      expect(await why(dose(clock(-1, 8, 10)))).toBe('')
    })
    it('那 4 小时里打过短效、吃过东西、运动过，都不能用', async () => {
      expect(await why(s => s.repo.saveDose({ id: 'd', insulinId: 'aspart', time: clock(-1, 9), units: 2, role: 'bolus', source: 'manual' })))
        .toBe('那 4 小时里打过短效，这次不能用')
      expect(await why(s => s.repo.saveMeal(food(clock(-1, 10))))).toBe('那 4 小时里吃过东西，这次不能用')
      expect(await why(s => s.repo.saveExercise({ id: 'e', time: clock(-1, 11), kind: 'walk', durationMin: 30, source: 'manual' })))
        .toBe('那 4 小时里运动过，这次不能用')
    })
    it('这天已经测过：做完、偏低停过、有干扰的都不能再补记，取消的可以', async () => {
      const again = (over: Partial<CalibRecord>) => why(s => s.repo.saveCalibTest(done({
        id: 'first', kind: 'dawn', startedAt: clock(-1, 6), dueAt: clock(-1, 10), startBg: 6.1, readings: RISE, basal: HABIT, finishedAt: clock(-1, 10), ...over,
      })))
      const TESTED = '这天已经测过了，不能再补记'
      expect(await again({})).toBe(TESTED)
      expect(await again({ status: 'void', voidReason: 'interfered' })).toBe(TESTED)
      expect(await again({ status: 'void', voidReason: 'low' })).toBe(TESTED)
      expect(await again({ status: 'void', voidReason: 'cancelled' })).toBe('')
      expect(await again({ startedAt: clock(0, 6), dueAt: clock(0, 10), finishedAt: clock(0, 10) })).toBe('')
    })
    it('连点两下、过后再补记一次，都只存一条', async () => {
      const { calib, repo } = await setup()
      const r = await Promise.allSettled([calib.logDawn(morning, NOW), calib.logDawn(morning, NOW)])
      expect(r.map(x => x.status)).toEqual(['fulfilled', 'rejected'])
      await expect(calib.logDawn({ ...morning, startedAt: clock(-1, 8) }, NOW)).rejects.toThrow('这天已经测过了')
      expect(await repo.listCalibTests()).toHaveLength(1)
    })
    it('有候选在观察、有测试在进行，不能补记', async () => {
      expect(await why(async s => {
        for (const h of [46, 22]) await s.repo.saveCalibTest(done({ id: 'c' + h, kind: 'correction', startedAt: NOW - h * HOUR, startBg: 13, units: 2, endBg: 10.5, minBg: undefined, maxBg: undefined }))
        await s.repo.saveCalibTest(done({}))
        await s.calib.load(NOW)
        await s.calib.observe(NOW)
      })).toBe('已有候选系数在观察，请先处理候选')
    })
    it('有读数偏低，或者手记过偏低：存成中途偏低，记在那一刻，不影响今天开始测', async () => {
      const { calib, error } = await log(s => s.repo.saveMeal(food(clock(-1, 10, 10))), { readings: [6.1, 5, 3.8, 6, 6] })
      expect(error).toBe('')
      expect(calib.tests).toMatchObject([{ status: 'void', voidReason: 'low', finishedAt: clock(-1, 10, 5), startBg: 6.1, readings: [5, 3.8, 6, 6], basal: HABIT }])
      expect(calib.blocks('basal', NOW)).toEqual([])
      const noted = await log(s => s.repo.saveBg({ id: 'l', time: clock(-1, 9, 20), value: 3.8, source: 'manual' }))
      expect(noted.calib.tests).toMatchObject([{ status: 'void', voidReason: 'low', finishedAt: clock(-1, 9, 20) }])
    })
    it('写入失败时不留下，可以再试', async () => {
      const { calib, repo } = await setup()
      vi.spyOn(repo, 'saveCalibTest').mockRejectedValueOnce(new Error('disk'))
      await expect(calib.logDawn(morning, NOW)).rejects.toThrow('disk')
      expect(calib.tests).toEqual([])
      expect((await calib.logDawn(morning, NOW)).status).toBe('done')
      expect(calib.tests).toHaveLength(1)
    })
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

describe('按建议改早餐系数', () => {
  const CHANGED = '记录已变化，请重新核对'
  const daysAgo = (days: number, hour: number) => new Date(2026, 0, 5 - days, hour).getTime()
  /** 4–8 天前的早餐，4–6 天前的晚餐；全天 12.5、敏感 2.5 */
  async function withBreakfasts(icrBreakfast: number | undefined, errors: number[]) {
    const s = await setup()
    if (icrBreakfast !== undefined) await s.profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast }, NOW - 20 * DAY)
    for (const [i, error] of errors.entries()) await saveReviewedMeal(s.repo, s.profile.profile!, daysAgo(4 + i, 8), error)
    for (const days of errors.length ? [4, 5, 6] : []) await saveReviewedMeal(s.repo, s.profile.profile!, daysAgo(days, 18))
    /** 和复盘页一样的算法 */
    const advice = async (now = NOW) => breakfastFrom(await readReviews(now), await s.repo.listParamVersions(), now)!.advice
    return { ...s, advice }
  }
  const HIGH = [0.6, 1.4, 1, 1.2, 0.8]

  it('多打：只改早餐系数，存成新版本，内存和数据库一致', async () => {
    const { calib, profile, repo, advice } = await withBreakfasts(10.9, HIGH)
    const shown = await advice()
    expect(shown).toEqual({ kind: 'tighten', value: 10.1, low: 9.8, high: 10.1 })
    await calib.adoptBreakfast(shown, NOW)
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, icrBreakfast: 10.1, source: 'calibrated', createdAt: NOW })
    const stored = (await repo.getProfile())!
    expect(stored).toEqual(profile.profile)
    expect(await repo.getParamVersion(stored.currentParamVersionId)).toEqual(profile.params)
    expect(await advice()).toEqual({ kind: 'wait', reason: 'few' })
  })

  it('起点：记为手动设置，候选观察跟着结束', async () => {
    const { calib, profile, repo, advice } = await withBreakfasts(undefined, [])
    await repo.saveCalibTest(done({}))
    for (const h of [60, 30]) {
      await repo.saveCalibTest(done({ id: 'corr' + h, kind: 'correction', startedAt: NOW - h * HOUR, startBg: 13,
        units: 2, endBg: 10.5, minBg: undefined, maxBg: undefined }))
    }
    await calib.load(NOW)
    await calib.observe(NOW)
    expect(profile.profile!.candidate).toBeDefined()
    await calib.adoptBreakfast(await advice(), NOW)
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, icrBreakfast: 10.9, source: 'manual' })
    expect(profile.profile!.candidate).toBeUndefined()
    expect((await repo.getProfile())!.candidate).toBeUndefined()
  })

  it('早餐后低过：改回全天就是不单独设，同样的记录不会又推荐刚停用的数', async () => {
    const { calib, profile, repo, advice } = await withBreakfasts(10.9, HIGH)
    await repo.saveBg({ id: 'low', time: daysAgo(4, 10), value: 3.4, source: 'manual' })
    const shown = await advice()
    expect(shown).toEqual({ kind: 'reset', value: 12.5, lows: 1 })
    await calib.adoptBreakfast(shown, NOW)
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, icrBreakfast: undefined, source: 'manual' })
    expect(await advice()).toEqual({ kind: 'wait', reason: 'recentLow' })
    expect(await advice(NOW + 20 * DAY)).toEqual({ kind: 'wait', reason: 'risk' }) // 低血糖过了 14 天
  })

  it('打多了、改大到全天：也是不单独设，同样的记录不会又推荐刚停用的数', async () => {
    const { calib, profile, advice } = await withBreakfasts(10.9, [-2, -2, -2, -2, -2])
    const shown = await advice()
    expect(shown).toMatchObject({ kind: 'loosen', value: 12.5 })
    await calib.adoptBreakfast(shown, NOW)
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, icrBreakfast: undefined, source: 'calibrated' })
    expect(await advice()).toEqual({ kind: 'wait', reason: 'few' })
    expect(await advice(NOW + 20 * DAY)).toEqual({ kind: 'wait', reason: 'few' })
  })

  it('确认前又记了低血糖，建议变了，不保存', async () => {
    const { calib, profile, repo, advice } = await withBreakfasts(10.9, HIGH)
    const shown = await advice(), before = profile.params!.id
    await repo.saveBg({ id: 'low', time: NOW - HOUR, value: 3.4, source: 'manual' })
    await expect(calib.adoptBreakfast(shown, NOW)).rejects.toThrow(CHANGED)
    expect(profile.params!.id).toBe(before)
    expect(await repo.listParamVersions()).toHaveLength(2)
    expect(calib.busy).toBe(false)
  })

  it('不是现在算出来的数、没有数的建议，都不保存', async () => {
    const { calib, repo, advice } = await withBreakfasts(10.9, HIGH)
    await expect(calib.adoptBreakfast({ kind: 'tighten', value: 9.8, low: 9.8, high: 10.1 }, NOW)).rejects.toThrow(CHANGED)
    await repo.saveBg({ id: 'low', time: NOW - HOUR, value: 3.4, source: 'manual' })
    const wait = await advice()
    expect(wait).toEqual({ kind: 'wait', reason: 'recentLow' })
    await expect(calib.adoptBreakfast(wait, NOW)).rejects.toThrow(CHANGED)
    expect(await repo.listParamVersions()).toHaveLength(2)
  })

  it('别处换过系数、改过设置，不保存', async () => {
    const { calib, profile, repo, advice } = await withBreakfasts(undefined, [])
    const shown = await advice(), stored = (await repo.getProfile())!
    const other = await repo.addParamVersion({ createdAt: NOW - HOUR, icr: 12.5, isf: 2, icrBreakfast: undefined, source: 'manual' })
    for (const change of [{ currentParamVersionId: other.id }, { maxBolus: 5 }]) {
      await repo.saveProfile({ ...stored, ...change })
      await expect(calib.adoptBreakfast(shown, NOW)).rejects.toThrow(CHANGED)
      expect(await repo.getProfile()).toEqual({ ...stored, ...change })
    }
    expect(profile.params!.id).toBe(stored.currentParamVersionId)
    expect(await repo.listParamVersions()).toHaveLength(2)
  })

  it('连点两下只存一个版本，写入失败时什么都不变', async () => {
    const { calib, profile, repo, advice } = await withBreakfasts(undefined, [])
    const shown = await advice(), before = profile.params!.id
    vi.spyOn(repo, 'saveProfile').mockRejectedValueOnce(new Error('disk'))
    await expect(calib.adoptBreakfast(shown, NOW)).rejects.toThrow('disk')
    expect(profile.params!.id).toBe(before)
    expect(await repo.listParamVersions()).toHaveLength(1)
    const results = await Promise.allSettled([calib.adoptBreakfast(shown, NOW), calib.adoptBreakfast(shown, NOW)])
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(await repo.listParamVersions()).toHaveLength(2)
  })

  it('启用了「早上会升」：没有早餐系数的建议，之前看着的那条也存不了', async () => {
    const { calib, profile, repo, advice } = await withBreakfasts(undefined, [])
    const shown = await advice()
    const v = await repo.addParamVersion({ createdAt: NOW - HOUR, icr: 12.5, isf: 2.5, dawn: { ...DAWN, basal: HABIT }, source: 'calibrated' })
    await repo.saveProfile({ ...(await repo.getProfile())!, currentParamVersionId: v.id })
    await profile.load()
    expect(breakfastFrom(await readReviews(NOW), await repo.listParamVersions(), NOW)).toBeUndefined()
    await expect(calib.adoptBreakfast(shown, NOW)).rejects.toThrow(CHANGED)
    expect(profile.params!.id).toBe(v.id)
    expect(await repo.listParamVersions()).toHaveLength(2)
  })

  it('动态血糖仪的读数不影响建议，同样的数手记下来才影响', async () => {
    const { calib, profile, repo, advice } = await withBreakfasts(10.9, HIGH)
    const shown = await advice(), low = { time: daysAgo(4, 10), value: 4 }
    await repo.putCgm([low, { ...low, time: low.time + 5 * MIN, value: 3 }])
    expect(await advice()).toEqual(shown)
    await repo.saveBg({ id: 'manual', ...low, source: 'manual' })
    expect(await advice()).toEqual({ kind: 'wait', reason: 'risk' })
    await repo.deleteBg('manual')
    await calib.adoptBreakfast(shown, NOW)
    expect(profile.params!.icrBreakfast).toBe(10.1)
  })
})

describe('启用、改小、停用「早上会升」', () => {
  const CHANGED = '记录已变化，请重新核对'
  const fasting = (startedAt: number, [startBg, ...readings]: number[], over: Partial<CalibRecord> = {}): CalibRecord => ({
    id: 'am' + startedAt, kind: 'dawn', insulinId: 'aspart', startedAt, dueAt: startedAt + 4 * HOUR, finishedAt: startedAt + 4 * HOUR,
    startBg: startBg!, readings, basal: HABIT, status: 'done', ...over,
  })
  const STEADY = [6, 6.5, 6.2, 5.5, 6.9]
  const A = fasting(clock(3, 8), [6.1, 6.7, 7.1, 9.4, 9.8]), B = fasting(clock(4, 8, 5), [5.9, 6.3, 7.2, 8.8, 9])
  /** 下午的第 1 步 */
  const pm = (day: number, ok = true) => done({
    id: 'pm' + day, startedAt: clock(day, 12), dueAt: clock(day, 16), finishedAt: clock(day, 16), maxBg: ok ? 8.5 : 9.5, basal: HABIT,
  })
  /** A、B 合起来，逐个时刻取升得少的 */
  const AB: DawnRise = { basal: HABIT, points: [[485, 3], [540, 2.7], [545, 2.6], [600, 1.8], [605, 1.7], [660, 0.3], [665, 0.1], [720, 0]]
    .map(([min, left]) => ({ min: min!, left: left! })) }

  async function withTests(tests: CalibRecord[], before: (s: Setup) => unknown = () => {}) {
    const s = await setup()
    await before(s)
    for (const t of tests) await s.repo.saveCalibTest(t)
    await s.calib.load(NOW)
    const change = () => s.calib.dawn(NOW)?.change
    /** 存不了，而且什么都没变 */
    const refused = async (...[change, from, now, why = CHANGED]: [...Parameters<typeof s.calib.saveDawn>, why?: string]) => {
      const memory = JSON.stringify([s.profile.profile, s.profile.params]), stored = JSON.stringify(await s.repo.exportAll())
      await expect(s.calib.saveDawn(change, from, now)).rejects.toThrow(why)
      expect(JSON.stringify([s.profile.profile, s.profile.params])).toBe(memory)
      expect(JSON.stringify(await s.repo.exportAll())).toBe(stored)
      expect(s.calib.busy).toBe(false)
    }
    return { ...s, change, refused }
  }
  /** 直接换成一个启用了的版本 */
  async function useDawn({ repo, profile }: Setup, dawn: DawnRise, createdAt = NOW - 10 * DAY) {
    const v = await repo.addParamVersion({ createdAt, icr: 12.5, isf: 2.5, dawn, source: 'calibrated' })
    await repo.saveProfile({ ...(await repo.getProfile())!, currentParamVersionId: v.id })
    await profile.load()
  }

  it('启用：存成新版本，早餐系数和候选都清掉，内存和数据库一致', async () => {
    const { calib, profile, repo, change } = await withTests([pm(2), A, B], async s => {
      await s.profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9, dawn: undefined }, NOW - 20 * DAY)
      const p = (await s.repo.getProfile())!
      await s.repo.saveProfile({ ...p, candidate: {
        id: 'c', createdAt: NOW - DAY, baseVersionId: p.currentParamVersionId, icr: 11, isf: 2.5, insulinId: 'aspart', contextKey: 'k', testIds: [],
      } })
      await s.profile.load()
    })
    expect(change()).toEqual({ kind: 'enable', dawn: AB })
    await calib.saveDawn(change()!, 'tests', NOW)
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, dawn: AB, source: 'calibrated', createdAt: NOW })
    expect(profile.params!.icrBreakfast).toBeUndefined()
    expect(profile.profile!.candidate).toBeUndefined()
    const stored = (await repo.getProfile())!
    expect(stored).toEqual(profile.profile)
    expect(await repo.getParamVersion(stored.currentParamVersionId)).toEqual(profile.params)
    // 不用重新打开页面，就知道已经启用了
    expect(calib.versions).toHaveLength(3)
    expect(calib.dawn(NOW)).toMatchObject({ needs: [], larger: false, change: undefined })
  })

  it('点按钮前记录或设置变了：不保存', async () => {
    const writes: ((s: Setup) => Promise<unknown>)[] = [
      s => s.repo.saveBg({ id: 'low', time: NOW - HOUR, value: 3.4, source: 'manual' }),
      s => s.repo.saveCalibTest(fasting(clock(2, 7), STEADY)),
      s => s.repo.deleteCalibTests([A.id]),
      async s => s.repo.saveProfile({ ...(await s.repo.getProfile())!, maxBolus: 5 }),
      async s => {
        const v = await s.repo.addParamVersion({ createdAt: NOW - HOUR, icr: 12, isf: 2.5, source: 'manual' })
        await s.repo.saveProfile({ ...(await s.repo.getProfile())!, currentParamVersionId: v.id })
      },
    ]
    for (const write of writes) {
      const s = await withTests([pm(2), A, B]), shown = s.change()!
      await write(s)
      await s.refused(shown, 'tests', NOW)
    }
  })
  it('事务开始前一刻别的页面才写的，也看得到', async () => {
    const { calib, profile, repo, change } = await withTests([pm(2), A, B]), before = profile.params!.id
    justBefore(repo, () => repo.saveBg({ id: 'low', time: NOW - HOUR, value: 3.4, source: 'manual' }))
    await expect(calib.saveDawn(change()!, 'tests', NOW)).rejects.toThrow(CHANGED)
    expect((await repo.getProfile())!.currentParamVersionId).toBe(before)
  })
  it('不是现在算出来的、从错的地方来的，都不保存', async () => {
    const { change, refused } = await withTests([pm(2), A, B]), shown = change()!
    await refused({ kind: 'enable', dawn: { ...AB, points: DAWN.points } }, 'tests', NOW)
    await refused({ kind: 'stop', reason: 'steady' }, 'tests', NOW)
    await refused(shown, 'review', NOW)
  })
  it('连点两下只存一个版本；写入失败时什么都不变，可以再试', async () => {
    const { calib, profile, repo, change } = await withTests([pm(2), A, B]), shown = change()!, before = profile.params!.id
    vi.spyOn(repo, 'saveProfile').mockRejectedValueOnce(new Error('disk'))
    await expect(calib.saveDawn(shown, 'tests', NOW)).rejects.toThrow('disk')
    expect(profile.params!.id).toBe(before)
    expect(await repo.listParamVersions()).toHaveLength(1)
    const r = await Promise.allSettled([calib.saveDawn(shown, 'tests', NOW), calib.saveDawn(shown, 'tests', NOW)])
    expect(r.map(x => x.status)).toEqual(['fulfilled', 'rejected'])
    expect(await repo.listParamVersions()).toHaveLength(2)
  })

  it('下午没通过，之后早上测出稳或会升，都不能启用', async () => {
    for (const mornings of [[A, B], [fasting(clock(3, 8), STEADY), fasting(clock(4, 8), STEADY)]]) {
      const { calib } = await withTests([pm(2, false), ...mornings])
      expect(calib.dawn(NOW)).toMatchObject({ needs: ['afternoonFail'], change: undefined })
    }
    expect((await withTests([A, B])).calib.dawn(NOW)).toMatchObject({ needs: ['afternoon'], change: undefined })
  })
  it('近 14 天有过低血糖：手记的、别的测试偏低停过的，都不能启用；血糖仪导入的不看', async () => {
    const needs = async (before: (s: Setup) => unknown) => (await withTests([pm(2), A, B], before)).calib.dawn(NOW)!.needs
    const low = { id: 'low', time: NOW - 13 * DAY, value: 3.4, source: 'manual' as const }
    expect(await needs(s => s.repo.saveBg(low))).toEqual(['recentLow'])
    expect(await needs(s => s.repo.saveCalibTest(done({
      id: 'low', kind: 'correction', status: 'void', voidReason: 'low', startedAt: NOW - 13 * DAY, finishedAt: NOW - 13 * DAY + HOUR,
    })))).toEqual(['recentLow'])
    expect(await needs(s => s.repo.putCgm([{ time: low.time, value: 3.4 }]))).toEqual([])
  })
  it('没读过记录、还没设置好时没有', async () => {
    setRepository(freshRepo())
    setActivePinia(createPinia())
    const calib = useCalibrateStore()
    expect(calib.dawn(NOW)).toBeUndefined()
    await calib.load(NOW)
    expect(calib.dawn(NOW)).toBeUndefined()
    await expect(calib.saveDawn({ kind: 'stop', reason: 'steady' }, 'tests', NOW)).rejects.toThrow(CHANGED)
  })

  it('启用以后又测了：改小、停用、改大都能存', async () => {
    const less = await withTests([pm(2), A, B, fasting(clock(5, 7, 30), [6, 6.4, 6.9, 7.6, 8])], s => useDawn(s, AB))
    const reduced = less.change()!
    if (reduced.kind !== 'reduce') throw new Error('expected reduce')
    await less.calib.saveDawn(reduced, 'tests', NOW)
    expect(less.profile.params).toMatchObject({ dawn: reduced.dawn, source: 'calibrated' })
    expect(less.change()).toBeUndefined()

    const steady = await withTests([pm(2), A, B, fasting(clock(5, 7, 30), STEADY)], s => useDawn(s, AB))
    expect(steady.change()).toEqual({ kind: 'stop', reason: 'steady' })
    await steady.calib.saveDawn(steady.change()!, 'tests', NOW)
    expect(steady.profile.params).toMatchObject({ icr: 12.5, isf: 2.5, source: 'calibrated', createdAt: NOW })
    expect(steady.profile.params!.dawn).toBeUndefined()

    const more = await withTests([pm(2), A, B], s => useDawn(s, { ...AB, points: AB.points.map(p => ({ min: p.min, left: Math.floor(p.left * 5) / 10 })) }))
    expect(more.change()).toEqual({ kind: 'raise', dawn: AB })
    await more.calib.saveDawn(more.change()!, 'tests', NOW)
    expect(more.profile.params!.dawn).toEqual(AB)
  })

  describe('别的测试还在进行时', () => {
    const live = done({ id: 'run', kind: 'correction', startedAt: NOW - HOUR, dueAt: NOW + 4 * HOUR, startBg: 13, units: 2,
      minBg: undefined, maxBg: undefined, status: 'running', finishedAt: undefined })
    const half = { ...AB, points: AB.points.map(p => ({ min: p.min, left: Math.floor(p.left * 5) / 10 })) }
    it('不能启用、改大；取消以后就可以', async () => {
      for (const [kind, current] of [['enable', undefined], ['raise', half]] as const) {
        const s = await withTests([pm(2), A, B], async s => { if (current) await useDawn(s, current) })
        const shown = s.change()!
        expect(shown).toEqual({ kind, dawn: AB })
        await s.repo.saveCalibTest(live) // 页面打开以后才在别处开始的
        await s.refused(shown, 'tests', NOW, '已经有一个测试在进行')
        await s.repo.saveCalibTest({ ...live, status: 'void', voidReason: 'cancelled', finishedAt: NOW })
        await s.calib.saveDawn(shown, 'tests', NOW)
        expect(s.profile.params!.dawn).toEqual(AB)
      }
    })
    it('改小、停用照样能存', async () => {
      for (const [readings, kind] of [[[6, 6.4, 6.9, 7.6, 8], 'reduce'], [STEADY, 'stop']] as const) {
        const s = await withTests([pm(2), A, B, fasting(clock(5, 7, 30), [...readings]), live], s => useDawn(s, AB))
        const change = s.change()!
        expect(change.kind).toBe(kind)
        await s.calib.saveDawn(change, 'tests', NOW)
        expect(s.profile.params!.dawn).toEqual(change.kind === 'reduce' ? change.dawn : undefined)
      }
    })
  })

  describe('近 5 天记过的长效和设置里的不一样', () => {
    const NEEDS = { needs: ['basalChanged'], change: undefined }
    const logBasal = (day: number, units: number) => useRecordsStore().addDose(
      { time: clock(day, 8), insulinId: 'glargineU300', units, role: 'basal', source: 'manual' }, clock(day, 8))

    it('长效改过又改回来：不能马上启用，满 5 天才行；页面、保存和能不能开始测说法一样', async () => {
      const SEVEN = { ...HABIT, unitsPerDose: 7 }, NINE = { ...HABIT, unitsPerDose: 9 }
      const s = await setup('aspart', SEVEN)
      const tests = [
        fasting(clock(-4, 8), [6.1, 6.7, 7.1, 9.4, 9.8]), fasting(clock(-2, 8, 5), [5.9, 6.3, 7.2, 8.8, 9]),
        done({ id: 'pm', startedAt: clock(-3, 12), dueAt: clock(-3, 16), finishedAt: clock(-3, 16) }),
      ]
      for (const t of tests) await s.repo.saveCalibTest({ ...t, basal: SEVEN })
      const dawn = async (now: number) => { await s.calib.load(now); return s.calib.dawn(now)! }
      const shown = (await dawn(clock(-2, 13))).change!
      expect(shown).toEqual({ kind: 'enable', dawn: { ...AB, basal: SEVEN } })
      await s.calib.saveDawn(shown, 'tests', clock(-2, 13))

      await s.profile.updateProfile({ basalHabit: NINE }, clock(1, 7))
      expect(s.profile.params!.dawn).toBeUndefined()
      for (const day of [1, 2, 3]) await logBasal(day, 9)
      await s.profile.updateProfile({ basalHabit: SEVEN }, clock(3, 20))
      const count = (await s.repo.listParamVersions()).length
      // 01-03 早上那针到 01-08 还在 5 天里，那时已经过了 72 小时
      for (const now of [clock(3, 20), clock(6, 12), clock(8, 7), clock(8, 23, 59)]) {
        expect(await dawn(now)).toMatchObject({ ...NEEDS, merge: { status: 'ok' } })
        expect(s.calib.blocks('dawn', now).map(b => b.code)).toContain('basalChanged')
        await expect(s.calib.saveDawn(shown, 'tests', now)).rejects.toThrow(CHANGED)
      }
      expect(s.profile.params!.dawn).toBeUndefined()
      expect(await s.repo.listParamVersions()).toHaveLength(count)

      const now = clock(9, 7)
      expect(s.calib.blocks('dawn', now)).toEqual([])
      expect(await dawn(now)).toMatchObject({ needs: [], change: shown })
      await s.calib.saveDawn(shown, 'tests', now)
      expect(s.profile.params!.dawn).toEqual({ ...AB, basal: SEVEN })
    })
    it('按平时打的、短效都不影响；弹窗以后才记的那针不一样，保存时也看得到', async () => {
      const s = await withTests([pm(2), A, B], async s => {
        for (const day of [2, 3, 4]) await logBasal(day, 20)
        await s.repo.saveDose({ id: 'bolus', time: clock(3, 18), insulinId: 'aspart', units: 5, role: 'bolus', source: 'manual' })
      })
      const shown = s.change()!
      expect(shown).toEqual({ kind: 'enable', dawn: AB })
      await s.repo.saveDose({ id: 'more', time: clock(5, 8), insulinId: 'glargineU300', units: 22, role: 'basal', source: 'manual' })
      await s.refused(shown, 'tests', NOW)
      await s.repo.deleteDose('more')
      await s.calib.saveDawn(shown, 'tests', NOW)
      expect(s.profile.params!.dawn).toEqual(AB)
    })
    it('这几天不能改大，改小和停用照样能存', async () => {
      const half = { ...AB, points: AB.points.map(p => ({ min: p.min, left: Math.floor(p.left * 5) / 10 })) }
      const more = await withTests([pm(2), A, B], s => useDawn(s, half)), raise = more.change()!
      expect(raise).toEqual({ kind: 'raise', dawn: AB })
      await logBasal(4, 22)
      await more.refused(raise, 'tests', NOW)
      await more.calib.load(NOW)
      expect(more.calib.dawn(NOW)).toMatchObject({ ...NEEDS, larger: true })

      for (const [readings, kind] of [[[6, 6.4, 6.9, 7.6, 8], 'reduce'], [STEADY, 'stop']] as const) {
        const s = await withTests([pm(2), A, B, fasting(clock(5, 7, 30), [...readings])], async s => { await useDawn(s, AB); await logBasal(4, 22) })
        const change = s.change()!
        expect(change.kind).toBe(kind)
        await s.calib.saveDawn(change, 'tests', NOW)
        expect(s.profile.params!.dawn).toEqual(change.kind === 'reduce' ? change.dawn : undefined)
      }
    })
  })

  describe('从复盘来的', () => {
    /** 01-01 起每天一次早餐，预测里都算了 3.7 − 0.4 = 3.3 */
    const withBreakfasts = async (errors: number[], tests: CalibRecord[] = []) => {
      const s = await withTests(tests, async s => {
        await useDawn(s, { ...DAWN, basal: HABIT })
        for (const [i, error] of errors.entries()) await saveReviewedMeal(s.repo, s.profile.profile!, clock(1 + i, 8), error)
      })
      const advice = async () => dawnReportFrom(await readReviews(NOW), await s.repo.listParamVersions(), NOW)?.advice
      return { ...s, advice }
    }

    it('改小', async () => {
      const { calib, profile, advice } = await withBreakfasts([-1, -0.5, -0.5])
      const shown = (await advice())!
      if (shown.kind !== 'reduce') throw new Error('expected reduce')
      expect(shown.dawn.points.map(p => p.left)).toEqual([2.9, 2.4, 2.1, 0.3, 0])
      await calib.saveDawn(shown, 'review', NOW)
      expect(profile.params).toMatchObject({ dawn: shown.dawn, source: 'calibrated', createdAt: NOW })
      expect(await advice()).toEqual({ kind: 'wait', days: 0 }) // 新版本重新攒记录
    })
    it('停用：升得不多了，或者早餐后低过', async () => {
      const small = await withBreakfasts([-2.5, -2.5, -2])
      expect(await small.advice()).toEqual({ kind: 'stop', reason: 'small' })
      await small.calib.saveDawn((await small.advice())!, 'review', NOW)
      expect(small.profile.params!.dawn).toBeUndefined()
      expect(await small.advice()).toBeUndefined()

      const low = await withBreakfasts([1, 1, 1]), shown = (await low.advice())!
      expect(shown).toEqual({ kind: 'keep', reason: 'high' })
      await low.repo.saveBg({ id: 'low', time: clock(3, 10), value: 3.4, source: 'manual' })
      expect(await low.advice()).toEqual({ kind: 'stop', reason: 'low' })
      await low.calib.saveDawn({ kind: 'stop', reason: 'low' }, 'review', NOW)
      expect(low.profile.params!.dawn).toBeUndefined()
    })
    it('只换了碳水系数或目标，早上会升没变：之前说过的停用还在，也能存；停用以后就没有了', async () => {
      const changes: ((s: Setup) => Promise<unknown>)[] = [
        s => s.profile.setParams({ ...paramsOf(s.profile.params!), icr: 11 }, NOW - HOUR),
        s => s.profile.updateProfile({ targets: { ...s.profile.profile!.targets, bandLow: s.profile.profile!.targets.bandLow + 0.5 } }),
      ]
      for (const change of changes) {
        const s = await withBreakfasts([-2.5, -2.5, -2.5])
        expect(await s.advice()).toEqual({ kind: 'stop', reason: 'small' })
        await change(s)
        const shown = (await s.advice())!, { icr } = s.profile.params!
        expect(shown).toEqual({ kind: 'stop', reason: 'small' })
        await s.calib.saveDawn(shown, 'review', NOW)
        expect(s.profile.params).toMatchObject({ icr, source: 'calibrated' })
        expect(s.profile.params!.dawn).toBeUndefined()
        expect(await s.advice()).toBeUndefined()
      }
    })
    it('卡片说先停用，又测了一个早上、照专项校准只改小了一点：还是说停用，能存，存了就没有了', async () => {
      const s = await withBreakfasts([-2.5, -2.5, -2.5])
      const report = async () => dawnReportFrom(await readReviews(NOW), await s.repo.listParamVersions(), NOW)
      const STOP = { kind: 'stop', reason: 'small' } as const
      expect((await report())!.advice).toEqual(STOP)
      await s.repo.saveCalibTest(fasting(clock(4, 8), [6.1, 6.6, 7, 9, 9.4]))
      await s.calib.load(NOW)
      const change = s.change()!
      if (change.kind !== 'reduce') throw new Error('expected reduce')
      expect(change.dawn.points.map(p => p.left)).toEqual([3.3, 2.8, 2.4, 0.4, 0])
      await s.calib.saveDawn(change, 'tests', NOW - HOUR)
      const shown = (await report())!
      expect(shown).toMatchObject({ advice: STOP, days: 3, recalculated: true })
      expect(shown.meanError).toBeCloseTo(-2.1)
      await s.calib.saveDawn(shown.advice, 'review', NOW)
      expect(s.profile.params!.dawn).toBeUndefined()
      expect(await report()).toBeUndefined()
      expect(s.change()).toBeUndefined()
    })
    it('不用改的、还不够的，没有可存的', async () => {
      for (const errors of [[1, 1, 1], [-0.2, -0.1, -0.1], [-1, -1]]) {
        const { advice, refused } = await withBreakfasts(errors)
        await refused((await advice())!, 'review', NOW)
      }
    })
    it('没启用时没有报告', async () => {
      const { repo } = await withTests([pm(2), A, B])
      expect(dawnReportFrom(await readReviews(NOW), await repo.listParamVersions(), NOW)).toBeUndefined()
    })
  })

  describe('启用以后早餐打多了', () => {
    const early = [pm(-3), fasting(clock(-4, 8), [6.1, 6.7, 7.1, 9.4, 9.8]), fasting(clock(-3, 8), [6.1, 6.7, 7.1, 9.4, 9.8])]
    /** 12-27、12-28 测，12-29 启用，12-30 到 01-01 早餐都低 2 */
    async function tooMuch() {
      const s = await withTests(early)
      const start = clock(-2, 7), old = s.profile.params!
      await s.calib.load(start)
      await s.calib.saveDawn(s.calib.dawn(start)!.change!, 'tests', start)
      expect(s.profile.params!.dawn!.points[0]).toEqual({ min: 480, left: 3.7 })
      for (const day of [-1, 0, 1]) await saveReviewedMeal(s.repo, s.profile.profile!, clock(day, 8), -2)
      await s.calib.load(NOW)
      return { ...s, old }
    }
    const NEEDS = { needs: ['tooMuch'], change: undefined }

    it('停用后重新测，测出来完全一样也能启用，之前的早餐不再让卡片说停用', async () => {
      const s = await tooMuch(), advice = async (now: number) => dawnReportFrom(await readReviews(now), await s.repo.listParamVersions(), now)?.advice
      const inUse = s.profile.params!.dawn!
      expect((await advice(clock(2, 8)))!.kind).toBe('reduce')
      await s.profile.setParams({ ...paramsOf(s.profile.params!), dawn: undefined }, clock(2, 8))
      for (const day of [3, 4]) await s.repo.saveCalibTest(fasting(clock(day, 8), [6.1, 6.7, 7.1, 9.4, 9.8]))
      await s.calib.load(NOW)
      await s.calib.saveDawn(s.change()!, 'tests', NOW)
      expect(s.profile.params!.dawn).toEqual(inUse)
      expect(await advice(NOW)).toEqual({ kind: 'wait', days: 0 })
    })
    it('手动停用、恢复旧版本、照建议停用以后，之前的测试都不能再用来启用；再测两个早上才行', async () => {
      const byReview = async (s: Awaited<ReturnType<typeof tooMuch>>) =>
        s.calib.saveDawn(dawnReportFrom(await readReviews(clock(2, 8)), await s.repo.listParamVersions(), clock(2, 8))!.advice, 'review', clock(2, 8))
      const stops: ((s: Awaited<ReturnType<typeof tooMuch>>) => Promise<unknown>)[] = [
        s => s.profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: undefined }, clock(2, 8)),
        s => s.profile.setParams(paramsOf(s.old), clock(2, 8), { restoredFrom: s.old.id }),
        byReview,
        // 先换了碳水系数，建议是换之前那几次早餐给的
        async s => { await s.profile.setParams({ ...paramsOf(s.profile.params!), icr: 11 }, clock(2, 7)); await byReview(s) },
      ]
      for (const stop of stops) {
        const s = await tooMuch()
        await stop(s)
        await s.calib.load(NOW)
        if (s.profile.params!.dawn) await s.profile.setParams({ ...paramsOf(s.profile.params!), dawn: undefined }, clock(2, 9))
        await s.calib.load(NOW)
        expect(s.calib.dawn(NOW)).toMatchObject(NEEDS)
        await s.repo.saveCalibTest(A)
        await s.calib.load(NOW)
        expect(s.calib.dawn(NOW)).toMatchObject(NEEDS)
        await s.repo.saveCalibTest(B)
        await s.calib.load(NOW)
        expect(s.calib.dawn(NOW)!.needs).toEqual([])
        expect(s.change()).toEqual({ kind: 'enable', dawn: AB })
        await s.calib.saveDawn(s.change()!, 'tests', NOW)
        expect(s.profile.params!.dawn).toEqual(AB)
      }
    })
  })
})

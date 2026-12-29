import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import { dawnReportFrom, readReviews } from '../../src/stores/reviews'
import { useProfileStore } from '../../src/stores/profile'
import { useRecordsStore } from '../../src/stores/records'
import { useTrialStore } from '../../src/stores/trial'
import { BUILTIN_FOODS, byGrams } from '../../src/data/foods'
import { bolusIob } from '../../src/engine/insulinCurve'
import { INSULINS } from '../../src/engine/insulins'
import { formatHHmm } from '../../src/engine/time'
import { freshRepo, saveDawnVersion, saveReviewedMeal, DAWN } from '../helpers'
import { scaleDawn } from '../../src/engine/dawn'
import type { CalibRecord } from '../../src/data/schema'
import type { BasalHabit, DawnRise } from '../../src/engine/types'

// 2026-01-05 12:00 local (lunch slot -> habit lunch dose 6)
const NOW = new Date(2026, 0, 5, 12, 0).getTime()
const MIN = 60_000
const HOUR = 3_600_000
let trial: ReturnType<typeof useTrialStore>
let records: ReturnType<typeof useRecordsStore>

beforeEach(async () => {
  setRepository(freshRepo())
  setActivePinia(createPinia())
  await useProfileStore().completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, NOW - 3 * 86_400_000)
  records = useRecordsStore()
  await records.loadRecent(NOW)
  trial = useTrialStore()
  trial.resetForm(NOW)
})

describe('trial store', () => {
  it('确认时记住尚在吸收的前餐和近期运动，之后删除原记录也不会丢掉这些影响', async () => {
    const repo = useRepository()
    await repo.saveMeal({id:'previous',time:NOW-30*MIN,items:[],totalCarbs:10,absorptionMin:120})
    await repo.saveExercise({id:'walk',time:NOW-2*HOUR,durationMin:15,kind:'walk',source:'manual'})
    await records.loadRecent(NOW)
    trial.form = { ...trial.form, bg:8, units:4, carbs:40 }
    const id = (await trial.confirm(NOW))!
    await repo.deleteMeal('previous')
    await repo.deleteExercise('walk')
    expect((await repo.getTrial(id))?.context).toMatchObject({ priorMeal:true, recentExercise:true })
  })
  it('resetForm uses habit dose, flat trend, 180 absorption', () => {
    expect(trial.form).toMatchObject({ insulinId: 'aspart', units: 6, trend: 'flat', mealOffsetMin: 0, absorptionMin: 180 })
    expect(trial.result.status).toBe('needBg')
  })

  it('unlogged basal is assumed taken; loadMeta feeds 还没打 into the context', async () => {
    trial.form = { ...trial.form, bg: 7 }
    const before = trial.result
    if (before.status !== 'ok') throw new Error('expected ok')
    expect(Math.abs(before.basalDeviation)).toBeLessThan(0.2)
    await useRepository().saveMeta({ key: 'meta', schemaVersion: 1, basalReminderDismissedOn: '2026-01-05' })
    expect(trial.context?.basalDismissedOn).toBeUndefined()
    await trial.loadMeta()
    expect(trial.context?.basalDismissedOn).toBe('2026-01-05')
    const after = trial.result
    if (after.status !== 'ok') throw new Error('expected ok')
    expect(after.basalDeviation).toBeGreaterThan(3)
  })

  it('double confirm records exactly one dose', async () => {
    trial.form = { ...trial.form, bg: 7, units: 6, carbs: 60 }
    const [a, b] = await Promise.all([trial.confirm(NOW), trial.confirm(NOW)])
    expect([a, b].filter(Boolean)).toHaveLength(1)
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(1)
    expect(await useRepository().listTrials()).toHaveLength(1)
    expect(trial.confirming).toBe(false)
  })

  it('bolus confirm schedules a review; basal does not', async () => {
    trial.form = { ...trial.form, bg: 7, units: 6, carbs: 60 }
    const id = await trial.confirm(NOW)
    const t = (await useRepository().getTrial(id!))!
    expect(t.review?.dueAt).toBe(NOW + 180 * 60000)
    trial.form = { ...trial.form, bg: 7, units: 20, carbs: undefined }
    trial.setInsulin('glargineU300')
    trial.form = { ...trial.form, bg: 7, units: 20 }
    const id2 = await trial.confirm(NOW)
    const t2 = (await useRepository().getTrial(id2!))!
    expect(t2.review).toBeUndefined()
    const doses = await useRepository().listDoses(0, Infinity)
    expect(doses.find(d => d.id === t2.doseId)).toMatchObject({ role: 'basal', insulinId: 'glargineU300', units: 20, source: 'trial' })
    expect(t2.mealId).toBeUndefined()
  })

  it('only a bolus or meal schedules review, and freezes settings for each original prediction', async () => {
    const profile = useProfileStore()
    await profile.updateProfile({ curveOverrides: { aspart: { type: 'exponential', tp: 70, td: 270 } }, exerciseLevel: 'high' })
    const repo = useRepository()
    for (const carbs of [0, 30]) {
      trial.form = { ...trial.form, bg: 7, units: 0, carbs }
      const t = (await repo.getTrial((await trial.confirm(NOW))!))!
      expect(!!t.review).toBe(carbs > 0)
      expect(t.context).toMatchObject({ durationMin: 270, iob: 0, exerciseScale: 1.5,
        basalHabit: profile.profile!.basalHabit, curveOverrides: profile.profile!.curveOverrides, contextKey: expect.any(String) })
      expect(t.shadow).toBeUndefined()
    }
  })

  it('confirm stamps the glucose reading at the time it was entered, not at confirm', async () => {
    trial.setBg(6.4, NOW - 10 * 60000)
    trial.form = { ...trial.form, units: 4, carbs: 40 }
    await trial.confirm(NOW)
    const repo = useRepository()
    expect((await repo.listBg(0, Infinity))[0]).toMatchObject({ time: NOW - 10 * 60000, value: 6.4 })
    expect((await repo.listDoses(0, Infinity))[0]).toMatchObject({ time: NOW })
  })

  it('confirm writes dose, meal and glucose reading linked to the trial', async () => {
    trial.form = { ...trial.form, bg: 7.2, trend: 'up', units: 6, mealOffsetMin: 15, carbs: 60 }
    const id = (await trial.confirm(NOW))!
    const repo = useRepository()
    const t = (await repo.getTrial(id))!
    const dose = (await repo.listDoses(0, Infinity))[0]!
    const meal = (await repo.listMeals(0, Infinity))[0]!
    const bg = (await repo.listBg(0, Infinity))[0]!
    expect(t.doseId).toBe(dose.id); expect(t.mealId).toBe(meal.id); expect(t.bgId).toBe(bg.id)
    expect(dose).toMatchObject({ time: NOW, units: 6, role: 'bolus', source: 'trial' })
    expect(meal).toMatchObject({ time: NOW + 15 * 60000, totalCarbs: 60, absorptionMin: 180 })
    expect(meal.items).toEqual([{ name: '手动输入', portions: 1, carbs: 60 }])
    expect(bg).toMatchObject({ time: NOW, value: 7.2, trend: 'up', source: 'trial' })
    expect(t.warnings).toBeInstanceOf(Array)
    expect(t.prediction.length).toBeGreaterThan(10)
    // history refreshed: planned meal 15 min ahead is included; form reset
    expect(records.meals).toHaveLength(1)
    expect(trial.form.bg).toBeUndefined()
  })

  it('food items produce a meal from mealFromItems', async () => {
    const rice = BUILTIN_FOODS.find(f => f.id === 'rice')!
    trial.mealItems = [{ food: rice, portions: 1.5 }]
    trial.form = { ...trial.form, bg: 7, units: 6 }
    expect(trial.effectiveForm.carbs).toBeCloseTo(rice.carbsPerPortion * 1.5, 0)
    const id = (await trial.confirm(NOW))!
    const meal = (await useRepository().listMeals(0, Infinity))[0]!
    expect(meal.items[0]).toMatchObject({ foodId: 'rice', portions: 1.5 })
    expect((await useRepository().getTrial(id))!.mealId).toBe(meal.id)
    expect(trial.mealItems).toHaveLength(0)
  })

  it('按克重填的食物：碳水按克算，确认后餐记录里留着克数', async () => {
    trial.mealItems = [byGrams(BUILTIN_FOODS.find(f => f.id === 'rice')!, 200)]
    trial.form = { ...trial.form, bg: 7, units: 4 }
    expect(trial.effectiveForm.carbs).toBe(51.9)
    await trial.confirm(NOW)
    const meal = (await useRepository().listMeals(0, Infinity))[0]!
    expect(meal.totalCarbs).toBe(51.9)
    expect(meal.items).toMatchObject([{ foodId: 'rice', grams: 200, carbs: 51.9 }])
  })

  it('a food set to 0 portions counts as not eaten: no slow-meal effect, not recorded', async () => {
    const rice = BUILTIN_FOODS.find(f => f.id === 'rice')!
    const pork = BUILTIN_FOODS.find(f => f.id === 'braised-pork-belly')!
    expect(pork.rich).toBe(true)
    trial.mealItems = [{ food: rice, portions: 1 }, { food: pork, portions: 0 }]
    trial.form = { ...trial.form, bg: 7, units: 6 }
    expect(trial.eatenItems.map(i => i.food.id)).toEqual(['rice'])
    expect(trial.effectiveForm).toMatchObject({ carbs: rice.carbsPerPortion, absorptionMin: rice.absorptionMin })
    await trial.confirm(NOW)
    const meal = (await useRepository().listMeals(0, Infinity))[0]!
    expect(meal.items.map(i => i.foodId)).toEqual(['rice'])
  })

  it('when every picked food is at 0 portions, nothing is eaten', async () => {
    const rice = BUILTIN_FOODS.find(f => f.id === 'rice')!
    trial.mealItems = [{ food: rice, portions: 0 }]
    trial.form = { ...trial.form, bg: 7, units: 6 }
    expect(trial.effectiveForm.carbs).toBeUndefined()
    await trial.confirm(NOW)
    expect(await useRepository().listMeals(0, Infinity)).toHaveLength(0)
  })

  it('does nothing when not ok (needBg / blocked)', async () => {
    expect(await trial.confirm(NOW)).toBeUndefined()
    trial.form = { ...trial.form, bg: 3.5 }
    expect(await trial.confirm(NOW)).toBeUndefined()
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
    expect(trial.confirming).toBe(false)
  })

  it('selecting regular insulin defaults the meal offset to 30', () => {
    trial.setInsulin('regular')
    expect(trial.form.mealOffsetMin).toBe(30)
    trial.setInsulin('aspart')
    expect(trial.form.mealOffsetMin).toBe(0)
  })

  it('half-typed input never crashes', () => {
    trial.form = { ...trial.form, bg: NaN }
    expect(trial.result.status).toBe('needBg')
    trial.form = { ...trial.form, bg: 7, units: NaN, carbs: NaN }
    expect(trial.result.status).toBe('ok')
    const r = trial.result
    if (r.status !== 'ok') throw new Error('expected ok')
    expect(r.prediction.points.length).toBeGreaterThan(10)
    expect(r.prediction.points.every(p => Number.isFinite(p.bg) && Number.isFinite(p.t))).toBe(true)
    expect(Number.isFinite(r.iob)).toBe(true)
  })

  it('switching to basal clears carbs/meal and prefills the basal habit; back restores bolus habit', async () => {
    const rice = BUILTIN_FOODS.find(f => f.id === 'rice')!
    trial.mealItems = [{ food: rice, portions: 1 }]
    trial.form = { ...trial.form, bg: 7, units: 3, carbs: 60 }
    trial.setInsulin('glargineU300')
    expect(trial.form.carbs).toBeUndefined()
    expect(trial.mealItems).toHaveLength(0)
    expect(trial.form.units).toBe(20)
    const id = (await trial.confirm(NOW))!
    expect(await useRepository().listMeals(0, Infinity)).toHaveLength(0)
    expect((await useRepository().getTrial(id))!.mealId).toBeUndefined()
    trial.setInsulin('aspart')
    expect(trial.form.units).toBe(6)
  })

  it('confirm never saves a meal for basal even if carbs are forced in', async () => {
    trial.form = { ...trial.form, bg: 7, units: 20, carbs: 60, insulinId: 'glargineU300' }
    await trial.confirm(NOW)
    expect(await useRepository().listMeals(0, Infinity)).toHaveLength(0)
  })

  it('resetForm uses offset 30 when the profile bolus insulin is regular', async () => {
    await useProfileStore().updateProfile({ bolusInsulinId: 'regular' })
    trial.resetForm(NOW)
    expect(trial.form).toMatchObject({ insulinId: 'regular', mealOffsetMin: 30 })
  })

  it('a failing transaction saves nothing, rethrows and releases confirming', async () => {
    trial.form = { ...trial.form, bg: 7, units: 6, carbs: 60 }
    vi.spyOn(useRepository(), 'transaction').mockRejectedValueOnce(new Error('boom'))
    await expect(trial.confirm(NOW)).rejects.toThrow('boom')
    expect(trial.confirming).toBe(false)
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
    expect(trial.form.bg).toBe(7)
  })

  it('a reload failure after commit does not throw or allow a duplicate record', async () => {
    trial.form = { ...trial.form, bg: 7, units: 6, carbs: 60 }
    vi.spyOn(records, 'loadRecent').mockRejectedValueOnce(new Error('reload'))
    const id = await trial.confirm(NOW)
    expect(id).toBeTruthy()
    expect(trial.form.bg).toBeUndefined()
    expect(await trial.confirm(NOW)).toBeUndefined()
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(1)
  })

  it('stores a sanitized form snapshot (no NaN)', async () => {
    trial.form = { ...trial.form, bg: 7, units: 6, carbs: NaN, absorptionMin: NaN }
    const id = (await trial.confirm(NOW))!
    const t = (await useRepository().getTrial(id))!
    expect(t.form.carbs).toBeUndefined()
    expect(t.form.absorptionMin).toBe(180)
  })

  describe('早餐碳水系数', () => {
    const at = new Date(2026, 0, 5, 8, 0).getTime()
    async function breakfast() {
      const profile = useProfileStore()
      await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9 }, at - HOUR)
      trial.resetForm(at)
      trial.form = { ...trial.form, bg: 8, units: 4, carbs: 45 }
      return profile
    }

    it('试算带上早餐系数', async () => {
      await breakfast()
      expect(trial.context!.params.icrBreakfast).toBe(9)
    })

    it('低血糖时记下的食物不按早餐系数算，预测和没设早餐系数时一样', async () => {
      const eventual = () => {
        trial.resetForm(at)
        trial.form = { ...trial.form, bg: 5, units: 0 }
        if (trial.result.status !== 'ok') throw new Error('expected ok')
        return trial.result.prediction.eventual
      }
      const honey = { time: at - 10 * MIN, items: [{ name: '蜂蜜', portions: 1, carbs: 15 }], totalCarbs: 15, absorptionMin: 120 }
      const profile = useProfileStore()
      await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: undefined }, at - HOUR)
      await records.logTreatment(honey, { time: at - 10 * MIN, value: 3.7, source: 'manual' }, at)
      const without = eventual()
      await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9 }, at - HOUR + 1)
      expect(eventual()).toBe(without)
      await records.updateMeal({ ...records.meals[0]!, forLow: undefined }, at) // 平常的早餐照旧按早餐系数
      expect(eventual()).toBeGreaterThan(without + 0.5)
    })

    it('确认前早餐系数在别处改过，不写任何记录', async () => {
      const profile = await breakfast()
      expect(trial.result.status).toBe('ok')
      const repo = useRepository()
      // 版本 id、碳水系数、敏感系数都没变，只有早餐系数不同
      vi.spyOn(repo, 'getParamVersion').mockResolvedValue({ ...profile.params!, icrBreakfast: 10 })
      await expect(trial.confirm(at)).rejects.toThrow('设置已变化，请重新打开后再试算')
      expect(await repo.listTrials()).toEqual([])
      expect(await repo.listDoses(0, NOW)).toEqual([])
      expect(await repo.listMeals(0, NOW)).toEqual([])
      expect(await repo.listBg(0, NOW)).toEqual([])
    })
  })

  it('确认前「早上会升」在别处改过，不写任何记录；没改过照常记录', async () => {
    const profile = useProfileStore(), repo = useRepository()
    const at = new Date(2026, 0, 5, 8, 0).getTime()
    const v = await repo.addParamVersion({ createdAt: at - HOUR, icr: 12.5, isf: 2.5, dawn: DAWN, source: 'calibrated' })
    await repo.saveProfile({ ...(await repo.getProfile())!, currentParamVersionId: v.id })
    await profile.load()
    trial.resetForm(at)
    trial.form = { ...trial.form, bg: 8, units: 4, carbs: 45 }
    expect(trial.context!.params.dawn).toEqual(DAWN)
    for (const dawn of [scaleDawn(DAWN, 0.9), undefined]) {
      // 版本 id 和几个系数都没变，只有早上会升不同
      vi.spyOn(repo, 'getParamVersion').mockResolvedValueOnce({ ...v, dawn })
      await expect(trial.confirm(at)).rejects.toThrow('设置已变化，请重新打开后再试算')
    }
    expect(await repo.listTrials()).toEqual([])
    expect(await repo.listDoses(0, NOW)).toEqual([])
    expect(await trial.confirm(at)).toBeDefined()
  })

  describe('「早上会升」和最近测的对不上时提醒', () => {
    const HABIT: BasalHabit = { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 }
    const IN_USE: DawnRise = { basal: HABIT, points: DAWN.points }
    const day = (d: number, h: number) => new Date(2026, 0, d, h).getTime()
    const morning = (d: number, [startBg, ...readings]: number[], over: Partial<CalibRecord> = {}): CalibRecord => ({
      id: 'am' + d, kind: 'dawn', insulinId: 'aspart', startedAt: day(d, 8), dueAt: day(d, 12), finishedAt: day(d, 12),
      startBg: startBg!, readings, basal: HABIT, status: 'done', ...over,
    })
    const afternoon = (maxBg: number): CalibRecord => ({
      id: 'pm', kind: 'basal', insulinId: 'aspart', startedAt: day(4, 13), dueAt: day(4, 17), finishedAt: day(4, 17),
      startBg: 8, minBg: 7.8, maxBg, basal: HABIT, status: 'done',
    })
    const SAME = [6.1, 6.7, 7.1, 9.4, 9.8], LESS = [6, 6.4, 6.9, 7.6, 8], STEADY = [6, 6.5, 6.2, 5.5, 6.9]
    async function outdated(tests: CalibRecord[]) {
      const repo = useRepository(), profile = useProfileStore()
      await saveDawnVersion(repo, IN_USE, NOW - 20 * 24 * HOUR)
      await profile.load()
      for (const t of tests) await repo.saveCalibTest(t)
      await trial.loadMeta()
      return trial.dawnOutdated
    }

    it.each<[string, CalibRecord[], boolean]>([
      ['还没有测试', [], false],
      ['测出来一样', [morning(3, SAME)], false],
      ['测出来升得少', [morning(3, SAME), morning(4, LESS)], true],
      ['有一次早上没升', [morning(4, STEADY)], true],
      ['早上测的时候偏低停过', [morning(4, [6], { status: 'void', voidReason: 'low', readings: undefined })], true],
      ['下午在变', [morning(3, SAME), afternoon(9.5)], true],
      ['下午稳', [morning(3, SAME), afternoon(8.4)], false],
      ['升得少，但当时长效不一样', [morning(4, LESS, { basal: { ...HABIT, unitsPerDose: 18 } })], false],
    ])('%s', async (_, tests, expected) => { expect(await outdated(tests)).toBe(expected) })

    it('没启用时不提醒', async () => {
      await useRepository().saveCalibTest(morning(4, LESS))
      await trial.loadMeta()
      expect(trial.dawnOutdated).toBe(false)
    })
    it('读不到测试时不提醒，也不影响「还没打」；再读到就提醒', async () => {
      const repo = useRepository()
      await repo.saveMeta({ key: 'meta', schemaVersion: 1, basalReminderDismissedOn: '2026-01-05' })
      vi.spyOn(repo, 'listCalibTests').mockRejectedValueOnce(new Error('read failed'))
      expect(await outdated([morning(4, LESS)])).toBe(false)
      expect(trial.basalDismissedOn).toBe('2026-01-05')
      await trial.loadMeta()
      expect(trial.dawnOutdated).toBe(true)
    })
    it('再读时读不到：各自留着上次读到的，另一个照常更新', async () => {
      const repo = useRepository()
      const mark = (day: string) => repo.saveMeta({ key: 'meta', schemaVersion: 1, basalReminderDismissedOn: day })
      await mark('2026-01-04')
      expect(await outdated([morning(4, LESS)])).toBe(true)
      await mark('2026-01-05')
      vi.spyOn(repo, 'listCalibTests').mockRejectedValueOnce(new Error('read failed'))
      await trial.loadMeta()
      expect(trial.dawnOutdated).toBe(true)
      expect(trial.basalDismissedOn).toBe('2026-01-05')
      await repo.deleteCalibTests(['am4'])
      vi.spyOn(repo, 'getMeta').mockRejectedValueOnce(new Error('read failed'))
      await trial.loadMeta()
      expect(trial.dawnOutdated).toBe(false)
      expect(trial.basalDismissedOn).toBe('2026-01-05')
      trial.$reset() // 导入和清空数据时
      expect(trial.calibTests).toEqual([])
      expect(trial.basalDismissedOn).toBeUndefined()
    })
    it('测试过了 14 天就不算了', async () => {
      expect(await outdated([morning(4, LESS)])).toBe(true)
      trial.tick(day(18, 7))
      expect(trial.dawnOutdated).toBe(true)
      trial.tick(day(18, 9))
      expect(trial.dawnOutdated).toBe(false)
    })
  })

  describe('复盘里说「早上会升」该改小或停用时提醒', () => {
    const HABIT: BasalHabit = { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 }
    const IN_USE: DawnRise = { basal: HABIT, points: DAWN.points }
    const day = (d: number, h: number, m = 0) => new Date(2026, 0, d, h, m).getTime()
    const enable = async () => {
      await saveDawnVersion(useRepository(), IN_USE, NOW - 20 * 24 * HOUR)
      await useProfileStore().load()
    }
    /** 01-04 8:00 按试算打了早餐，10:30 手记 3.4 */
    async function lowBreakfast() {
      await enable()
      trial.resetForm(day(4, 8))
      trial.form = { ...trial.form, bg: 8, units: 4, carbs: 45 }
      expect(await trial.confirm(day(4, 8))).toBeDefined()
      await records.addBg({ time: day(4, 10, 30), value: 3.4, source: 'manual' }, day(4, 10, 30))
    }
    /** 复盘卡片上写的 */
    const card = async (now: number) =>
      dawnReportFrom(await readReviews(now), await useRepository().listParamVersions(), now)?.advice.kind
    const NEXT = day(5, 7)

    it('早餐后低过：第二天早上提醒，专项校准那边没说；停用以后就没有了', async () => {
      await lowBreakfast()
      expect(trial.dawnTooMuch).toBe(false)
      await trial.loadMeta()
      await trial.loadReviews(NEXT)
      expect(await card(NEXT)).toBe('stop')
      expect([trial.dawnTooMuch, trial.dawnOutdated]).toEqual([true, false])
      await useProfileStore().setParams({ icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: undefined }, NEXT)
      expect(trial.dawnTooMuch).toBe(false)
      await trial.loadReviews(NEXT)
      expect(trial.dawnTooMuch).toBe(false)
    })
    it.each<[string, number[], string, boolean]>([
      ['3 天早餐都比预计低，要改小', [-1, -1, -1], 'reduce', true],
      ['差不多，不用改', [0, 0, 0], 'keep', false],
      ['比预计高，不提醒', [1.5, 1.5, 1.5], 'keep', false],
      ['才 2 天，还不够', [-1, -1], 'wait', false],
    ])('%s', async (_, errors, kind, expected) => {
      await enable()
      for (const [i, error] of errors.entries()) await saveReviewedMeal(useRepository(), useProfileStore().profile!, day(2 + i, 8), error)
      await trial.loadReviews(NEXT)
      expect(await card(NEXT)).toBe(kind)
      expect(trial.dawnTooMuch).toBe(expected)
      trial.$reset() // 导入和清空数据时
      expect(trial.dawnTooMuch).toBe(false)
    })
    it('改小以后按新的重新看；这时读不到就先留着', async () => {
      await enable()
      for (const d of [2, 3, 4]) await saveReviewedMeal(useRepository(), useProfileStore().profile!, day(d, 8), -1)
      await trial.loadReviews(NEXT)
      expect(trial.dawnTooMuch).toBe(true)
      await saveDawnVersion(useRepository(), scaleDawn(IN_USE, 0.5), NEXT)
      await useProfileStore().load()
      vi.spyOn(useRepository(), 'listTrials').mockRejectedValueOnce(new Error('read failed'))
      await trial.loadReviews(NEXT)
      expect(trial.dawnTooMuch).toBe(true)
      await trial.loadReviews(NEXT)
      expect(await card(NEXT)).toBe('wait')
      expect(trial.dawnTooMuch).toBe(false)
    })
    it('没启用时不读', async () => {
      const repo = useRepository()
      const spies = (['listTrials', 'listParamVersions', 'listBg', 'listDoses', 'listMeals', 'listExercises', 'listCalibTests'] as const)
        .map(name => vi.spyOn(repo, name))
      await trial.loadReviews(NEXT)
      for (const spy of spies) expect(spy).not.toHaveBeenCalled()
      expect(trial.dawnTooMuch).toBe(false)
    })
    it.each(['listTrials', 'listParamVersions'] as const)('%s 读不到：留着上次的，也不报错；再读到就更新', async name => {
      await lowBreakfast()
      const repo = useRepository()
      vi.spyOn(repo, name).mockRejectedValueOnce(new Error('read failed'))
      await trial.loadReviews(NEXT)
      expect(trial.dawnTooMuch).toBe(false)
      await trial.loadReviews(NEXT)
      expect(trial.dawnTooMuch).toBe(true)
      await repo.deleteBg(records.bg.find(b => b.value === 3.4)!.id)
      vi.spyOn(repo, name).mockRejectedValueOnce(new Error('read failed'))
      await trial.loadReviews(NEXT)
      expect(trial.dawnTooMuch).toBe(true)
      await trial.loadReviews(NEXT)
      expect(trial.dawnTooMuch).toBe(false)
    })
    it('先开始的后读完：不盖掉更新的', async () => {
      await lowBreakfast()
      let finish!: () => void
      vi.spyOn(useRepository(), 'listTrials').mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([]) }))
      const first = trial.loadReviews(NEXT)
      await trial.loadReviews(NEXT)
      expect(trial.dawnTooMuch).toBe(true)
      finish()
      await first
      expect(trial.dawnTooMuch).toBe(true)
    })
  })

  describe('FR-I4 prefill after a recent bolus', () => {
    const bolus = (time: number, units = 4) => ({ time, insulinId: 'aspart' as const, units, role: 'bolus' as const, source: 'manual' as const })
    it('prefills 0 when a bolus was recorded within the last 3 h', async () => {
      await records.addDose(bolus(NOW - 2.9 * HOUR, 1), NOW)
      trial.resetForm(NOW)
      expect(trial.form.units).toBe(0)
    })
    it('prefills 0 when bolus IOB > 1 even if the dose is older than 3 h', async () => {
      await records.addDose(bolus(NOW - 3.5 * HOUR, 15), NOW)
      expect(bolusIob(records.history.doses, INSULINS, NOW)).toBeGreaterThan(1)
      trial.resetForm(NOW)
      expect(trial.form.units).toBe(0)
    })
    it('habit dose when the last bolus is older than 3 h with IOB <= 1, or only basal was recorded', async () => {
      await records.addDose(bolus(NOW - 3.1 * HOUR, 2), NOW)
      await records.addDose({ ...bolus(NOW - HOUR, 20), insulinId: 'glargineU300', role: 'basal' }, NOW)
      expect(bolusIob(records.history.doses.filter(d => d.insulinId === 'aspart'), INSULINS, NOW)).toBeLessThanOrEqual(1)
      trial.resetForm(NOW)
      expect(trial.form.units).toBe(6)
    })
    it('switching back from basal uses the same rule', async () => {
      await records.addDose(bolus(NOW - HOUR), NOW)
      trial.setInsulin('glargineU300')
      trial.setInsulin('aspart')
      expect(trial.form.units).toBe(0)
    })
    it('after confirming a bolus the next form starts at 0 units, even if the reload fails', async () => {
      trial.form = { ...trial.form, bg: 7, units: 6, carbs: 60 }
      vi.spyOn(records, 'loadRecent').mockRejectedValueOnce(new Error('reload'))
      await trial.confirm(NOW)
      expect(trial.form.units).toBe(0)
      expect(records.doses.map(d => d.units)).toEqual([6])
    })
    it('refreshPrefill updates an untouched form after history loads, never a touched one', async () => {
      trial.resetForm(NOW)
      expect(trial.form.units).toBe(6)
      await useRepository().saveDose({ ...bolus(NOW - HOUR), id: 'x' })
      await records.loadRecent(NOW)
      trial.refreshPrefill(NOW)
      expect(trial.form.units).toBe(0)
      await useRepository().deleteDose('x')
      await records.loadRecent(NOW)
      trial.form = { ...trial.form, units: 3 }
      trial.refreshPrefill(NOW)
      expect(trial.form.units).toBe(3)
    })
  })

  describe('FR-I2 stale glucose', () => {
    it('tick resets a glucose entered more than 15 min ago', () => {
      trial.setBg(7, NOW)
      trial.form = { ...trial.form, carbs: 40 }
      expect(trial.tick(NOW + 15 * MIN)).toBe(false)
      expect(trial.form.bg).toBe(7)
      expect(trial.tick(NOW + 15 * MIN + 1000)).toBe(true)
      expect(trial.form.bg).toBeUndefined()
      expect(trial.form.carbs).toBeUndefined()
      expect(trial.now).toBe(NOW + 15 * MIN + 1000)
      expect(trial.tick(NOW + 40 * MIN)).toBe(false)
    })
    it('editing the glucose restarts the clock; clearing it stops it', () => {
      trial.setBg(7, NOW)
      trial.setBg(7.4, NOW + 10 * MIN)
      expect(trial.tick(NOW + 20 * MIN)).toBe(false)
      expect(trial.form.bg).toBe(7.4)
      trial.setBg(undefined, NOW + 21 * MIN)
      expect(trial.tick(NOW + 60 * MIN)).toBe(false)
    })
    it('a glucose set without setBg starts its clock at the next tick', () => {
      trial.form = { ...trial.form, bg: 7 }
      expect(trial.tick(NOW + MIN)).toBe(false)
      expect(trial.tick(NOW + 16 * MIN)).toBe(false)
      expect(trial.tick(NOW + 16 * MIN + 1000)).toBe(true)
    })
  })

  describe('FR-I3 suggested meal and M10 last bolus', () => {
    it('applySuggestedCarbs records a single 按建议 item with 180 min absorption', async () => {
      const rice = BUILTIN_FOODS.find(f => f.id === 'rice')!
      trial.mealItems = [{ food: rice, portions: 0 }]
      trial.form = { ...trial.form, bg: 7, units: 6, absorptionMin: 120 }
      trial.applySuggestedCarbs(45)
      expect(trial.mealItems).toHaveLength(0)
      expect(trial.effectiveForm).toMatchObject({ carbs: 45, absorptionMin: 180 })
      await trial.confirm(NOW)
      const meal = (await useRepository().listMeals(0, Infinity))[0]!
      expect(meal).toMatchObject({ totalCarbs: 45, absorptionMin: 180, items: [{ name: '按建议', portions: 1, carbs: 45 }] })
    })
    it('a manually edited amount is recorded as 手动输入', async () => {
      trial.form = { ...trial.form, bg: 7, units: 6 }
      trial.applySuggestedCarbs(45)
      trial.form = { ...trial.form, carbs: 50 }
      await trial.confirm(NOW)
      expect((await useRepository().listMeals(0, Infinity))[0]!.items).toEqual([{ name: '手动输入', portions: 1, carbs: 50 }])
    })
    it('lastBolusHoursAgo: hours since the latest past bolus, undefined without one', async () => {
      expect(trial.lastBolusHoursAgo).toBeUndefined()
      await records.addDose({ time: NOW - 10 * HOUR, insulinId: 'glargineU300', units: 20, role: 'basal', source: 'manual' }, NOW)
      expect(trial.lastBolusHoursAgo).toBeUndefined()
      await records.addDose({ time: NOW - 5 * HOUR, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, NOW)
      await records.addDose({ time: NOW - 2 * HOUR, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, NOW)
      expect(trial.lastBolusHoursAgo).toBeCloseTo(2, 6)
    })
  })
  describe('exercise', () => {
    const effectOf = () => { const r = trial.result; if (r.status !== 'ok') throw new Error('expected ok'); return r.exerciseEffect }
    const jog = (offsetMin: 0 | 30 | 60 = 0, durationMin = 30) => ({ kind: 'jog' as const, durationMin, offsetMin })

    it('resetForm and confirm leave no exercise selected', async () => {
      trial.setExercise(jog())
      trial.resetForm(NOW)
      expect(trial.form.exercise).toBeUndefined()
      trial.setExercise(jog())
      trial.form = { ...trial.form, bg: 7, units: 0 }
      await trial.confirm(NOW)
      expect(trial.form.exercise).toBeUndefined()
    })

    it('setExercise never stores an invalid duration', () => {
      trial.setExercise(jog(0, NaN))
      expect(trial.form.exercise!.durationMin).toBe(30)
      trial.setExercise(jog(0, 45))
      trial.setExercise(jog(0, NaN))
      expect(trial.form.exercise!.durationMin).toBe(45)
      trial.setExercise(jog(0, 1))
      expect(trial.form.exercise!.durationMin).toBe(5)
      trial.setExercise(jog(0, 999))
      expect(trial.form.exercise!.durationMin).toBe(180)
      trial.setExercise(undefined)
      expect(trial.form.exercise).toBeUndefined()
      expect('exercise' in trial.form).toBe(false)
    })

    it('confirm saves the exercise at now + offset and links it to the trial', async () => {
      trial.form = { ...trial.form, bg: 7, units: 0 }
      trial.setExercise(jog(30, 30))
      const id = (await trial.confirm(NOW))!
      const repo = useRepository()
      const ex = (await repo.listExercises(0, Infinity))[0]!
      expect(ex).toMatchObject({ time: NOW + 30 * MIN, kind: 'jog', durationMin: 30, source: 'trial' })
      const t = (await repo.getTrial(id))!
      expect(t.exerciseId).toBe(ex.id)
      expect(t.form.exercise).toEqual({ kind: 'jog', durationMin: 30, offsetMin: 30 })
      expect(records.exercises).toHaveLength(1)
    })

    it('only bg + exercise can be confirmed', async () => {
      trial.form = { ...trial.form, bg: 7, units: 0 }
      trial.setExercise({ kind: 'walk', durationMin: 40, offsetMin: 0 })
      expect(trial.result.status).toBe('ok')
      const id = await trial.confirm(NOW)
      expect(id).toBeDefined()
      const repo = useRepository()
      expect(await repo.listDoses(0, Infinity)).toHaveLength(0)
      expect(await repo.listMeals(0, Infinity)).toHaveLength(0)
      expect(await repo.listExercises(0, Infinity)).toHaveLength(1)
      expect((await repo.getTrial(id!))!.exerciseId).toBeDefined()
      expect((await repo.getTrial(id!))!.review).toBeUndefined()
    })

    for (const offset of [0, 30, 60] as const) {
      it(`a confirmed planned exercise counts once in the next trial (start +${offset} min)`, async () => {
        trial.form = { ...trial.form, bg: 7, units: 0 }
        trial.setExercise(jog(offset))
        const before = effectOf()
        expect(before).toBeLessThan(0)
        await trial.confirm(NOW)
        expect(records.exercises.map(e => e.time)).toEqual([NOW + offset * MIN]) // 重新读取后仍在历史里
        trial.resetForm(NOW)
        trial.form = { ...trial.form, bg: 7, units: 0 }
        expect(effectOf()).toBeCloseTo(before, 2)
      })
    }

    it('deleteExercise reverts the prediction', async () => {
      // records.deleteExercise reloads with Date.now()：固定时钟，让记录留在 72 小时窗口内
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
      try {
        trial.form = { ...trial.form, bg: 7, units: 0 }
        trial.setExercise(jog())
        await trial.confirm(NOW)
        trial.resetForm(NOW)
        trial.form = { ...trial.form, bg: 7, units: 0 }
        expect(effectOf()).toBeLessThan(0)
        const id = records.exercises[0]!.id
        await trial.deleteExercise(id)
        expect(await useRepository().listExercises(0, Number.MAX_SAFE_INTEGER)).toEqual([])
        expect(records.exercises).toEqual([])
        expect(effectOf()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    })

    it('recentExercises, exerciseOverlap, exerciseNames', async () => {
      const at = (h: number, durationMin: number, kind: 'walk' | 'jog' = 'walk') =>
        ({ time: NOW + h * HOUR, kind, durationMin, source: 'manual' as const })
      await records.addExercise(at(-20, 30), NOW) // 20 小时前，不计
      await records.addExercise(at(-5, 30), NOW) // 4.5 小时前结束：不在 recent，但在 names
      await records.addExercise(at(-2, 60), NOW) // 1 小时前结束
      await records.addExercise(at(0.5, 30), NOW) // 还没开始
      expect(trial.recentExercises.map(e => e.time)).toEqual([NOW - 2 * HOUR, NOW + 0.5 * HOUR])
      expect(trial.exerciseNames).toEqual([
        `${formatHHmm(NOW - 5 * HOUR)} 走路 30 分钟`, `${formatHHmm(NOW - 2 * HOUR)} 走路 60 分钟`,
        `${formatHHmm(NOW + 0.5 * HOUR)} 走路 30 分钟`,
      ])
      trial.setExercise(jog(0, 30)) // [NOW, NOW+30)，与 [+30,+60) 首尾相接
      expect(trial.exerciseOverlap).toBeUndefined()
      expect(trial.exerciseNames[0]).toBe('这次慢跑 30 分钟')
      expect(trial.exerciseSpans.map(s => s.label)).toContain('慢跑')
      trial.setExercise(jog(30, 30)) // [+30,+60) 与已记录的重叠
      expect(trial.exerciseOverlap?.time).toBe(NOW + 0.5 * HOUR)
      trial.setExercise(jog(0, 60)) // [NOW,+60) 与 [+30,+60) 重叠
      expect(trial.exerciseOverlap?.time).toBe(NOW + 0.5 * HOUR)
      trial.setExercise(undefined)
      expect(trial.exerciseOverlap).toBeUndefined()
    })

    it('planExercise assembles names and the recent flag', async () => {
      expect(trial.planExercise).toEqual({ names: [], recent: false })
      await records.addExercise({ time: NOW - 10 * HOUR, kind: 'jog', durationMin: 30, source: 'manual' }, NOW)
      expect(trial.planExercise.recent).toBe(true)
      expect(trial.planExercise.names).toHaveLength(1)
    })

    it('planExercise.recent also counts ongoing and upcoming recorded exercises, not ones over 15 h ago', async () => {
      const add = (time: number) => records.addExercise({ time, kind: 'walk', durationMin: 30, source: 'manual' }, NOW)
      await add(NOW - 16 * HOUR) // 15.5 小时前结束
      expect(trial.planExercise.recent).toBe(false)
      await add(NOW - 10 * MIN) // 正在进行
      expect(trial.planExercise.recent).toBe(true)
      await records.deleteExercise(records.exercises.find(e => e.time === NOW - 10 * MIN)!.id)
      await records.loadRecent(NOW)
      expect(trial.planExercise.recent).toBe(false)
      await add(NOW + 40 * MIN) // 还没开始
      expect(trial.planExercise.recent).toBe(true)
    })

    it('profile exercise setting feeds the context', async () => {
      expect(trial.context?.exerciseScale).toBe(1)
      await useProfileStore().updateProfile({ exerciseLevel: 'high' })
      expect(trial.context?.exerciseScale).toBe(1.5)
    })

    it('applySuggestedCarbs can set the absorption and the meal time (snack eaten now)', () => {
      trial.form = { ...trial.form, mealOffsetMin: 30 }
      trial.applySuggestedCarbs(25, 60, 0)
      expect(trial.form).toMatchObject({ carbs: 25, absorptionMin: 60, mealOffsetMin: 0 })
      trial.form = { ...trial.form, mealOffsetMin: 15 }
      trial.applySuggestedCarbs(30)
      expect(trial.form).toMatchObject({ carbs: 30, absorptionMin: 180, mealOffsetMin: 15 })
    })

    it('snackApplied: suggested grams applied with an exercise and no dose; not for a meal the user chose', () => {
      trial.form = { ...trial.form, bg: 7, units: 0 }
      expect(trial.snackApplied).toBe(false)
      trial.setExercise(jog())
      trial.applySuggestedCarbs(25, 60, 0)
      expect(trial.snackApplied).toBe(true)
      trial.form = { ...trial.form, units: NaN } // 剂量清空按 0
      expect(trial.snackApplied).toBe(true)
      trial.setUnits(2)
      expect(trial.snackApplied).toBe(false)
      trial.setUnits(0)
      trial.form = { ...trial.form, carbs: 30 } // 自己改了克数
      expect(trial.snackApplied).toBe(false)
      trial.applySuggestedCarbs(25, 60, 0)
      trial.mealItems = [{ food: BUILTIN_FOODS.find(f => f.id === 'cola')!, portions: 1 }] // 改成自己选的食物
      expect(trial.snackApplied).toBe(false)
      trial.mealItems = []
      trial.setExercise(undefined)
      expect(trial.snackApplied).toBe(false)
    })

    it('applySuggestedCarbs and setUnits keep the exercise', () => {
      trial.setExercise(jog(30, 45))
      trial.applySuggestedCarbs(20)
      trial.setUnits(3)
      expect(trial.form.exercise).toEqual({ kind: 'jog', durationMin: 45, offsetMin: 30 })
    })
  })
})

it('页面开着时本机已全部清空，不得写入旧版本试算', async () => {
  trial.form = { ...trial.form, bg: 7, units: 6, carbs: 60 }
  await useRepository().clearLocalData('all')
  await expect(trial.confirm(NOW)).rejects.toThrow('重新打开')
  expect(await useRepository().listTrials()).toEqual([])
})

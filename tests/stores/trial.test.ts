import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import { useProfileStore } from '../../src/stores/profile'
import { useRecordsStore } from '../../src/stores/records'
import { useTrialStore } from '../../src/stores/trial'
import { BUILTIN_FOODS } from '../../src/data/foods'
import { freshRepo } from '../helpers'

// 2026-01-05 12:00 local (lunch slot -> habit lunch dose 6)
const NOW = new Date(2026, 0, 5, 12, 0).getTime()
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
})

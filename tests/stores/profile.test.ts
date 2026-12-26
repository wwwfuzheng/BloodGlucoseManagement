import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import { useProfileStore } from '../../src/stores/profile'
import { freshRepo } from '../helpers'
import type { SetupInput } from '../../src/stores/profile'

const input: SetupInput = {
  bolusInsulinId: 'aspart',
  basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
  bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
}
let store: ReturnType<typeof useProfileStore>

beforeEach(() => {
  setRepository(freshRepo())
  setActivePinia(createPinia())
  store = useProfileStore()
})

describe('profile store', () => {
  it('exerciseScale defaults to 1 and follows the setting', async () => {
    expect(store.exerciseScale).toBe(1)
    await store.completeSetup(input, 1000)
    expect(store.exerciseScale).toBe(1)
    await store.updateProfile({ exerciseLevel: 'high' })
    expect(store.exerciseScale).toBe(1.5)
    await store.updateProfile({ exerciseLevel: 'low' })
    expect(store.exerciseScale).toBe(0.5)
  })
  it('completeSetup estimates params and applies defaults', async () => {
    await store.completeSetup(input, 1000)
    expect(store.params).toMatchObject({ icr: 12.5, isf: 2.5, source: 'estimated' })
    expect(store.profile).toMatchObject({ maxBolus: 15, calibrationMode: true, reviewDelayMin: 180, backupIntervalDays: 7, stapleFoodIds: ['rice', 'mantou'], setupAt: 1000, disclaimerAcceptedAt: 1000 })
    expect(store.profile!.targets).toMatchObject({ target: 8.0, bandLow: 7.0, bandHigh: 9.0, safeLow: 5.0 })
    expect(store.targets.target).toBe(8.5) // calibration adds 0.5
    expect(store.isSetup).toBe(true)
    expect(store.staples.map(f => f.id)).toEqual(['rice', 'mantou'])
  })
  it('persists and reloads', async () => {
    await store.completeSetup(input, 1000)
    setActivePinia(createPinia())
    const again = useProfileStore()
    expect(again.isSetup).toBe(false)
    await again.load()
    expect(again.loaded).toBe(true)
    expect(again.isSetup).toBe(true)
    expect(again.params?.icr).toBe(12.5)
  })
  it('manual icr/isf are stored as manual', async () => {
    await store.completeSetup({ ...input, icr: 10, isf: 3 }, 1000)
    expect(store.params).toMatchObject({ icr: 10, isf: 3, source: 'manual' })
  })
  it('throws when params cannot be estimated', async () => {
    await expect(store.completeSetup({
      ...input, basalHabit: { ...input.basalHabit, unitsPerDose: 0 }, bolusHabit: { breakfast: 0, lunch: 0, dinner: 0 },
    }, 1000)).rejects.toThrow('无法估算系数，请填写习惯剂量或体重')
    expect(store.isSetup).toBe(false)
  })
  it('setParams keeps history', async () => {
    await store.completeSetup(input, 1000)
    await store.setParams({ icr: 11, isf: 2.8 }, 2000)
    expect(store.params).toMatchObject({ icr: 11, isf: 2.8, source: 'manual' })
    expect(store.profile!.currentParamVersionId).toBe(store.params!.id)
    expect(await useRepository().listParamVersions()).toHaveLength(2)
  })
  it('早餐系数随版本保存，恢复时三个系数都要对得上，重新设置后清掉', async () => {
    await store.completeSetup(input, 1000)
    await store.setParams({ icr: 12, isf: 2.5, icrBreakfast: 9 }, 2000)
    expect(store.params).toMatchObject({ icr: 12, isf: 2.5, icrBreakfast: 9, source: 'manual' })
    const old = store.params!
    setActivePinia(createPinia())
    store = useProfileStore()
    await store.load()
    expect(store.params!.icrBreakfast).toBe(9)

    await store.setParams({ icr: 11, isf: 2.5 }, 2500)
    for (const icrBreakfast of [8, undefined]) {
      await expect(store.setParams({ icr: 12, isf: 2.5, icrBreakfast }, 3000, { restoredFrom: old.id })).rejects.toThrow('原版本已改变')
    }
    await store.setParams({ icr: 12, isf: 2.5, icrBreakfast: 9 }, 3000, { restoredFrom: old.id })
    expect(store.params).toMatchObject({ icrBreakfast: 9, restoredFrom: old.id, source: 'manual' })

    await store.completeSetup(input, 4000)
    expect(store.params!.icrBreakfast).toBeUndefined()
  })
  it('早餐系数超出范围不保存', async () => {
    await store.completeSetup(input, 1000)
    await expect(store.setParams({ icr: 12, isf: 2.5, icrBreakfast: 1 }, 2000)).rejects.toThrow('早餐碳水系数应在 2–50 之间')
    expect(await useRepository().listParamVersions()).toHaveLength(1)
  })
  it('updateProfile persists a patch', async () => {
    await store.completeSetup(input, 1000)
    await store.updateProfile({ maxBolus: 12 })
    expect((await useRepository().getProfile())!.maxBolus).toBe(12)
  })
})

describe('profile store re-run setup', () => {
  it('preserves tuned settings and adds a param version', async () => {
    await store.completeSetup(input, 1000)
    await store.updateProfile({
      calibrationMode: false, targets: { target: 6, bandLow: 5, bandHigh: 7, hypo: 3.5, safeLow: 4.5, high: 11 },
      curveOverrides: { aspart: { type: 'exponential', tp: 70, td: 300 } }, stapleFoodIds: ['rice'],
      reviewDelayMin: 210, backupIntervalDays: 3, maxBolus: 12,
    })
    const before = { ...store.profile! }
    await store.completeSetup({ ...input, bolusInsulinId: 'lispro', penStep: 0.5, weightKg: 60 }, 5000)
    const p = store.profile!
    expect(p).toMatchObject({
      setupAt: 1000, disclaimerAcceptedAt: 1000, calibrationMode: false, targets: before.targets,
      curveOverrides: before.curveOverrides, stapleFoodIds: ['rice'], reviewDelayMin: 210, backupIntervalDays: 3,
      bolusInsulinId: 'lispro', penStep: 0.5, weightKg: 60,
    })
    expect((await useRepository().listParamVersions()).length).toBe(2)
    expect(p.currentParamVersionId).toBe(store.params!.id)
    expect(await useRepository().getProfile()).toMatchObject({ setupAt: 1000, stapleFoodIds: ['rice'] })
  })
})

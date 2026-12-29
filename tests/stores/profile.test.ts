import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import { useProfileStore } from '../../src/stores/profile'
import { freshRepo, DAWN, DAWN_HABIT } from '../helpers'
import { scaleDawn } from '../../src/engine/dawn'
import type { SetupInput } from '../../src/stores/profile'

const input: SetupInput = {
  bolusInsulinId: 'aspart',
  basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
  bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
}
let store: ReturnType<typeof useProfileStore>

beforeEach(() => {
  vi.restoreAllMocks()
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

describe('早上会升', () => {
  const NOW = 5000
  const dawnInput: SetupInput = { ...input, basalHabit: DAWN_HABIT, icr: 12, isf: 2.5 }
  /** 直接存一个带 DAWN 的版本并 load() */
  async function withDawn() {
    await store.completeSetup(dawnInput, 1000)
    const repo = useRepository()
    const v = await repo.addParamVersion({ createdAt: 2000, icr: 12, isf: 2.5, dawn: DAWN, source: 'calibrated' })
    await repo.saveProfile({ ...(await repo.getProfile())!, currentParamVersionId: v.id })
    await store.load()
    return { repo, id: v.id }
  }

  it('设置里改系数时原样带着', async () => {
    const { repo } = await withDawn()
    await store.setParams({ icr: 11, isf: 2.5, icrBreakfast: undefined, dawn: store.params!.dawn }, NOW)
    expect(store.params).toMatchObject({ icr: 11, dawn: DAWN, source: 'manual' })
    expect((await repo.getParamVersion(store.params!.id))!.dawn).toStrictEqual(DAWN)
  })

  it('不能在设置里改或加上', async () => {
    const { repo } = await withDawn()
    const params = { icr: 11, isf: 2.5, icrBreakfast: undefined }
    await expect(store.setParams({ ...params, dawn: scaleDawn(DAWN, 1.05) }, NOW)).rejects.toThrow('「早上会升」只能在专项校准里改')
    await expect(store.setParams({ ...params, icrBreakfast: 9, dawn: DAWN }, NOW)).rejects.toThrow('「早上会升」和早餐碳水系数不能同时用')
    expect(await repo.listParamVersions()).toHaveLength(2)

    await store.setParams({ ...params, dawn: undefined }, NOW) // 停用总是可以
    expect(store.params!.dawn).toBeUndefined()
    await expect(store.setParams({ ...params, dawn: DAWN }, NOW + 1)).rejects.toThrow('「早上会升」只能在专项校准里改')
    expect(await repo.listParamVersions()).toHaveLength(3)
  })

  it('恢复旧版本不带回「早上会升」，其他系数照旧恢复', async () => {
    const { id } = await withDawn()
    for (const dawn of [DAWN, undefined]) {
      await store.setParams({ icr: 11, isf: 2.5, icrBreakfast: undefined, dawn: undefined }, NOW)
      await store.setParams({ icr: 12, isf: 2.5, icrBreakfast: undefined, dawn }, NOW + 1, { restoredFrom: id })
      expect(store.params).toMatchObject({ icr: 12, isf: 2.5, restoredFrom: id, source: 'manual' })
      expect(store.params!.dawn).toBeUndefined()
    }
  })

  it('重新设置后没有', async () => {
    await withDawn()
    await store.completeSetup(dawnInput, NOW)
    expect(store.params!.dawn).toBeUndefined()
  })

  it('长效习惯改了就停用，旧的观察候选一起清掉', async () => {
    const { repo, id } = await withDawn()
    await repo.saveProfile({ ...(await repo.getProfile())!, candidate: {
      id: 'c', createdAt: 3000, baseVersionId: id, icr: 11, isf: 2.5, insulinId: 'aspart', contextKey: 'x', testIds: ['t'],
    } })
    await store.load()
    const basalHabit = { ...DAWN_HABIT, unitsPerDose: 8 }
    await store.updateProfile({ basalHabit }, NOW)
    expect(store.profile!.basalHabit).toEqual(basalHabit)
    expect(store.params).toMatchObject({ icr: 12, isf: 2.5, source: 'manual', createdAt: NOW })
    expect(store.params!.dawn).toBeUndefined()
    expect(store.params!.id).not.toBe(id)
    expect(store.profile!.currentParamVersionId).toBe(store.params!.id)
    expect(store.profile!.candidate).toBeUndefined()
    const stored = (await repo.getProfile())!
    expect(stored).toMatchObject({ basalHabit, currentParamVersionId: store.params!.id })
    expect(stored.candidate).toBeUndefined()
  })

  it('长效习惯没变、或改别的设置时不动版本', async () => {
    const { repo, id } = await withDawn()
    await store.updateProfile({ basalHabit: { ...DAWN_HABIT, times: [...DAWN_HABIT.times] } }, NOW)
    await store.updateProfile({ maxBolus: 12 }, NOW)
    expect(store.params).toMatchObject({ id, dawn: DAWN })
    expect((await repo.getProfile())!.currentParamVersionId).toBe(id)
    expect(await repo.listParamVersions()).toHaveLength(2)
  })

  it('新版本存不上时，习惯和版本都不变', async () => {
    const { repo, id } = await withDawn()
    vi.spyOn(repo, 'addParamVersion').mockRejectedValueOnce(new Error('disk'))
    await expect(store.updateProfile({ basalHabit: { ...DAWN_HABIT, unitsPerDose: 8 } }, NOW)).rejects.toThrow('disk')
    expect(await repo.getProfile()).toMatchObject({ basalHabit: DAWN_HABIT, currentParamVersionId: id })
    expect(store.profile!.basalHabit).toEqual(DAWN_HABIT)
    expect(store.params!.id).toBe(id)
  })
})

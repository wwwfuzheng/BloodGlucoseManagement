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
  it('completeSetup estimates params and applies defaults', async () => {
    await store.completeSetup(input, 1000)
    expect(store.params).toMatchObject({ icr: 12.5, isf: 2.5, source: 'estimated' })
    expect(store.profile).toMatchObject({ maxBolus: 15, calibrationMode: true, reviewDelayMin: 180, backupIntervalDays: 7, stapleFoodIds: ['rice', 'mantou'], setupAt: 1000, disclaimerAcceptedAt: 1000 })
    expect(store.targets.target).toBe(7.0)
    expect(store.profile!.targets.safeLow).toBe(5.0)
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
    await store.setParams(11, 2.8, 'manual', 2000)
    expect(store.params).toMatchObject({ icr: 11, isf: 2.8, source: 'manual' })
    expect(store.profile!.currentParamVersionId).toBe(store.params!.id)
    expect(await useRepository().listParamVersions()).toHaveLength(2)
  })
  it('updateProfile persists a patch', async () => {
    await store.completeSetup(input, 1000)
    await store.updateProfile({ maxBolus: 12 })
    expect((await useRepository().getProfile())!.maxBolus).toBe(12)
  })
})

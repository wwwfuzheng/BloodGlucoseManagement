import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository, useRepository } from '../../src/data/repo'
import { useRecordsStore } from '../../src/stores/records'
import { freshRepo } from '../helpers'

const HOUR = 3600_000
let records: ReturnType<typeof useRecordsStore>
const NOW = 100 * HOUR

beforeEach(async () => {
  setRepository(freshRepo())
  setActivePinia(createPinia())
  records = useRecordsStore()
  await records.loadRecent(NOW)
})

describe('records store', () => {
  it('rejects future times', async () => {
    await expect(records.addDose({ time: 10 * 60000, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, 0)).rejects.toThrow('时间不能晚于现在')
    await expect(records.addMeal({ time: NOW + 6 * 60000, items: [], totalCarbs: 0, absorptionMin: 180 }, NOW)).rejects.toThrow('时间不能晚于现在')
    await expect(records.addBg({ time: NOW + 6 * 60000, value: 6, source: 'manual' }, NOW)).rejects.toThrow('时间不能晚于现在')
    expect(records.doses).toHaveLength(0)
  })
  it('accepts up to now + 5 min', async () => {
    await records.addBg({ time: NOW + 5 * 60000, value: 6, source: 'manual' }, NOW)
    expect(records.bg).toHaveLength(1)
  })
  it('deleting a dose updates history immediately', async () => {
    await records.addDose({ time: NOW - HOUR, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, NOW)
    expect(records.history.doses).toHaveLength(1)
    expect(records.history.doses[0]).toEqual({ time: NOW - HOUR, insulinId: 'aspart', units: 4 })
    await records.deleteDose(records.doses[0]!.id)
    expect(records.history.doses).toHaveLength(0)
  })
  it('updating a dose changes history; future update rejected', async () => {
    await records.addDose({ time: NOW - HOUR, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, NOW)
    const d = records.doses[0]!
    await records.updateDose({ ...d, units: 6 }, NOW)
    expect(records.history.doses[0]!.units).toBe(6)
    await expect(records.updateDose({ ...d, time: NOW + HOUR }, NOW)).rejects.toThrow('时间不能晚于现在')
    expect(records.history.doses[0]!.units).toBe(6)
  })
  it('meals map to MealEvent and can be deleted', async () => {
    await records.addMeal({ time: NOW - HOUR, items: [], totalCarbs: 50, absorptionMin: 180 }, NOW)
    expect(records.history.meals).toEqual([{ time: NOW - HOUR, carbs: 50, absorptionMin: 180 }])
    await records.deleteMeal(records.meals[0]!.id)
    expect(records.history.meals).toHaveLength(0)
  })
  it('bg update and delete', async () => {
    await records.addBg({ time: NOW - HOUR, value: 6, source: 'manual' }, NOW)
    await records.updateBg({ ...records.bg[0]!, value: 8 }, NOW)
    expect(records.bg[0]!.value).toBe(8)
    await records.deleteBg(records.bg[0]!.id)
    expect(records.bg).toHaveLength(0)
  })
  it('loads records up to 60 minutes ahead (confirmed planned meals)', async () => {
    await records.addMeal({ time: NOW + 5 * 60000, items: [], totalCarbs: 40, absorptionMin: 180 }, NOW)
    expect(records.meals).toHaveLength(1)
    await useRepository().saveMeal({ id: 'm-future', time: NOW + 30 * 60000, items: [], totalCarbs: 50, absorptionMin: 180 })
    await useRepository().saveMeal({ id: 'm-far', time: NOW + 90 * 60000, items: [], totalCarbs: 50, absorptionMin: 180 })
    await records.loadRecent(NOW)
    expect(records.meals.map(m => m.id)).toContain('m-future')
    expect(records.meals.map(m => m.id)).not.toContain('m-far')
  })
  it('loads only the last 72 hours', async () => {
    await records.addDose({ time: NOW - 73 * HOUR, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, NOW)
    expect(records.doses).toHaveLength(0)
  })
})

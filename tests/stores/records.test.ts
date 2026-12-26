import { beforeEach, describe, expect, it, vi } from 'vitest'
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
  it('exercises: add, update, delete, and history', async () => {
    await records.addExercise({ time: NOW - HOUR, kind: 'walk', durationMin: 30, source: 'manual' }, NOW)
    expect(records.exercises).toHaveLength(1)
    expect(records.history.exercises).toEqual([{ time: NOW - HOUR, kind: 'walk', durationMin: 30 }])
    await records.updateExercise({ ...records.exercises[0]!, kind: 'jog', durationMin: 45 }, NOW)
    expect(records.history.exercises).toEqual([{ time: NOW - HOUR, kind: 'jog', durationMin: 45 }])
    await records.deleteExercise(records.exercises[0]!.id)
    expect(records.history.exercises).toEqual([])
  })
  it('exercise may start up to now + 60 min; duration 5–180', async () => {
    const e = { time: NOW, kind: 'walk' as const, durationMin: 30, source: 'manual' as const }
    await records.addExercise({ ...e, time: NOW + 60 * 60000 }, NOW)
    await expect(records.addExercise({ ...e, time: NOW + 61 * 60000 }, NOW)).rejects.toThrow('时间不能晚于现在')
    await expect(records.addExercise({ ...e, durationMin: 200 }, NOW)).rejects.toThrow('运动时长应在 5–180 分钟之间')
    await expect(records.addExercise({ ...e, durationMin: 4 }, NOW)).rejects.toThrow('运动时长应在 5–180 分钟之间')
    await expect(records.addExercise({ ...e, durationMin: NaN }, NOW)).rejects.toThrow()
    await expect(records.updateExercise({ ...records.exercises[0]!, durationMin: 4 }, NOW)).rejects.toThrow('运动时长应在 5–180 分钟之间')
    expect(records.exercises).toHaveLength(1)
  })
  it('loadRecent loads exercises in the same window', async () => {
    const repo = useRepository()
    const mk = (id: string, time: number) => ({ id, time, kind: 'walk' as const, durationMin: 30, source: 'manual' as const })
    await repo.saveExercise(mk('old', NOW - 73 * HOUR)); await repo.saveExercise(mk('in', NOW - HOUR)); await repo.saveExercise(mk('soon', NOW + 60 * 60000)); await repo.saveExercise(mk('late', NOW + 61 * 60000))
    await records.loadRecent(NOW)
    expect(records.exercises.map(e => e.id)).toEqual(['in', 'soon'])
  })
  it('rejects future times', async () => {
    await expect(records.addDose({ time: 10 * 60000, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, 0)).rejects.toThrow('时间不能晚于现在')
    await expect(records.addMeal({ time: NOW + 61 * 60000, items: [], totalCarbs: 0, absorptionMin: 180 }, NOW)).rejects.toThrow('时间不能晚于现在')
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
  it('rejects non-finite numbers with 数值无效', async () => {
    await expect(records.addDose({ time: NOW, insulinId: 'aspart', units: NaN, role: 'bolus', source: 'manual' }, NOW)).rejects.toThrow('数值无效')
    await expect(records.addMeal({ time: NOW, items: [], totalCarbs: NaN, absorptionMin: 180 }, NOW)).rejects.toThrow('数值无效')
    await expect(records.addMeal({ time: NOW, items: [], totalCarbs: 10, absorptionMin: Infinity }, NOW)).rejects.toThrow('数值无效')
    await expect(records.addMeal({ time: NOW, items: [{ name: 'x', portions: NaN, carbs: 5 }], totalCarbs: 5, absorptionMin: 180 }, NOW)).rejects.toThrow('数值无效')
    await expect(records.addMeal({ time: NOW, items: [{ name: 'x', portions: 1, carbs: NaN }], totalCarbs: 5, absorptionMin: 180 }, NOW)).rejects.toThrow('数值无效')
    await expect(records.addBg({ time: NOW, value: NaN, source: 'manual' }, NOW)).rejects.toThrow('数值无效')
    await records.addDose({ time: NOW - HOUR, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, NOW)
    await expect(records.updateDose({ ...records.doses[0]!, units: NaN }, NOW)).rejects.toThrow('数值无效')
    await records.addMeal({ time: NOW - HOUR, items: [], totalCarbs: 10, absorptionMin: 180 }, NOW)
    await expect(records.updateMeal({ ...records.meals[0]!, totalCarbs: NaN }, NOW)).rejects.toThrow('数值无效')
    await records.addBg({ time: NOW - HOUR, value: 6, source: 'manual' }, NOW)
    await expect(records.updateBg({ ...records.bg[0]!, value: NaN }, NOW)).rejects.toThrow('数值无效')
    expect(records.doses[0]!.units).toBe(4)
    expect(records.meals[0]!.totalCarbs).toBe(10)
    expect(records.bg[0]!.value).toBe(6)
  })
  it('meals may be planned up to now + 60 min; doses and bg keep 5 min', async () => {
    await records.addMeal({ time: NOW + 55 * 60000, items: [], totalCarbs: 30, absorptionMin: 180 }, NOW)
    expect(records.meals).toHaveLength(1)
    await expect(records.addMeal({ time: NOW + 61 * 60000, items: [], totalCarbs: 30, absorptionMin: 180 }, NOW)).rejects.toThrow('时间不能晚于现在')
    await expect(records.updateMeal({ ...records.meals[0]!, time: NOW + 90 * 60000 }, NOW)).rejects.toThrow('时间不能晚于现在')
    await expect(records.addDose({ time: NOW + 30 * 60000, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, NOW)).rejects.toThrow('时间不能晚于现在')
    await expect(records.addBg({ time: NOW + 30 * 60000, value: 6, source: 'manual' }, NOW)).rejects.toThrow('时间不能晚于现在')
  })
  it('delete reloads with the current clock, not a stale stored now', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await records.addBg({ time: NOW - HOUR, value: 6, source: 'manual' }, NOW)
      const id = records.bg[0]!.id
      // 时钟走到 80 小时之后：原记录已落出 72 小时窗口
      vi.setSystemTime(NOW + 80 * HOUR)
      await records.deleteBg(id)
      expect(records.lastNow).toBe(NOW + 80 * HOUR)
    } finally { vi.useRealTimers() }
  })
  it('a failed refresh after a save does not throw, so a retry cannot store a second copy', async () => {
    const repo = useRepository()
    const spy = vi.spyOn(repo, 'listBg').mockRejectedValue(new Error('read failed'))
    await expect(records.addBg({ time: NOW - HOUR, value: 6, source: 'manual' }, NOW)).resolves.toBeUndefined()
    expect(records.bg.map(b => b.value)).toEqual([6])
    const saved = records.bg[0]!
    await expect(records.updateBg({ ...saved, value: 7 }, NOW)).resolves.toBeUndefined()
    expect(records.bg.map(b => b.value)).toEqual([7])
    await expect(records.addDose({ time: NOW, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, NOW)).resolves.toBeUndefined()
    expect(records.doses).toHaveLength(1)
    await expect(records.deleteBg(saved.id)).resolves.toBeUndefined()
    expect(records.bg).toEqual([])
    spy.mockRestore()
    expect(await repo.listBg(0, NOW + HOUR)).toEqual([])
    expect(await repo.listDoses(0, NOW + HOUR)).toHaveLength(1)
  })
  it('only the latest loadRecent result is applied', async () => {
    const repo = useRepository()
    const realList = repo.listBg.bind(repo)
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    let calls = 0
    vi.spyOn(repo, 'listBg').mockImplementation(async (from, to) => {
      const n = ++calls
      const rows = await realList(from, to)
      if (n === 1) { await gate; return [] } // 旧请求：慢，且返回旧(空)数据
      return rows
    })
    await repo.saveBg({ id: 'b1', time: NOW - HOUR, value: 6, source: 'manual' })
    const first = records.loadRecent(NOW)
    const second = records.loadRecent(NOW)
    await second
    release()
    await first
    expect(records.bg.map(b => b.id)).toEqual(['b1'])
    vi.restoreAllMocks()
  })
  it('rejects out-of-range values with the engine messages', async () => {
    const dose = (units: number) => ({ time: NOW, insulinId: 'aspart' as const, units, role: 'bolus' as const, source: 'manual' as const })
    for (const u of [0, -1, 51]) await expect(records.addDose(dose(u), NOW)).rejects.toThrow('剂量应在 0–50 单位之间')
    await records.addDose(dose(50), NOW)
    await expect(records.updateDose({ ...records.doses[0]!, units: -1 }, NOW)).rejects.toThrow('剂量应在 0–50 单位之间')
    const meal = (totalCarbs: number, carbs = 5) => ({ time: NOW, items: [{ name: 'x', portions: 1, carbs }], totalCarbs, absorptionMin: 180 })
    for (const c of [-5, 301]) await expect(records.addMeal(meal(c), NOW)).rejects.toThrow('碳水应在 0–300 克之间')
    await expect(records.addMeal(meal(5, -1), NOW)).rejects.toThrow('数值无效')
    await expect(records.addMeal({ ...meal(5), items: [{ name: 'x', portions: -1, carbs: 5 }] }, NOW)).rejects.toThrow('数值无效')
    await records.addMeal(meal(300), NOW)
    await expect(records.updateMeal({ ...records.meals[0]!, totalCarbs: 301 }, NOW)).rejects.toThrow('碳水应在 0–300 克之间')
    for (const v of [1.0, 34]) await expect(records.addBg({ time: NOW, value: v, source: 'manual' }, NOW)).rejects.toThrow('血糖应在 1.1–33.3 之间')
    await records.addBg({ time: NOW, value: 1.1, source: 'manual' }, NOW)
    await expect(records.updateBg({ ...records.bg[0]!, value: 33.4 }, NOW)).rejects.toThrow('血糖应在 1.1–33.3 之间')
  })

  describe('logTreatment (low-glucose sheet: what was eaten + the current glucose)', () => {
    const meal = { time: NOW - 60000, items: [{ name: '可乐', portions: 1, carbs: 35 }], totalCarbs: 35, absorptionMin: 60 }
    const bg = { time: NOW, value: 3.4, trend: 'flat' as const, source: 'manual' as const }

    it('saves the meal and the reading together and keeps them in local state', async () => {
      await records.logTreatment(meal, bg, NOW)
      const repo = useRepository()
      expect(await repo.listMeals(0, Infinity)).toEqual([expect.objectContaining(meal)])
      expect(await repo.listBg(0, Infinity)).toEqual([expect.objectContaining(bg)])
      expect(records.meals).toHaveLength(1)
      expect(records.bg).toHaveLength(1)
    })

    it('marks the meal as taken for a low, through the history, a reload and an edit; other meals are not marked', async () => {
      await records.logTreatment(meal, bg, NOW)
      await records.addMeal({ ...meal, time: NOW - 2 * HOUR }, NOW)
      const marks = () => records.history.meals.map(m => m.forLow)
      expect(marks()).toEqual([undefined, true])
      const { id: _, ...saved } = records.meals[1]!
      expect(saved).toEqual({ ...meal, forLow: true })
      await records.loadRecent(NOW)
      expect(marks()).toEqual([undefined, true])
      await records.updateMeal({ ...records.meals[1]!, totalCarbs: 20 }, NOW)
      expect(records.history.meals[1]).toMatchObject({ carbs: 20, forLow: true })
    })

    it('a reload failure after saving does not throw, so the sheet is not retried into a duplicate meal', async () => {
      vi.spyOn(records, 'loadRecent').mockRejectedValueOnce(new Error('reload'))
      await expect(records.logTreatment(meal, bg, NOW)).resolves.toBeUndefined()
      expect(await useRepository().listMeals(0, Infinity)).toHaveLength(1)
      expect(await useRepository().listBg(0, Infinity)).toHaveLength(1)
      expect(records.meals.map(m => m.totalCarbs)).toEqual([35]) // 刷新失败也已放进本地历史
      expect(records.bg.map(b => b.value)).toEqual([3.4])
      vi.restoreAllMocks()
    })

    it('a failure while saving stores nothing, so a retry stores exactly one meal and one reading', async () => {
      const repo = useRepository()
      vi.spyOn(repo, 'saveBg').mockRejectedValueOnce(new Error('disk'))
      await expect(records.logTreatment(meal, bg, NOW)).rejects.toThrow('disk')
      expect(await repo.listMeals(0, Infinity)).toHaveLength(0)
      expect(await repo.listBg(0, Infinity)).toHaveLength(0)
      await records.logTreatment({ ...meal, totalCarbs: 20, items: [{ name: '可乐', portions: 1, carbs: 20 }] }, bg, NOW)
      expect((await repo.listMeals(0, Infinity)).map(m => m.totalCarbs)).toEqual([20]) // 重试时的修改也保存下来
      expect(await repo.listBg(0, Infinity)).toHaveLength(1)
      vi.restoreAllMocks()
    })

    it('validates both before saving anything', async () => {
      await expect(records.logTreatment({ ...meal, totalCarbs: 301 }, bg, NOW)).rejects.toThrow('碳水应在 0–300 克之间')
      await expect(records.logTreatment(meal, { ...bg, value: 40 }, NOW)).rejects.toThrow('血糖应在 1.1–33.3 之间')
      await expect(records.logTreatment(meal, { ...bg, time: NOW + 6 * 60000 }, NOW)).rejects.toThrow('时间不能晚于现在')
      expect(await useRepository().listMeals(0, Infinity)).toHaveLength(0)
      expect(await useRepository().listBg(0, Infinity)).toHaveLength(0)
    })
  })

  it('M2 new records get ids without crypto.randomUUID (insecure contexts)', async () => {
    vi.stubGlobal('crypto', {})
    try {
      await records.addDose({ time: NOW - HOUR, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, NOW)
      await records.addMeal({ time: NOW - HOUR, items: [{ name: 'x', portions: 1, carbs: 30 }], totalCarbs: 30, absorptionMin: 180 }, NOW)
      await records.addBg({ time: NOW - HOUR, value: 6, source: 'manual' }, NOW)
    } finally { vi.unstubAllGlobals() }
    for (const id of [records.doses[0]!.id, records.meals[0]!.id, records.bg[0]!.id]) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    }
  })
})

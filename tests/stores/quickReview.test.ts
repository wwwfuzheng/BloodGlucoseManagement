import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setRepository, useRepository } from '../../src/data/repo'
import type { BgReading, TrialRecord } from '../../src/data/schema'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { confirmQuickReview, readQuickReview } from '../../src/stores/quickReview'
import { freshRepo } from '../helpers'

const at = (minutes: number) => new Date(2026, 11, 22, 7, minutes).getTime()
const trial: TrialRecord = {
  id: 'breakfast', createdAt: at(0), paramVersionId: 'v', targets: DEFAULT_TARGETS,
  form: { bg: 8, trend: 'flat', insulinId: 'aspart', units: 4, mealOffsetMin: 0, carbs: 45, absorptionMin: 180 },
  prediction: [{ t: at(0), bg: 8 }, { t: at(300), bg: 6 }], warnings: [], review: { dueAt: at(180) },
}
const reading: BgReading = { id: 'r', time: at(175), value: 7.1, source: 'manual' }
const read = () => readQuickReview(reading, at(190), 3.9)
beforeEach(async () => {
  setRepository(freshRepo())
  await useRepository().saveTrial(trial)
  await useRepository().saveBg(reading)
})

describe('记血糖后确认原计划', () => {
  it('当前读数低于匹配试算的原低血糖线，读取完整历史或最新设置失败时仍优先提醒', async () => {
    const repo = useRepository()
    const higher = { ...trial, targets: { ...trial.targets, hypo: 4.2 } }
    const low = { ...reading, value: 4.1 }
    await repo.saveTrial(higher)
    await repo.saveBg(low)
    vi.spyOn(repo, 'getProfile').mockRejectedValue(new Error('读取设置失败'))
    vi.spyOn(repo, 'listTrials').mockRejectedValue(new Error('读取历史失败'))
    const prompt = await readQuickReview(low, at(190), 3.9)
    expect(prompt).toMatchObject({ matches: [higher], low: true, lowReading: low })
    expect(prompt?.quick).toBeUndefined()
  })

  it('没有待办时按低血糖线严格判断，刚好在线上无需提醒', async () => {
    const repo = useRepository()
    await repo.saveTrial({ ...trial, review: undefined })
    expect(await readQuickReview({ ...reading, value: 3.9 }, at(190), 3.9)).toBeUndefined()
    expect(await readQuickReview({ ...reading, value: 3.8 }, at(190), 3.9)).toMatchObject({ low: true, matches: [] })
  })

  it('只认到期且相差不超过 5 分钟的手记，导入读数不参与，重复确认不改写结果', async () => {
    const repo = useRepository()
    await repo.putCgm([{ time: at(180), value: 3.2 }])
    expect(await readQuickReview(reading, at(179), 3.9)).toBeUndefined()
    const quick = (await read())!.quick!
    expect(quick).toEqual({ trial, reading })
    await confirmQuickReview(quick, at(190), 3.9)
    await expect(confirmQuickReview(quick, at(191), 3.9)).rejects.toThrow()
    expect(await repo.listBg(0, at(200))).toEqual([reading])
    expect((await repo.getTrial(trial.id))?.review).toMatchObject({
      filledAt: at(190), bgId: reading.id, measuredAt: reading.time, actualBg: reading.value,
    })
  })

  it('多条待办或读数已被另一条复盘使用时只提供详细复盘', async () => {
    const repo = useRepository()
    const other = { ...trial, id: 'other' }
    await repo.saveTrial(other)
    const both = await read()
    expect(both?.matches).toHaveLength(2)
    expect(both?.quick).toBeUndefined()
    await repo.saveTrial({ ...other, review: { dueAt: reading.time, actualBg: reading.value } })
    const used = await read()
    expect(used?.matches).toHaveLength(1)
    expect(used?.quick).toBeUndefined()
  })

  it('原试算没变，关联的进餐或打针记录变化也须详细核对', async () => {
    const repo = useRepository()
    const dose = { id: 'd', time: at(0), units: 4, insulinId: 'aspart', role: 'bolus', source: 'trial' } as const
    const meal = { id: 'm', time: at(0), totalCarbs: 45, absorptionMin: 180, items: [] }
    await repo.saveTrial({ ...trial, doseId: dose.id, mealId: meal.id })
    await repo.saveDose(dose)
    await repo.saveMeal(meal)
    const quick = (await read())!.quick!
    expect(quick).toBeDefined()
    await repo.saveMeal({ ...meal, totalCarbs: 65 })
    await expect(confirmQuickReview(quick, at(190), 3.9)).rejects.toThrow('记录有变化')
    await repo.saveMeal(meal)
    await repo.deleteDose(dose.id)
    await expect(confirmQuickReview(quick, at(190), 3.9)).rejects.toThrow('记录有变化')
    expect((await repo.getTrial(trial.id))?.review).toEqual(trial.review)
  })

  it.each([
    ['改实测', () => useRepository().saveBg({ ...reading, value: 8.1 })],
    ['删实测', () => useRepository().deleteBg(reading.id)],
    ['改计划', () => useRepository().saveTrial({ ...trial, form: { ...trial.form, units: 7 } })],
    ['清理待办', () => useRepository().saveTrial({ ...trial, review: undefined })],
    ['标记有变化', () => useRepository().saveTrial({ ...trial, review: { dueAt: at(180), change: 'meal' } })],
    ['期间加餐', () => useRepository().saveMeal({ id: 'm', time: at(60), totalCarbs: 15, absorptionMin: 120, items: [] })],
    ['出现低血糖', () => useRepository().saveBg({ ...reading, id: 'low', value: 3.4, time: at(70) })],
    ['多一条待办', () => useRepository().saveTrial({ ...trial, id: 'other' })],
    ['多一条读数', () => useRepository().saveBg({ ...reading, id: 'other', time: at(185) })],
  ] as const)('核对时%s，拒绝一键确认且不覆盖变更', async (_, change) => {
    const quick = (await read())!.quick!
    expect(quick).toBeDefined()
    await change()
    const repo = useRepository()
    const before = await repo.getTrial(trial.id)
    await expect(confirmQuickReview(quick, at(190), 3.9)).rejects.toThrow('记录有变化')
    expect(await repo.getTrial(trial.id)).toEqual(before)
  })

  it('开始写事务之前另一个页面刚刚提交的读数也能拦下确认', async () => {
    const quick = (await read())!.quick!
    const repo = useRepository()
    const transaction = repo.transaction.bind(repo)
    vi.spyOn(repo, 'transaction').mockImplementationOnce(async fn => {
      await repo.saveBg({ ...reading, id: 'other', time: at(181) })
      return transaction(fn)
    })
    await expect(confirmQuickReview(quick, at(190), 3.9)).rejects.toThrow('记录有变化')
    expect(await repo.getTrial(trial.id)).toEqual(trial)
  })

  it('写入失败后保留原待办和已记的血糖', async () => {
    const quick = (await read())!.quick!
    const repo = useRepository()
    const saveTrial = repo.saveTrial.bind(repo)
    vi.spyOn(repo, 'saveTrial').mockImplementationOnce(async updated => {
      await saveTrial(updated)
      throw new Error('写入失败')
    })
    await expect(confirmQuickReview(quick, at(190), 3.9)).rejects.toThrow('写入失败')
    expect(await repo.getTrial(trial.id)).toEqual(trial)
    expect(await repo.listBg(0, at(200))).toEqual([reading])
  })
})

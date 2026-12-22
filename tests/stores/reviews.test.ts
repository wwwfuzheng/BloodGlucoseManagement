import { describe, expect, it, vi } from 'vitest'
import { freshRepo } from '../helpers'
import { setRepository } from '../../src/data/repo'
import type { TrialRecord } from '../../src/data/schema'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { saveReview, readReviewRows, readReviews } from '../../src/stores/reviews'

const start = new Date(2026, 0, 2, 10).getTime()
const at = (min: number) => start + 60000 * min
const trial: TrialRecord = {
  id: 't', createdAt: start, form: { bg: 6, insulinId: 'aspart', units: 4, trend: 'flat', mealOffsetMin: 0, absorptionMin: 180 },
  paramVersionId: 'v', targets: DEFAULT_TARGETS, warnings: [], review: { dueAt: at(180) },
  prediction: [{ t: start, bg: 6 }, { t: at(300), bg: 11 }],
}
async function setup() {
  const repo = freshRepo()
  setRepository(repo)
  await repo.saveTrial(trial)
  return repo
}
const change = { id: 't', dueAt: at(180), text: '8', interfered: false }
const linked = { id: 'r', time: at(177), value: 8.1, source: 'manual' as const }
describe('复盘关联手记', () => {
  it('只关联一次，保留提前 3 分钟测到的时间，原预测保持不变', async () => {
    const repo = await setup()
    await repo.saveBg(linked)
    await saveReview({ ...change, reading: linked }, at(200))
    const rows = await readReviewRows(at(200))
    expect(rows[0]?.trial).toMatchObject({ prediction: trial.prediction, review: { bgId: 'r', measuredAt: at(177), actualBg: 8.1 } })
    expect(rows[0]?.points[0]?.predicted).toBeCloseTo(8.95)
    expect(await repo.listBg(0, Infinity)).toEqual([linked])
    await repo.deleteBg(linked.id)
    expect((await readReviewRows(at(201)))[0]!.quality).toBe('excluded')
  })
  it('核对期间改了实测值、挪了时间或超出匹配范围，拒绝关联', async () => {
    const repo = await setup()
    await repo.saveBg({ ...linked, value: 7.8 })
    await expect(saveReview({ ...change, reading: linked }, at(200))).rejects.toThrow()
    const early = { ...linked, time: at(171) }
    await repo.saveBg(early)
    await expect(saveReview({ ...change, reading: early }, at(200))).rejects.toThrow()
    expect((await repo.getTrial('t'))!.review!.actualBg).toBeUndefined()
  })
  it('支持只补某个时点，未来时间不写入，再补主点保留前一次输入', async () => {
    const repo = await setup()
    const extra = [{ time: at(60), value: 8.2 }]
    await expect(saveReview({ ...change, text: '', extra: [{ time: at(300), value: 9 }] }, at(190))).rejects.toThrow()
    await saveReview({ ...change, text: '', extra }, at(190))
    expect(await repo.listDueReviews(at(190))).toHaveLength(1)
    await saveReview({ ...change, extra }, at(200))
    expect(await repo.listBg(0, Infinity)).toHaveLength(2)
    const rows = await readReviewRows(at(200))
    expect(rows[0]?.points.map(x => x.value)).toEqual([8.2, 8])
    await saveReview({ ...change, completed: true, text: '', extra: [{ time: at(120), value: 9.4 }] }, at(250))
    expect((await readReviewRows(at(250)))[0]?.points.map(x => x.value)).toEqual([8.2, 9.4, 8])
  })
  it('同一分钟已记录的血糖只保留一份，冲突不覆盖，其他复盘不能冒用', async () => {
    const repo = await setup()
    await repo.saveBg({ ...linked, time: at(180), value: 8 })
    await expect(saveReview({ ...change, text: '6' }, at(200))).rejects.toThrow()
    await saveReview(change, at(200))
    expect(await repo.listBg(0, Infinity)).toHaveLength(1)
    await repo.saveTrial({ ...trial, id: 'second' })
    await expect(saveReview({ ...change, id:'second' }, at(200))).rejects.toThrow()
  })
  it('批量保存中途失败时不留下半条复盘', async () => {
    const repo = await setup()
    vi.spyOn(repo, 'saveTrial').mockRejectedValueOnce(new Error('fail'))
    await expect(saveReview({ ...change, extra: [{ time: at(60), value: 8.9 }] }, at(190))).rejects.toThrow()
    expect(await repo.listBg(0, Infinity)).toHaveLength(0)
  })
})

it.each([true, false])('未填主点或已清理的待办也要检查候选漏报，不会恢复待办或增加独立样本 %s', async pending => {
  const repo = await setup()
  await repo.saveTrial({ ...trial, review: pending ? trial.review : undefined, shadow: { candidateId: 'c', prediction: trial.prediction } })
  await repo.saveBg({ ...linked, time: at(47), value: 3.2 })
  const rows = await readReviewRows(at(120))
  expect(rows[0]).toMatchObject({ low: true, firstLowAt: at(47), quality: 'excluded' })
  expect((await repo.getTrial('t'))?.review).toEqual(pending ? trial.review : undefined)
})

it('只补记其他时点时也保存干扰原因，之后填主点默认保留', async () => {
  const repo = await setup()
  await saveReview({ ...change, text: '', interfered: true, change: 'dose', extra: [{ time: at(60), value: 7.2 }] }, at(190))
  expect((await repo.getTrial('t'))!.review).toMatchObject({ interfered: true, change: 'dose' })
  await saveReview(change, at(200))
  expect((await repo.getTrial('t'))!.review).toMatchObject({ interfered: true, change: 'dose' })
})

it('清掉待办仍保留试算计数，没有复盘时也取最近手记，绝不混入导入数据', async () => {
  const repo = await setup()
  await repo.saveTrial({ ...trial, review: undefined })
  const before = { ...linked, time: at(-23 * 24 * 60), value: 3.2 }
  await repo.saveBg(before)
  const data = await readReviews(at(300))
  expect(data.trials.map(t => t.id)).toEqual(['t'])
  expect(data.rows).toEqual([])
  expect(data.history.bg).toEqual([before])
})

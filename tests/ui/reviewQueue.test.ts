import { describe, expect, it } from 'vitest'
import type { BgReading, TrialRecord } from '../../src/data/schema'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { quickMatches } from '../../src/ui/reviewQueue'
import type { ReviewHistory } from '../../src/ui/reviewEvidence'

const at = (minute: number) => new Date(2026, 11, 23, 7, minute).getTime()
const trial: TrialRecord = {
  id: 't', createdAt: at(0), form: { bg: 7, insulinId: 'aspart', trend: 'flat', units: 3, mealOffsetMin: 0, absorptionMin: 180 },
  paramVersionId: 'pv', targets: DEFAULT_TARGETS, prediction: [{ t: at(0), bg: 7 }, { t: at(300), bg: 6 }],
  warnings: [], review: { dueAt: at(180) },
}
const reading: BgReading = { id: 'r', value: 7.1, time: at(183), source: 'manual' }
const history: ReviewHistory = { bg: [reading], meals: [], doses: [], exercises: [] }
const match = (trials = [trial], h = history) => quickMatches(trials, h, at(320), 4.2)
describe('快速复盘的唯一对应', () => {
  it('只给到期且有唯一读数的待办，不会修复或变更原记录', () => {
    expect(match().get('t')).toEqual(reading)
    expect(trial.review).toEqual({ dueAt: at(180) })
    expect(match([{ ...trial, review: undefined }]).size).toBe(0)
    expect(quickMatches([trial], { ...history, bg: [{ ...reading, time: at(177) }] }, at(178), 4.2).size).toBe(0)
  })
  it('冲突、重叠待办、已占用的旧版测量都交给详细核对', () => {
    expect(match([trial, { ...trial, id: 'overlap', review: { dueAt: at(185) } }]).size).toBe(0)
    expect(match([trial, { ...trial, id: 'done', review: { dueAt: reading.time, actualBg: 7.1 } }]).size).toBe(0)
    expect(match([trial], { ...history, bg: [reading, { ...reading, time: at(185), id: 'b' }] }).size).toBe(0)
  })
  it('按两条低血糖线中更高的一条检查，有变化或无预测也不展示快捷操作', () => {
    expect(match([trial], { ...history, bg: [{ ...reading, value: 4.1 }] }).size).toBe(0)
    expect(match([trial], { ...history, bg: [{ ...reading, id: 'low', time: at(100), value: 4.1 }, reading] }).size).toBe(0)
    expect(match([{ ...trial, review: { dueAt: at(180), change: 'meal' } }]).size).toBe(0)
    expect(match([{ ...trial, prediction: [] }]).size).toBe(0)
    const snack = { time: at(182), id: 'm', items: [], totalCarbs: 20, absorptionMin: 60 }
    expect(match([trial], { ...history, meals: [snack] }).size).toBe(0)
  })
})

it('匹配边界同一分钟还有另一条值时不提供快捷入口', () => {
  const other = { ...reading, id: 'other', time: at(185) + 1000, value: 8 }
  expect(match([trial], { ...history, bg: [{ ...reading, time: at(185) }, other] }).size).toBe(0)
})

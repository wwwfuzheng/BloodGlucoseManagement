import { describe, expect, it } from 'vitest'
import { buildOccasions, mealSlot, type Occasion, type Single } from '../../src/ui/occasions'
import type { BgReading, DoseRecord, ExerciseRecord, MealRecord, TrialRecord } from '../../src/data/schema'

const at = (h: number, m: number) => new Date(2026, 0, 5, h, m).getTime()
const NOW = at(20, 0)
const isBasal = (d: DoseRecord) => d.role === 'basal'
const dose = (id: string, time: number, role: 'bolus' | 'basal' = 'bolus'): DoseRecord =>
  ({ id, time, insulinId: role === 'basal' ? 'glargineU300' : 'aspart', units: 5, role, source: 'trial' })
const meal = (id: string, time: number): MealRecord =>
  ({ id, time, items: [{ name: '米饭', portions: 1, carbs: 25 }], totalCarbs: 25, absorptionMin: 180 })
const bg = (id: string, time: number, source: BgReading['source'] = 'trial'): BgReading => ({ id, time, value: 7.5, source })
const ex = (id: string, time: number): ExerciseRecord => ({ id, time, kind: 'jog', durationMin: 30, source: 'trial' })
const trial = (over: Partial<TrialRecord>): TrialRecord => ({
  id: 't1', createdAt: at(13, 9), prediction: [{ t: at(13, 9), bg: 7.5 }, { t: at(16, 9), bg: 8 }],
  warnings: [], ...over,
} as TrialRecord)

describe('buildOccasions', () => {
  it('按用餐时刻标餐次，卡片保留原试算时间', () => {
    const r = buildOccasions({
      exercises:[], doses:[], meals:[meal('m', at(11,5))], bgs:[],
      trials:[trial({createdAt:at(10,50),mealId:'m'})], now:NOW, isBasal,
    })
    expect(r[0]).toMatchObject({ slot:'午餐',time:at(10,50) })
  })
  it('a trial’s exercise joins its occasion', () => {
    const r = buildOccasions({
      exercises: [ex('e', at(13, 39))], doses: [dose('d', at(13, 9))], meals: [meal('m', at(13, 9))], bgs: [],
      trials: [trial({ doseId: 'd', mealId: 'm', exerciseId: 'e' })], now: NOW, isBasal,
    })
    expect(r).toHaveLength(1)
    expect((r[0] as Occasion).exercise?.id).toBe('e')
    expect((r[0] as Occasion).slot).toBe('午餐')
  })
  it('exercise-only occasion is labelled 运动', () => {
    const r = buildOccasions({
      exercises: [ex('e', at(18, 30))], doses: [], meals: [], bgs: [], trials: [trial({ createdAt: at(18, 30), exerciseId: 'e' })], now: NOW, isBasal,
    })
    expect(r).toHaveLength(1)
    expect((r[0] as Occasion).slot).toBe('运动')
  })
  it('manual exercise is a single', () => {
    const r = buildOccasions({
      exercises: [{ ...ex('e', at(18, 30)), source: 'manual' }], doses: [], meals: [], bgs: [], trials: [], now: NOW, isBasal,
    })
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ kind: 'single', type: 'exercise' })
  })
  it('groups a trial’s dose, meal and bg into one occasion', () => {
    const r = buildOccasions({
      exercises: [],
      doses: [dose('d', at(13, 9))], meals: [meal('m', at(13, 9))], bgs: [bg('b', at(13, 9))],
      trials: [trial({ doseId: 'd', mealId: 'm', bgId: 'b' })], now: NOW, isBasal,
    })
    expect(r).toHaveLength(1)
    const o = r[0] as Occasion
    expect(o.kind).toBe('occasion')
    expect(o.slot).toBe('午餐')
    expect(o.dose?.id).toBe('d'); expect(o.meal?.id).toBe('m'); expect(o.bg?.id).toBe('b')
  })
  it('a meal planned 30 min later stays in the same occasion', () => {
    const r = buildOccasions({
      exercises: [],
      doses: [], meals: [meal('m', at(13, 39))], bgs: [], trials: [trial({ mealId: 'm' })], now: NOW, isBasal,
    })
    expect(r).toHaveLength(1)
    expect((r[0] as Occasion).meal?.id).toBe('m')
  })
  it('missing linked record is simply omitted', () => {
    const r = buildOccasions({
      exercises: [],
      doses: [], meals: [meal('m', at(13, 9))], bgs: [], trials: [trial({ doseId: 'gone', mealId: 'm' })], now: NOW, isBasal,
    })
    const o = r[0] as Occasion
    expect(o.dose).toBeUndefined(); expect(o.meal?.id).toBe('m')
  })
  it('basal-only trial is labelled 长效', () => {
    const r = buildOccasions({
      exercises: [],
      doses: [dose('d', at(8, 0), 'basal')], meals: [], bgs: [], trials: [trial({ createdAt: at(8, 0), doseId: 'd' })], now: NOW, isBasal,
    })
    expect((r[0] as Occasion).slot).toBe('长效')
  })
  it('manual records stay single and review readings are folded into their occasion', () => {
    const due = at(16, 9)
    const r = buildOccasions({
      exercises: [],
      doses: [dose('d', at(13, 9)), { ...dose('dm', at(18, 0)), source: 'manual' }], meals: [], bgs: [bg('r', due, 'review'), bg('other', at(17, 0), 'review')],
      trials: [trial({ doseId: 'd', review: { dueAt: due, actualBg: 9 } })], now: NOW, isBasal,
    })
    const kinds = r.map(x => x.kind)
    expect(kinds.filter(k => k === 'occasion')).toHaveLength(1)
    const singles = r.filter((x): x is Single => x.kind === 'single')
    expect(singles.map(s => s.rec.id).sort()).toEqual(['dm', 'other'])
    const o = r.find((x): x is Occasion => x.kind === 'occasion')!
    expect(o.review?.actualBg).toBe(9)
    expect(o.review?.predicted).toBeCloseTo(8, 5)
    expect(r.map(x => x.time)).toEqual([...r.map(x => x.time)].sort((a, b) => b - a))
  })
  it('flags due when review time passed and no actual', () => {
    const r = buildOccasions({ exercises: [], doses: [dose('d', at(13, 9))], meals: [], bgs: [], trials: [trial({ doseId: 'd', review: { dueAt: at(16, 9) } })], now: NOW, isBasal })
    expect((r[0] as Occasion).review).toMatchObject({ due: true })
    const r2 = buildOccasions({ exercises: [], doses: [dose('d', at(13, 9))], meals: [], bgs: [], trials: [trial({ doseId: 'd', review: { dueAt: at(23, 0) } })], now: NOW, isBasal })
    expect((r2[0] as Occasion).review).toBeUndefined()
  })
})

describe('empty occasions', () => {
  it('drops an occasion whose linked records are all missing, and hides its review reading', () => {
    const due = at(16, 9)
    const r = buildOccasions({
      exercises: [],
      doses: [], meals: [], bgs: [bg('r', due, 'review')],
      trials: [trial({ doseId: 'x', mealId: 'y', bgId: 'z', review: { dueAt: due, actualBg: 9 } })], now: NOW, isBasal,
    })
    expect(r).toEqual([])
  })
})

describe('mealSlot', () => {
  it('bands', () => {
    expect(mealSlot(at(7, 30))).toBe('早餐')
    expect(mealSlot(at(12, 0))).toBe('午餐')
    expect(mealSlot(at(18, 0))).toBe('晚餐')
    expect(mealSlot(at(23, 0))).toBe('加餐')
    expect(mealSlot(at(3, 0))).toBe('加餐')
  })
})

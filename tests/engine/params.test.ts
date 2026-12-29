import { describe, it, expect } from 'vitest'
import type { BasalHabit } from '../../src/engine/types'
import { estimateParams, DEFAULT_TARGETS, effectiveTargets, habitDoseFor,
  isBreakfastTime, mealIcr, usesBreakfastIcr, paramsOf } from '../../src/engine/params'
import { DAWN } from '../helpers'

const basal: BasalHabit = { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 }

describe('params', () => {
  it('500/100 rule for rapid insulin', () => {
    expect(estimateParams({ bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, basalHabit: basal, bolusFamily: 'rapid' }))
      .toEqual({ tdd: 40, icr: 12.5, isf: 2.5, csf: 0.2, rule: '500/100' })
  })

  it('450/83 rule for regular insulin', () => {
    const e = estimateParams({ bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, basalHabit: basal, bolusFamily: 'regular' })!
    expect([e.icr, e.isf, e.rule]).toEqual([11.3, 2.1, '450/83'])
  })

  it('weight fallback and null', () => {
    const none = { breakfast: 0, lunch: 0, dinner: 0 }
    const zeroBasal: BasalHabit = { ...basal, unitsPerDose: 0 }
    const e = estimateParams({ bolusHabit: none, basalHabit: zeroBasal, weightKg: 60, bolusFamily: 'rapid' })!
    expect([e.tdd, e.icr, e.isf]).toEqual([33, 15.2, 3.0])
    expect(estimateParams({ bolusHabit: none, basalHabit: zeroBasal, bolusFamily: 'rapid' })).toBeNull()
  })

  it('calibration targets', () => {
    expect(effectiveTargets(DEFAULT_TARGETS, true)).toEqual({ target: 7.0, bandLow: 6.0, bandHigh: 8.5, hypo: 3.9, safeLow: 4.4, high: 10.0 })
    expect(effectiveTargets(DEFAULT_TARGETS, false)).toEqual(DEFAULT_TARGETS)
  })

  it('habitDoseFor by local time of day', () => {
    const h = { breakfast: 6, lunch: 7, dinner: 8 }
    const at = (hh: number, mm = 0) => new Date(2026, 11, 1, hh, mm).getTime()
    expect([at(7, 30), at(12), at(18), at(23)].map(t => habitDoseFor(t, h))).toEqual([6, 7, 8, 0])
  })
})

describe('breakfast carb ratio', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 1, h, m).getTime()
  const p = { icr: 12, isf: 2.5, icrBreakfast: 9 }

  it('breakfast time is local 04:00–10:59', () => {
    expect([at(3, 59), at(4), at(10, 59), at(11)].map(isBreakfastTime)).toEqual([false, true, true, false])
  })
  it('uses the breakfast ratio only for breakfast meals', () => {
    expect(mealIcr({ time: at(8), absorptionMin: 180 }, p)).toBe(9)
    expect(mealIcr({ time: at(11), absorptionMin: 180 }, p)).toBe(12)
    expect(mealIcr({ time: at(8), absorptionMin: 180 }, { icr: 12, isf: 2.5 })).toBe(12)
    expect(usesBreakfastIcr({ time: at(8), absorptionMin: 180 }, p)).toBe(true)
    expect(usesBreakfastIcr({ time: at(11), absorptionMin: 180 }, p)).toBe(false)
    expect(usesBreakfastIcr({ time: at(8), absorptionMin: 180 }, { icr: 12, isf: 2.5 })).toBe(false)
  })
  it('quick sugar at breakfast takes the larger ratio', () => {
    expect(mealIcr({ time: at(8), absorptionMin: 60 }, p)).toBe(12)
    expect(mealIcr({ time: at(8), absorptionMin: 60 }, { ...p, icrBreakfast: 15 })).toBe(15)
    expect(mealIcr({ time: at(12), absorptionMin: 60 }, { ...p, icrBreakfast: 15 })).toBe(12)
    expect(usesBreakfastIcr({ time: at(8), absorptionMin: 60 }, p)).toBe(false)
  })
  it('food taken for a low takes the larger ratio, however slowly it absorbs', () => {
    const honey = { time: at(8), absorptionMin: 120, forLow: true as const }
    expect(mealIcr(honey, p)).toBe(12)
    expect(mealIcr({ ...honey, absorptionMin: 180 }, p)).toBe(12)
    expect(mealIcr(honey, { ...p, icrBreakfast: 15 })).toBe(15)
    expect(mealIcr({ ...honey, time: at(12) }, { ...p, icrBreakfast: 15 })).toBe(12)
    expect(mealIcr(honey, { ...p, icrBreakfast: undefined })).toBe(12)
    expect(usesBreakfastIcr(honey, p)).toBe(false)
  })
  it('porridge (120 min) without the flag is still a breakfast', () => {
    expect(mealIcr({ time: at(8), absorptionMin: 120 }, p)).toBe(9)
  })
  it('paramsOf keeps only the coefficients and always has the breakfast and dawn keys', () => {
    expect(paramsOf({ ...p, id: 'x' } as typeof p)).toStrictEqual({ ...p, dawn: undefined })
    expect(paramsOf({ icr: 12, isf: 2.5 })).toStrictEqual({ icr: 12, isf: 2.5, icrBreakfast: undefined, dawn: undefined })
    expect(paramsOf({ icr: 12, isf: 2.5, dawn: DAWN }).dawn).toBe(DAWN)
  })
})

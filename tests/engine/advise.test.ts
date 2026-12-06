import { describe, it, expect } from 'vitest'
import { adviseCarbs, adviseDose } from '../../src/engine/advise'
import { DEFAULT_TARGETS, effectiveTargets } from '../../src/engine/params'
import { INSULINS } from '../../src/engine/insulins'
import type { PredictInput } from '../../src/engine/predict'
import type { Trend } from '../../src/engine/types'

const NOW = new Date(2026, 11, 10, 12).getTime()
const base = (bg: number, trend: Trend = 'flat'): PredictInput =>
  ({ now: NOW, bg, trend, params: { icr: 10, isf: 2.5 }, catalog: INSULINS, doses: [], meals: [] })
const asp = (u: number) => ({ time: NOW, insulinId: 'aspart' as const, units: u })
const T = DEFAULT_TARGETS

describe('adviseCarbs', () => {
  it('typical meal: 7.0, 6 U, medium meal', () => {
    expect(adviseCarbs(base(7), asp(6), { time: NOW, absorptionMin: 180 }, T)).toEqual({ kind: 'range', low: 55, high: 60, flags: ['peakHigh'] })
  })
  it('calibration targets shift the range up', () => {
    expect(adviseCarbs(base(7), asp(6), { time: NOW, absorptionMin: 180 }, effectiveTargets(T, true)))
      .toEqual({ kind: 'range', low: 60, high: 65, flags: ['peakHigh'] })
  })
  it('safety beats the band (ends ≤ 10)', () => {
    expect(adviseCarbs(base(5.5), asp(3), { time: NOW, absorptionMin: 270 }, T))
      .toEqual({ kind: 'range', low: 40, high: 40, flags: ['safetyRaisedLow', 'safetyOverBand'] })
  })
  it('slow meal + rapid insulin → timing problem, not a carb amount', () => {
    expect(adviseCarbs(base(5), asp(5), { time: NOW, absorptionMin: 270 }, T)).toEqual({ kind: 'none', reason: 'timingMismatch' })
  })
  it('dose too small to need food', () => {
    expect(adviseCarbs(base(15), asp(1), { time: NOW, absorptionMin: 180 }, T)).toEqual({ kind: 'range', low: 0, high: 0, flags: ['noCarbsNeeded'] })
  })
  it('large dose', () => {
    const a = adviseCarbs(base(7), asp(20), { time: NOW, absorptionMin: 180 }, T)
    expect(a).toMatchObject({ kind: 'range', low: 195, high: 200 })
    expect((a as any).flags).toEqual(expect.arrayContaining(['doseLarge', 'peakHigh']))
  })
  it('does not mutate base', () => {
    const b = base(7)
    adviseCarbs(b, asp(6), { time: NOW, absorptionMin: 180 }, T)
    expect(b.doses).toHaveLength(0); expect(b.meals).toHaveLength(0)
  })
})

describe('adviseDose', () => {
  it('dose advice for a 60 g medium meal at 9.0', () => {
    const meal = { time: NOW, carbs: 60, absorptionMin: 180 }
    expect(adviseDose(base(9), meal, { time: NOW, insulinId: 'aspart' }, T, 1, 15)).toEqual({ kind: 'range', low: 6, high: 7, flags: [] })
    expect(adviseDose(base(9), meal, { time: NOW, insulinId: 'aspart' }, T, 1, 6)).toEqual({ kind: 'range', low: 6, high: 7, flags: ['overMax'] })
  })
  it('dose advice lowered for a slow meal', () => {
    expect(adviseDose(base(6), { time: NOW, carbs: 50, absorptionMin: 270 }, { time: NOW, insulinId: 'aspart' }, T, 1, 15))
      .toEqual({ kind: 'range', low: 4, high: 4, flags: ['safetyLowered'] })
  })
  it('no dose when already falling low', () => {
    expect(adviseDose(base(4.5, 'downFast'), { time: NOW, carbs: 10, absorptionMin: 270 }, { time: NOW, insulinId: 'aspart' }, T, 1, 15))
      .toEqual({ kind: 'none', reason: 'hypoEvenAtZero' })
  })
})

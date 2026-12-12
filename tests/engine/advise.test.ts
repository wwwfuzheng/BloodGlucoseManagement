import { describe, it, expect } from 'vitest'
import { predict } from '../../src/engine/predict'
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
  it('allowHighEventual: the smallest safe amount instead of timingMismatch', () => {
    const a = adviseCarbs(base(5), asp(5), { time: NOW, absorptionMin: 270 }, T, { allowHighEventual: true })
    if (a.kind !== 'range') throw new Error('expected a range')
    expect(a.low).toBe(a.high)
    expect(a.flags).toEqual(expect.arrayContaining(['safetyRaisedLow', 'safetyOverBand']))
    const run = (carbs: number) => predict({ ...base(5), doses: [asp(5)], meals: [{ time: NOW, absorptionMin: 270, carbs }] })
    const floor = Math.min(T.safeLow, 5)
    expect(run(a.low).min.bg).toBeGreaterThanOrEqual(floor)
    expect(run(a.low - 5).min.bg).toBeLessThan(floor)
    // 不影响原来能给出范围的情况
    expect(adviseCarbs(base(7), asp(6), { time: NOW, absorptionMin: 180 }, T, { allowHighEventual: true }))
      .toEqual(adviseCarbs(base(7), asp(6), { time: NOW, absorptionMin: 180 }, T))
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

describe('safety floor and guards', () => {
  const med = { time: NOW, absorptionMin: 180 }
  const T5 = { ...DEFAULT_TARGETS, safeLow: 5.0 }
  const withCarbs = (b: PredictInput, d: ReturnType<typeof asp>, m: typeof med, c: number) =>
    predict({ ...b, doses: [...b.doses, d], meals: [...b.meals, { ...m, carbs: c }] })
  const check = (b: PredictInput, d: ReturnType<typeof asp>, m: typeof med, tg: typeof T5) => {
    const a = adviseCarbs(b, d, m, tg)
    expect(a).not.toMatchObject({ flags: expect.arrayContaining(['noCarbsNeeded']) })
    if (a.kind === 'range') {
      expect(withCarbs(b, d, m, a.low).min.bg).toBeGreaterThanOrEqual(Math.min(tg.safeLow, b.bg) - 1e-9)
    }
  }
  it('repro 1: ISF 6, BG 10.9, 1 U', () => {
    check({ ...base(10.9), params: { icr: 10, isf: 6 } }, asp(1), med, T5)
  })
  it('repro 2: ISF 8, BG 12.1', () => {
    check({ ...base(12.1), params: { icr: 10, isf: 8 } }, asp(1), med, T)
  })
  it('repro 3: carbs on board', () => {
    const b = { ...base(7), meals: [{ time: NOW - 10 * 60000, carbs: 60, absorptionMin: 270 }] }
    check(b, asp(6), med, T5)
  })
  it('starting below safeLow is not cannotAvoidHypo just because of t=0', () => {
    const b = base(4.6)
    const a = adviseCarbs(b, asp(4), med, T5)
    if (a.kind === 'range') expect(withCarbs(b, asp(4), med, a.low).min.bg).toBeGreaterThanOrEqual(4.6 - 1e-9)
    else expect(a.reason).toBe('timingMismatch')
  })
  it('penStep 0, NaN, -1 behave like 1; 0.5 gives multiples of 0.5', () => {
    const meal = { time: NOW, carbs: 60, absorptionMin: 180 }
    const d = { time: NOW, insulinId: 'aspart' as const }
    const ref = adviseDose(base(9), meal, d, T, 1, 15)
    for (const s of [0, NaN, -1]) expect(adviseDose(base(9), meal, d, T, s, 15)).toEqual(ref)
    const h = adviseDose(base(9), meal, d, T, 0.5, 15)
    expect(h.kind).toBe('range')
    if (h.kind === 'range') {
      expect(h.low * 2).toBeCloseTo(Math.round(h.low * 2), 9)
      expect(h.high * 2).toBeCloseTo(Math.round(h.high * 2), 9)
    }
  })
  it('no peakHigh when bg 12 falls with a small meal', () => {
    const a = adviseCarbs(base(12), asp(6), med, T)
    expect(a.kind).toBe('range')
    if (a.kind === 'range') expect(a.flags).not.toContain('peakHigh')
  })
})

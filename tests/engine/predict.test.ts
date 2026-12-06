import { describe, it, expect } from 'vitest'
import { predict } from '../../src/engine/predict'
import { INSULINS } from '../../src/engine/insulins'
import { iobFraction } from '../../src/engine/insulinCurve'
import { basalDeviationEffect } from '../../src/engine/basal'

const NOW = new Date(2026, 11, 10, 12).getTime()
const P = { icr: 10, isf: 2.5 }
const MIN = 60000
const base = { now: NOW, bg: 7, trend: 'flat' as const, params: P, catalog: INSULINS, doses: [], meals: [] }

describe('predict', () => {
  it('nothing happening → flat 7.0', () => {
    const p = predict(base)
    expect(p.points).toHaveLength(73); expect(p.horizonMin).toBe(300)
    p.points.forEach(x => expect(x.bg).toBeCloseTo(7, 9))
  })
  it('50 g medium meal now', () => {
    const p = predict({ ...base, meals: [{ time: NOW, carbs: 50, absorptionMin: 180 }] })
    expect(p.eventual).toBeCloseTo(19.5, 6)
    expect(p.points.find(x => x.t === NOW + 90 * MIN)!.bg).toBeCloseTo(13.25, 6)
  })
  it('2 U aspart now', () => {
    expect(predict({ ...base, doses: [{ time: NOW, insulinId: 'aspart', units: 2 }] }).eventual).toBeCloseTo(2.0, 6)
  })
  it('past dose only contributes its remaining insulin', () => {
    const p = predict({ ...base, doses: [{ time: NOW - 120 * MIN, insulinId: 'aspart', units: 4 }] })
    expect(p.eventual).toBeCloseTo(7 - 2.5 * 4 * iobFraction(INSULINS.aspart.model, 120), 6)
    expect(p.horizonMin).toBe(300)
  })
  it('regular insulin extends horizon and display', () => {
    const p = predict({ ...base, doses: [{ time: NOW, insulinId: 'regular', units: 2 }] })
    expect(p.horizonMin).toBe(420); expect(p.points).toHaveLength(97)
  })
  it('slow meal at +60 extends horizon to 330', () => {
    expect(predict({ ...base, meals: [{ time: NOW + 60 * MIN, carbs: 30, absorptionMin: 270 }] }).horizonMin).toBe(330)
  })
  it('momentum', () => {
    const p = predict({ ...base, trend: 'downFast' })
    expect(p.points.find(x => x.t === NOW + 30 * MIN)!.bg).toBeCloseTo(4.75, 6)
    expect(p.eventual).toBeCloseTo(4.75, 6)
  })
  it('missed basal shows up in the prediction', () => {
    const habit = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 }
    const doses = [-4, -3, -2, -1].map(d => ({ time: new Date(2026, 11, 10 + d, 8).getTime(), insulinId: 'glargineU300' as const, units: 20 }))
    const p = predict({ ...base, basal: { habit, doses } })
    expect(p.eventual).toBeCloseTo(7 + basalDeviationEffect(doses, habit, INSULINS, 2.5, NOW, NOW + 300 * MIN), 6)
  })
})

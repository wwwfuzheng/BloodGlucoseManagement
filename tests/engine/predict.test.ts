import { describe, it, expect } from 'vitest'
import { predict } from '../../src/engine/predict'
import { INSULINS } from '../../src/engine/insulins'
import { iobFraction } from '../../src/engine/insulinCurve'
import { absorbedFraction } from '../../src/engine/carbs'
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

describe('predict untilMin', () => {
  it('without untilMin nothing changes', () => {
    expect(predict({ ...base, untilMin: undefined })).toEqual(predict(base))
  })
  it('extends points to now + untilMin (rounded up to 5) without changing eventual/horizon', () => {
    const a = predict(base), b = predict({ ...base, untilMin: 601 })
    expect(b.points.at(-1)!.t).toBe(NOW + 605 * MIN)
    expect(b.horizonMin).toBe(a.horizonMin); expect(b.eventual).toBe(a.eventual)
    expect(b.points.slice(0, a.points.length)).toEqual(a.points)
  })
  it('a shorter untilMin keeps the normal length', () => {
    expect(predict({ ...base, untilMin: 100 }).points).toHaveLength(73)
  })
  it('exercise effect still applies past the old display span', () => {
    const ex = { events: [{ time: NOW + 400 * MIN, kind: 'jog' as const, durationMin: 30 }], scale: 1 }
    const basal = { habit: { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 },
      doses: [{ time: NOW - 4 * 3_600_000, insulinId: 'glargineU300' as const, units: 20 }] }
    const p = predict({ ...base, basal, exercise: ex, untilMin: 600 })
    const q = predict({ ...base, basal, untilMin: 600 })
    expect(p.points.at(-1)!.bg).toBeLessThan(q.points.at(-1)!.bg)
  })
})

describe('predict breakfast carb ratio', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 10, h, m).getTime()
  const params = { icr: 12, isf: 2.5, icrBreakfast: 9 }
  const eventual = (a: { now: number; mealAt: number }) => predict({
    ...base, now: a.now, bg: 8, params, meals: [{ time: a.mealAt, carbs: 45, absorptionMin: 180 }],
  }).eventual

  it('a breakfast meal raises glucose by the breakfast ratio', () => {
    expect(eventual({ now: at(8), mealAt: at(8) })).toBeCloseTo(20.5, 1)
    expect(eventual({ now: at(12), mealAt: at(12) })).toBeCloseTo(17.4, 1)
  })
  it('food taken for a low never overstates the recovery', () => {
    const recovery = (icrBreakfast: number | undefined, meal: object) => predict({
      ...base, now: at(7, 30), bg: 3.7, params: { icr: 12.5, isf: 2.5, icrBreakfast },
      doses: [{ time: at(6, 30), insulinId: 'aspart', units: 1 }],
      meals: [{ time: at(7, 30), carbs: 15, absorptionMin: 120, ...meal }],
    }).eventual
    expect(recovery(9, {})).toBeCloseTo(6, 1)
    expect(recovery(undefined, {})).toBeCloseTo(4.8, 1)
    expect(recovery(9, { forLow: true })).toBe(recovery(undefined, {}))
    expect(recovery(undefined, { forLow: true })).toBe(recovery(undefined, {}))
  })
  it('goes by the eating time, not the time of the trial', () => {
    expect(eventual({ now: at(10, 50), mealAt: at(11, 5) })).toBeCloseTo(17.4, 1)
  })
  it('the rest of a breakfast still counts with the breakfast ratio after 11', () => {
    const risen = eventual({ now: at(11, 30), mealAt: at(10, 30) }) - 8
    expect(risen).toBeCloseTo(2.5 / 9 * 45 * (1 - absorbedFraction(60, 180)), 3)
  })
})

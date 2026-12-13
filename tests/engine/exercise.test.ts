import { describe, it, expect } from 'vitest'
import { predict } from '../../src/engine/predict'
import { INSULINS } from '../../src/engine/insulins'
import { withAssumedBasal } from '../../src/engine/basal'
import { exerciseBoost } from '../../src/engine/exercise'
import type { ExerciseEvent, ExerciseKind, Prediction } from '../../src/engine/types'

const NOW = new Date(2026, 11, 10, 12).getTime(); const MIN = 60000
const habit = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 }
const base = { now: NOW, bg: 8, trend: 'flat' as const, params: { icr: 10, isf: 2.5 }, catalog: INSULINS,
  doses: [], meals: [], basal: { habit, doses: withAssumedBasal([], habit, NOW) } }
const at = (p: Prediction, m: number) => p.points.find(x => x.t === NOW + m * MIN)!.bg
// 有运动 − 没运动，在第 m 分钟的差
const diff = (ev: ExerciseEvent[], m: number, extra = {}, scale = 1) =>
  at(predict({ ...base, ...extra, exercise: { events: ev, scale } }), m) - at(predict({ ...base, ...extra }), m)
const ev = (kind: ExerciseKind, startMin: number, durationMin: number) => ({ time: NOW + startMin * MIN, kind, durationMin })
const bolus6 = { doses: [{ time: NOW, insulinId: 'aspart' as const, units: 6 }] }

describe('exercise', () => {
  it('boost during, after, capped and scaled', () => {
    expect(exerciseBoost([ev('jog', 0, 30)], 1, NOW + 10 * MIN)).toBeCloseTo(1.0, 9)
    expect(exerciseBoost([ev('walk', 0, 30)], 1, NOW + 10 * MIN)).toBeCloseTo(0.5, 9)
    expect(exerciseBoost([ev('jog', 0, 30)], 1, NOW - MIN)).toBe(0)
    expect(exerciseBoost([ev('jog', 0, 30)], 1, NOW + 30 * MIN)).toBeCloseTo(0.1, 9)
    expect(exerciseBoost([ev('jog', 0, 30)], 1, NOW + 630 * MIN)).toBeCloseTo(0.1 / Math.E, 9)
    expect(exerciseBoost([ev('walk', 0, 120)], 1, NOW + 120 * MIN)).toBeCloseTo(0.15, 9)   // 封顶 90 分钟
    expect(exerciseBoost([ev('jog', 0, 60), ev('jog', 0, 60)], 1.5, NOW + 10 * MIN)).toBe(2)  // 先乘系数再封顶
  })
  it('matches the reference table (spec §1)', () => {
    expect(diff([ev('jog', 0, 30)], 30)).toBeCloseTo(-1.04, 1); expect(diff([ev('jog', 0, 30)], 120)).toBeCloseTo(-1.33, 1); expect(diff([ev('jog', 0, 30)], 360)).toBeCloseTo(-1.92, 1)
    expect(diff([ev('walk', 0, 30)], 30)).toBeCloseTo(-0.52, 1); expect(diff([ev('walk', 0, 30)], 120)).toBeCloseTo(-0.67, 1); expect(diff([ev('walk', 0, 30)], 360)).toBeCloseTo(-0.96, 1)
    expect(diff([ev('jog', 30, 30)], 60, bolus6)).toBeCloseTo(-3.46, 1); expect(diff([ev('jog', 30, 30)], 120, bolus6)).toBeCloseTo(-4.16, 1); expect(diff([ev('jog', 30, 30)], 360, bolus6)).toBeCloseTo(-5.29, 1)
    expect(diff([ev('walk', 30, 30)], 60, bolus6)).toBeCloseTo(-1.73, 1); expect(diff([ev('walk', 30, 30)], 120, bolus6)).toBeCloseTo(-2.08, 1); expect(diff([ev('walk', 30, 30)], 360, bolus6)).toBeCloseTo(-2.65, 1)
    expect(diff([ev('walk', 30, 60)], 90, bolus6)).toBeCloseTo(-3.62, 1); expect(diff([ev('walk', 30, 60)], 180, bolus6)).toBeCloseTo(-4.50, 1); expect(diff([ev('walk', 30, 60)], 360, bolus6)).toBeCloseTo(-5.16, 1)
    expect(diff([ev('jog', 60, 45)], 105, bolus6)).toBeCloseTo(-5.63, 1); expect(diff([ev('jog', 60, 45)], 180, bolus6)).toBeCloseTo(-6.71, 1); expect(diff([ev('jog', 60, 45)], 360, bolus6)).toBeCloseTo(-7.72, 1)
  })
  it('mopping counts like walking; the elliptical sits between walking and jogging', () => {
    for (const t of [NOW + 10 * MIN, NOW + 30 * MIN, NOW + 200 * MIN]) {
      expect(exerciseBoost([ev('mop', 0, 30)], 1, t)).toBeCloseTo(exerciseBoost([ev('walk', 0, 30)], 1, t), 9)
    }
    expect(exerciseBoost([ev('elliptical', 0, 30)], 1, NOW + 10 * MIN)).toBeCloseTo(0.7, 9)
    expect(exerciseBoost([ev('elliptical', 0, 30)], 1, NOW + 30 * MIN)).toBeCloseTo(0.075, 9)
    const walk = diff([ev('walk', 30, 30)], 120, bolus6), jog = diff([ev('jog', 30, 30)], 120, bolus6)
    const ell = diff([ev('elliptical', 30, 30)], 120, bolus6)
    expect(ell).toBeLessThan(walk); expect(ell).toBeGreaterThan(jog)
  })
  it('scale 0.5 / 1.5', () => {
    expect(diff([ev('jog', 0, 30)], 120, {}, 0.5)).toBeCloseTo(-0.67, 1)
    expect(diff([ev('jog', 0, 30)], 120, {}, 1.5)).toBeCloseTo(-2.00, 1)
  })
  it('a past exercise only adds its tail', () => {
    expect(diff([ev('jog', -120, 60)], 120)).toBeCloseTo(-0.68, 1)
    expect(diff([ev('jog', -120, 60)], 360)).toBeCloseTo(-1.70, 1)
  })
  it('exerciseDelta and horizon', () => {
    expect(predict(base).exerciseDelta).toBeUndefined()
    expect(predict({ ...base, exercise: { events: [ev('jog', 0, 30)], scale: 1 } }).exerciseDelta).toBeCloseTo(-1.80, 1) // horizon 300
    expect(predict({ ...base, exercise: { events: [ev('jog', 0, 300)], scale: 1 } }).horizonMin).toBe(360)   // 结束 + 60
    expect(predict({ ...base, exercise: { events: [], scale: 1 } }).horizonMin).toBe(300)
  })
})

import { describe, it, expect } from 'vitest'
import { INSULINS } from '../../src/engine/insulins'
import {
  activity, iobFraction, durationMin, validateCurve, resolveCatalog, bolusIob, activitySeries,
} from '../../src/engine/insulinCurve'

const integrate = (f: (t: number) => number, a: number, b: number, h = 0.1) => {
  const n = Math.round((b - a) / h); let s = 0; for (let i = 0; i < n; i++) s += f(a + (i + 0.5) * h) * h; return s
}

describe('insulin curves', () => {
  for (const ins of Object.values(INSULINS)) {
    it(`${ins.id}: area 1, IOB 1→0 non-increasing and consistent, valid`, () => {
      const m = ins.model, end = durationMin(m)
      expect(integrate(t => activity(m, t), 0, end)).toBeCloseTo(1, 3)
      expect(iobFraction(m, 0)).toBe(1)
      expect(iobFraction(m, end)).toBeCloseTo(0, 6)
      for (let t = 5; t <= end; t += 5) expect(iobFraction(m, t)).toBeLessThanOrEqual(iobFraction(m, t - 5) + 1e-12)
      for (const t of [60, 120, 240]) expect(1 - iobFraction(m, t)).toBeCloseTo(integrate(x => activity(m, x), 0, t), 3)
      expect(validateCurve(m)).toBeNull()
    })
  }
  it('aspart reference values', () => {
    const m = INSULINS.aspart.model
    expect(iobFraction(m, 60)).toBeCloseTo(0.7640, 4)
    expect(iobFraction(m, 120)).toBeCloseTo(0.4106, 4)
    expect(activity(m, 75)).toBeGreaterThan(activity(m, 70))
    expect(activity(m, 75)).toBeGreaterThan(activity(m, 80))
  })
  it.each(['glargineU100', 'glargineU300', 'degludec'] as const)('%s daily doses sum to a flat steady state', id => {
    const m = INSULINS[id].model
    for (let t = 0; t < 1440; t += 5) {
      let s = 0; for (let k = 0; k < 5; k++) s += activity(m, t + k * 1440)
      expect(s).toBeCloseTo(1 / 1440, 9)
    }
  })
  it('validateCurve rejects bad shapes', () => {
    expect(validateCurve({ type: 'trapezoid', r: 180, p: 1080, e: 1260 })).not.toBeNull()
    expect(validateCurve({ type: 'trapezoid', r: 180, p: 1440, e: 1700 })).not.toBeNull()
    expect(validateCurve({ type: 'exponential', tp: 160, td: 300 })).not.toBeNull()
  })
  it('resolveCatalog applies overrides', () => {
    const c = resolveCatalog({ aspart: { type: 'exponential', tp: 70, td: 300 } })
    expect(c.aspart.model).toEqual({ type: 'exponential', tp: 70, td: 300 })
    expect(c.lispro).toEqual(INSULINS.lispro)
  })
  it('bolusIob counts only bolus insulins', () => {
    const now = 10_000_000
    const iob = bolusIob([
      { time: now - 120 * 60000, insulinId: 'aspart', units: 4 },
      { time: now - 60 * 60000, insulinId: 'glargineU300', units: 20 },
    ], INSULINS, now)
    expect(iob).toBeCloseTo(4 * 0.4106, 3)
  })
  it('activitySeries reports U/h split by role', () => {
    const t0 = 10_000_000
    const s = activitySeries([{ time: t0, insulinId: 'aspart', units: 6 }], INSULINS, t0, t0 + 300 * 60000, 75)
    expect(s[1].bolusUph).toBeCloseTo(6 * activity(INSULINS.aspart.model, 75) * 60, 9)
    expect(s[1].basalUph).toBe(0)
  })
})

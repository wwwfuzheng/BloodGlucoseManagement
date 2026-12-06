import { describe, it, expect } from 'vitest'
import type { BasalHabit } from '../../src/engine/types'
import { estimateParams, DEFAULT_TARGETS, effectiveTargets, habitDoseFor } from '../../src/engine/params'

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

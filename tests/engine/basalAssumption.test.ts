import { describe, it, expect } from 'vitest'
import { runTrial } from '../../src/engine/trial'
import type { TrialContext, TrialForm, TrialResult } from '../../src/engine/trial'
import { INSULINS } from '../../src/engine/insulins'
import { DEFAULT_TARGETS, effectiveTargets } from '../../src/engine/params'
import { localDateKey } from '../../src/engine/time'
import { basalDeviationEffect, withAssumedBasal } from '../../src/engine/basal'
import type { DoseEvent } from '../../src/engine/types'

// FR-C1/I7: an unlogged habit basal dose is assumed taken unless the user tapped 还没打 today
const DAY = 86_400_000
const at = (d: number, h: number, m = 0) => new Date(2026, 11, 10 + d, h, m).getTime()
const habit = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 }
const basal = (t: number): DoseEvent => ({ time: t, insulinId: 'glargineU300', units: 20 })
const pastDays = [-4, -3, -2, -1].map(d => basal(at(d, 8)))
const calib = effectiveTargets({ ...DEFAULT_TARGETS, safeLow: 5.0 }, true)

function ctx(now: number, doses: DoseEvent[], over: Partial<TrialContext> = {}): TrialContext {
  return {
    now, params: { icr: 12.5, isf: 2.5 }, catalog: INSULINS, targets: calib, basalHabit: habit,
    penStep: 1, maxBolus: 15, history: { doses, meals: [] }, ...over,
  }
}
const form: TrialForm = { bg: 7.2, trend: 'flat', insulinId: 'aspart', units: 6, carbs: 60, mealOffsetMin: 0, absorptionMin: 180 }
const ok = (r: TrialResult) => { if (r.status !== 'ok') throw new Error('expected ok, got ' + r.status); return r }
const advice = (r: ReturnType<typeof ok>) => ({
  carb: r.carbAdvice, dose: r.doseAdvice, warnings: r.warnings.map(w => w.code),
})

describe('basal assumption in runTrial', () => {
  const times: [string, number][] = [
    ['02:00', at(0, 2)], ['07:30', at(0, 7, 30)], ['08:15', at(0, 8, 15)], ['09:59', at(0, 9, 59)], ['14:00', at(0, 14)],
  ]
  it.each(times)('at %s an unlogged / never-logged basal behaves like the fully logged case', (_l, now) => {
    const full = [...pastDays, ...(at(0, 8) <= now ? [basal(at(0, 8))] : [])]
    const ref = ok(runTrial(form, ctx(now, full)))
    expect(Math.abs(ref.basalDeviation)).toBeLessThan(0.2)
    for (const doses of [pastDays, []]) {
      const r = ok(runTrial(form, ctx(now, doses)))
      expect(Math.abs(r.basalDeviation)).toBeLessThan(0.2)
      expect(advice(r)).toEqual(advice(ref))
      r.prediction.points.forEach((p, i) => expect(p.bg).toBeCloseTo(ref.prediction.points[i]!.bg, 6))
    }
  })

  it('a dose recorded at 09:00 is not double-counted with the 08:00 assumption', () => {
    const now = at(0, 14)
    const late = ok(runTrial(form, ctx(now, [...pastDays, basal(at(0, 9))])))
    const onTime = ok(runTrial(form, ctx(now, [...pastDays, basal(at(0, 8))])))
    // one hour late: slightly less basal than steady state, never a double dose
    expect(late.basalDeviation).toBeGreaterThan(onTime.basalDeviation - 0.2)
    expect(late.basalDeviation).toBeLessThan(1)
    const doubled = ok(runTrial(form, ctx(now, [...pastDays, basal(at(0, 8)), basal(at(0, 9))])))
    expect(doubled.basalDeviation).toBeLessThan(late.basalDeviation - 3)
  })

  it('after 还没打 today the missed dose raises the prediction', () => {
    const now = at(0, 10, 30)
    const dismissed = ok(runTrial(form, ctx(now, pastDays, { basalDismissedOn: localDateKey(now) })))
    expect(dismissed.basalDeviation).toBeGreaterThan(3)
    const otherDay = ok(runTrial(form, ctx(now, pastDays, { basalDismissedOn: localDateKey(now - DAY) })))
    expect(Math.abs(otherDay.basalDeviation)).toBeLessThan(0.2)
  })

  it('probe: BG 7.2 flat, 6 U + 60 g at 08:15 unlogged gives the same advice and PRED_LOW as logged', () => {
    const now = at(0, 8, 15)
    const logged = ok(runTrial(form, ctx(now, [...pastDays, basal(at(0, 8))])))
    expect(logged.warnings.map(w => w.code)).toContain('PRED_LOW')
    for (const doses of [pastDays, []]) {
      const r = ok(runTrial(form, ctx(now, doses)))
      expect(r.carbAdvice).toEqual(logged.carbAdvice)
      expect(r.doseAdvice).toEqual(logged.doseAdvice)
      expect(r.warnings.map(w => w.code)).toContain('PRED_LOW')
    }
  })

  it('a 还没打 from yesterday does not make yesterday\'s dose missed the next morning', () => {
    const now = at(0, 7)
    const logged = ok(runTrial(form, ctx(now, [...pastDays.slice(0, 3), basal(at(-1, 8))])))
    const r = ok(runTrial(form, ctx(now, pastDays.slice(0, 3), { basalDismissedOn: localDateKey(at(-1, 12)) })))
    expect(Math.abs(r.basalDeviation)).toBeLessThan(0.2)
    expect(advice(r)).toEqual(advice(logged))
  })

  it('a dose logged 5 h late (13:00) is not double-counted with an assumed 08:00', () => {
    const now = at(0, 14)
    const late = basal(at(0, 13))
    const doses = [...pastDays, late]
    const list = withAssumedBasal(doses, habit, now)
    expect(list.map(d => d.time)).not.toContain(at(0, 8))
    const r = ok(runTrial(form, ctx(now, doses)))
    // exactly the effect of the recorded doses, no extra assumed dose
    expect(r.basalDeviation).toBeCloseTo(
      basalDeviationEffect(doses, habit, INSULINS, 2.5, now, now + r.prediction.horizonMin * 60000), 9)
    expect(r.basalDeviation).toBeGreaterThan(-0.2) // late dose: a little less insulin, never a phantom extra dose
    expect(r.warnings.map(w => w.code)).not.toContain('PRED_HYPO')
  })
})

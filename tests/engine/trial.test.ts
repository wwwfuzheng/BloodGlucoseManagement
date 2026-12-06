import { describe, it, expect } from 'vitest'
import { runTrial } from '../../src/engine/trial'
import type { TrialForm, TrialContext } from '../../src/engine/trial'
import { INSULINS } from '../../src/engine/insulins'
import { DEFAULT_TARGETS } from '../../src/engine/params'

const NOW = new Date(2026, 11, 10, 12).getTime()
const form: TrialForm = { trend: 'flat', insulinId: 'aspart', units: 0, mealOffsetMin: 0, absorptionMin: 180 }
const ctx: TrialContext = {
  now: NOW, params: { icr: 10, isf: 2.5 }, catalog: INSULINS, targets: DEFAULT_TARGETS,
  basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
  setupAt: NOW - 3 * 86_400_000, penStep: 1, maxBolus: 15, history: { doses: [], meals: [] },
}

describe('runTrial', () => {
  it('needBg for blank or half-typed glucose', () => {
    expect(runTrial({ ...form, bg: undefined }, ctx)).toEqual({ status: 'needBg' })
    expect(runTrial({ ...form, bg: NaN }, ctx)).toEqual({ status: 'needBg' })
  })
  it('NaN carbs/units never leak into the result', () => {
    const r = runTrial({ ...form, bg: 7, units: NaN, carbs: NaN }, ctx)
    expect(r.status).toBe('ok')
    if (r.status === 'ok') { r.prediction.points.forEach(p => expect(Number.isFinite(p.bg)).toBe(true)); expect(r.carbAdvice).toBeUndefined() }
  })
  it('invalid and blocked', () => {
    expect(runTrial({ ...form, bg: 40 }, ctx).status).toBe('invalid')
    expect(runTrial({ ...form, bg: 3.5 }, ctx).status).toBe('blocked')
  })
  it('bolus trial returns both advices', () => {
    const r = runTrial({ ...form, bg: 7, units: 6, carbs: 60 }, ctx)
    expect(r.status === 'ok' && r.carbAdvice && r.doseAdvice).toBeTruthy()
  })
  it('basal trial gives no advice', () => {
    const r = runTrial({ ...form, bg: 7, insulinId: 'glargineU300', units: 20 }, ctx)
    expect(r.status === 'ok' && r.carbAdvice === undefined && r.doseAdvice === undefined).toBe(true)
  })
  it('iob excludes the planned dose', () => {
    const r = runTrial({ ...form, bg: 7, units: 6 }, { ...ctx, history: { doses: [{ time: ctx.now - 120 * 60000, insulinId: 'aspart', units: 4 }], meals: [] } })
    expect(r.status === 'ok' && r.iob).toBeCloseTo(4 * 0.4106, 3)
  })
  it('NaN absorptionMin with carbs falls back and stays finite', () => {
    const r = runTrial({ ...form, bg: 7, carbs: 60, absorptionMin: NaN }, ctx)
    expect(r.status).toBe('ok')
    if (r.status === 'ok') r.prediction.points.forEach(p => expect(Number.isFinite(p.bg)).toBe(true))
  })
  it('thresholds come from ctx.targets', () => {
    const doses = [0, 1, 2, 3, 4, 5].map(d => ({ time: new Date(2026, 11, 10 - d, 8).getTime(), insulinId: 'glargineU300' as const, units: 20 }))
    const c = { ...ctx, setupAt: NOW - 6 * 86_400_000, history: { doses, meals: [] } }
    const f = { ...form, bg: 6, units: 0.5 }
    const strict = runTrial(f, { ...c, targets: { ...DEFAULT_TARGETS, safeLow: 5.0 } })
    const dflt = runTrial(f, c)
    expect(strict.status).toBe('ok')
    expect(dflt.status).toBe('ok')
    if (strict.status === 'ok') expect(strict.warnings.map(w => w.code)).toContain('PRED_LOW')
    if (dflt.status === 'ok') expect(dflt.warnings.map(w => w.code)).not.toContain('PRED_LOW')
  })
  it('does not mutate ctx.history.doses', () => {
    const doses = [{ time: NOW - 60000, insulinId: 'aspart' as const, units: 2 }]
    const c = { ...ctx, history: { doses, meals: [] } }
    runTrial({ ...form, bg: 7, units: 3, carbs: 40 }, c)
    expect(c.history.doses).toHaveLength(1)
    expect(doses[0]).toEqual({ time: NOW - 60000, insulinId: 'aspart', units: 2 })
  })
})

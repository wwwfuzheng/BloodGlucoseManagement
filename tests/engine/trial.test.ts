import { describe, it, expect } from 'vitest'
import { runTrial, exerciseSnackFloor } from '../../src/engine/trial'
import type { TrialForm, TrialContext } from '../../src/engine/trial'
import { INSULINS } from '../../src/engine/insulins'
import { activitySeries, bolusIob } from '../../src/engine/insulinCurve'
import { withAssumedBasal } from '../../src/engine/basal'
import { adviseCarbs, adviseDose } from '../../src/engine/advise'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { formatHHmm } from '../../src/engine/time'

const MIN = 60000
const NOW = new Date(2026, 11, 10, 12).getTime()
const form: TrialForm = { trend: 'flat', insulinId: 'aspart', units: 0, mealOffsetMin: 0, absorptionMin: 180 }
const ctx: TrialContext = {
  now: NOW, params: { icr: 10, isf: 2.5 }, catalog: INSULINS, targets: DEFAULT_TARGETS,
  basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
  penStep: 1, maxBolus: 15, history: { doses: [], meals: [] },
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
    const c = { ...ctx, history: { doses, meals: [] } }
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

  const allFinite = (v: unknown): boolean => {
    if (typeof v === 'number') return Number.isFinite(v)
    if (Array.isArray(v)) return v.every(allFinite)
    if (v && typeof v === 'object') return Object.values(v).every(allFinite)
    return true
  }
  it('NaN / undefined mealOffsetMin behaves like 0 and stays finite', () => {
    const f = { ...form, bg: 7, units: 4, carbs: 60 }
    const ref = runTrial({ ...f, mealOffsetMin: 0 }, ctx)
    for (const bad of [NaN, undefined as unknown as 0]) {
      const r = runTrial({ ...f, mealOffsetMin: bad }, ctx)
      expect(r.status).toBe('ok')
      expect(allFinite(r)).toBe(true)
      expect(r).toEqual(ref)
    }
  })
  it('meal offset shifts prediction and carb advice', () => {
    const f = { ...form, bg: 7, units: 4, carbs: 60 }
    const a = runTrial({ ...f, mealOffsetMin: 0 }, ctx)
    const b = runTrial({ ...f, mealOffsetMin: 30 }, ctx)
    if (a.status !== 'ok' || b.status !== 'ok') throw new Error('expected ok')
    const at = (r: typeof a) => r.prediction.points.find(p => p.t === NOW + 30 * 60000)!.bg
    expect(at(b)).toBeLessThan(at(a))
    const base = {
      now: NOW, bg: 7, trend: 'flat' as const, params: ctx.params, catalog: INSULINS, doses: [], meals: [],
      basal: { habit: ctx.basalHabit, doses: withAssumedBasal([], ctx.basalHabit, NOW) },
    }
    const dose = { time: NOW, insulinId: 'aspart' as const, units: 4 }
    expect(b.carbAdvice).toEqual(adviseCarbs(base, dose, { time: NOW + 30 * 60000, absorptionMin: 180 }, ctx.targets))
    expect(a.carbAdvice).toEqual(adviseCarbs(base, dose, { time: NOW, absorptionMin: 180 }, ctx.targets))
  })
  it('planned basal dose is counted exactly once', () => {
    const r = runTrial({ ...form, bg: 7, insulinId: 'glargineU300', units: 20 }, ctx)
    if (r.status !== 'ok') throw new Error('expected ok')
    // the planned dose at 12:00 lies within 4 h of today's 08:00, so it replaces that assumption
    const expected = activitySeries(
      withAssumedBasal([{ time: NOW, insulinId: 'glargineU300', units: 20 }], ctx.basalHabit, NOW),
      INSULINS, NOW - 12 * 3_600_000, NOW + 12 * 3_600_000, 15)
    expect(r.insulinSeries).toEqual(expected)
    const without = runTrial({ ...form, bg: 7 }, ctx)
    if (without.status !== 'ok') throw new Error('expected ok')
    expect(r.basalDeviation).not.toBeCloseTo(without.basalDeviation, 3)
  })
  it('history roles are split: basal does not affect iob, bolus does', () => {
    const f = { ...form, bg: 7 }
    const mk = (id: 'aspart' | 'glargineU300') => ({ ...ctx, history: { doses: [{ time: NOW - 60 * 60000, insulinId: id, units: 5 }], meals: [] } })
    const none = runTrial(f, ctx)
    const basal = runTrial(f, mk('glargineU300'))
    const bolus = runTrial(f, mk('aspart'))
    if (none.status !== 'ok' || basal.status !== 'ok' || bolus.status !== 'ok') throw new Error('expected ok')
    expect(basal.iob).toBe(none.iob)
    expect(bolus.iob).toBeGreaterThan(0)
    expect(bolus.iob).toBeCloseTo(bolusIob(mk('aspart').history.doses, INSULINS, NOW), 6)
    expect(basal.basalDeviation).not.toBeCloseTo(none.basalDeviation, 3)
  })
  it('advisers do not see planned items; history is untouched', () => {
    const meals = [{ time: NOW - 3 * 3_600_000, carbs: 30, absorptionMin: 180 }]
    const c = { ...ctx, history: { doses: [], meals } }
    const r = runTrial({ ...form, bg: 7, units: 6, carbs: 60 }, c)
    if (r.status !== 'ok') throw new Error('expected ok')
    const base = {
      now: NOW, bg: 7, trend: 'flat' as const, params: c.params, catalog: INSULINS, doses: [], meals,
      basal: { habit: c.basalHabit, doses: withAssumedBasal([], c.basalHabit, NOW) },
    }
    const dose = { time: NOW, insulinId: 'aspart' as const, units: 6 }
    const meal = { time: NOW, carbs: 60, absorptionMin: 180 }
    expect(r.carbAdvice).toEqual(adviseCarbs(base, dose, { time: NOW, absorptionMin: 180 }, c.targets))
    expect(r.doseAdvice).toEqual(adviseDose(base, meal, { time: NOW, insulinId: 'aspart' }, c.targets, 1, 15))
    expect(c.history.meals).toHaveLength(1)
  })
  it('PRED_HYPO copy: first crossing time; prefix only for a bolus without food; unclamped model', () => {
    const noFood = runTrial({ ...form, bg: 7, units: 6 }, ctx)
    if (noFood.status !== 'ok') throw new Error('expected ok')
    const first = noFood.prediction.points.slice(1).find(p => p.bg < DEFAULT_TARGETS.hypo)!
    expect(first.t).toBeLessThan(noFood.prediction.min.t)
    expect(noFood.prediction.min.bg).toBeLessThan(2) // the model itself is not clamped
    expect(noFood.warnings.find(w => w.code === 'PRED_HYPO')!.message)
      .toBe(`如果不吃东西，预计 ${formatHHmm(first.t)} 起低于 3.9，之后会更低`)
    const withFood = runTrial({ ...form, bg: 7, units: 6, carbs: 20 }, ctx)
    if (withFood.status !== 'ok') throw new Error('expected ok')
    const msg = withFood.warnings.find(w => w.code === 'PRED_HYPO')!.message
    expect(msg.startsWith('预计 ')).toBe(true)
    const basal = runTrial({ ...form, bg: 4.0, insulinId: 'glargineU300', units: 20 }, ctx)
    if (basal.status !== 'ok') throw new Error('expected ok')
    expect(basal.warnings.every(w => !w.message.startsWith('如果不吃东西'))).toBe(true)
  })
  it('skips history doses with unknown insulin ids', () => {
    const c = { ...ctx, history: { doses: [{ time: NOW - 60000, insulinId: 'bogus' as never, units: 3 }], meals: [] } }
    expect(runTrial({ ...form, bg: 7 }, c).status).toBe('ok')
  })

  const jog30 = { kind: 'jog' as const, durationMin: 30, offsetMin: 0 as const }
  it('planned exercise lowers the prediction and reports its effect', () => {
    const r = runTrial({ ...form, bg: 8, exercise: jog30 }, ctx)
    expect(r.status === 'ok' && r.exerciseEffect).toBeCloseTo(-1.80, 1)
    const none = runTrial({ ...form, bg: 8 }, ctx)
    expect(none.status === 'ok' && none.exerciseEffect).toBe(0)
  })
  it('history exercise and scale are used', () => {
    const past = { time: NOW - 120 * MIN, kind: 'jog' as const, durationMin: 60 }
    const r = runTrial({ ...form, bg: 8 }, { ...ctx, history: { ...ctx.history, exercises: [past] } })
    expect(r.status === 'ok' && r.exerciseEffect).toBeCloseTo(-1.48, 1)
    const half = runTrial({ ...form, bg: 8, exercise: jog30 }, { ...ctx, exerciseScale: 0.5 })
    expect(half.status === 'ok' && half.exerciseEffect).toBeCloseTo(-0.90, 1)
  })
  it('offset moves the exercise start', () => {
    const a = runTrial({ ...form, bg: 8 }, ctx)
    const b = runTrial({ ...form, bg: 8, exercise: { ...jog30, offsetMin: 60 } }, ctx)
    expect(a.status === 'ok' && b.status === 'ok').toBe(true)
    if (a.status === 'ok' && b.status === 'ok') {
      a.prediction.points.filter(p => p.t <= NOW + 60 * MIN).forEach((p, i) => expect(b.prediction.points[i]!.bg).toBeCloseTo(p.bg, 6))
      const later = b.prediction.points.find(p => p.t === NOW + 180 * MIN)!
      const laterA = a.prediction.points.find(p => p.t === NOW + 180 * MIN)!
      expect(later.bg).toBeLessThan(laterA.bg)
    }
  })
  it('exerciseSnackFloor', () => {
    expect(exerciseSnackFloor(4.5)).toBe(15)
    expect(exerciseSnackFloor(5)).toBe(10)
    expect(exerciseSnackFloor(6.9)).toBe(10)
    expect(exerciseSnackFloor(7)).toBe(0)
  })
  it('exercise-only snack advice with the consensus floor', () => {
    const at = (bg: number) => runTrial({ ...form, bg, exercise: jog30 }, ctx)
    const a6 = at(6); expect(a6.status === 'ok' && a6.carbAdvice?.kind === 'range' && a6.carbAdvice.low).toBeGreaterThanOrEqual(10)
    const a45 = at(4.5); expect(a45.status === 'ok' && a45.carbAdvice?.kind === 'range' && a45.carbAdvice.low).toBeGreaterThanOrEqual(15)
    const a12 = at(12); expect(a12.status === 'ok' && a12.carbAdvice).toBeUndefined()
    for (const r of [a6, a45]) if (r.status === 'ok' && r.carbAdvice?.kind === 'range') {
      r.carbAdvice.flags.forEach(f => expect(['safetyRaisedLow', 'safetyOverBand']).toContain(f))
    }
  })
  it('no snack advice when a meal or a bolus is planned, or for basal', () => {
    const meal = runTrial({ ...form, bg: 6, exercise: jog30, carbs: 30 }, ctx)
    expect(meal.status === 'ok' && meal.carbAdvice).toBeUndefined()
    const bolus = runTrial({ ...form, bg: 6, exercise: jog30, units: 2 }, ctx)
    expect(bolus.status === 'ok' && bolus.carbAdvice?.kind === 'range' && bolus.carbAdvice.low !== undefined).toBe(true)
    const basal = runTrial({ ...form, bg: 6, exercise: jog30, insulinId: 'glargineU300', units: 20 }, ctx)
    expect(basal.status === 'ok' && basal.carbAdvice).toBeUndefined()
  })
  it('exercise warnings', () => {
    const codes = (bg: number, extra = {}) => { const r = runTrial({ ...form, bg, exercise: jog30, ...extra }, ctx); return r.status === 'ok' ? r.warnings.map(w => w.code) : [] }
    expect(codes(4.5)).toContain('EX_LOW_START'); expect(codes(6)).toContain('EX_SNACK'); expect(codes(16)).toContain('EX_KETONES')
    expect(codes(4.5, { carbs: 30 })).not.toContain('EX_LOW_START'); expect(codes(8)).toEqual(expect.not.arrayContaining(['EX_LOW_START', 'EX_SNACK', 'EX_KETONES']))
    expect(runTrial({ ...form, bg: 3.5, exercise: jog30 }, ctx)).toMatchObject({ status: 'blocked', warnings: [{ code: 'LOW_NOW' }] })
  })
  it('invalid exercise duration', () => {
    expect(runTrial({ ...form, bg: 8, exercise: { ...jog30, durationMin: 200 } }, ctx)).toEqual({ status: 'invalid', errors: ['运动时长应在 5–180 分钟之间'] })
  })
  it('a planned bolus with exercise gets a lower dose advice', () => {
    const a = runTrial({ ...form, bg: 9, carbs: 60 }, ctx)
    const b = runTrial({ ...form, bg: 9, carbs: 60, exercise: jog30 }, ctx)
    expect(a.status === 'ok' && b.status === 'ok').toBe(true)
    if (a.status === 'ok' && b.status === 'ok') {
      expect(a.doseAdvice?.kind).toBe('range'); expect(b.doseAdvice?.kind).toBe('range')
      if (a.doseAdvice?.kind === 'range' && b.doseAdvice?.kind === 'range') expect(b.doseAdvice.high).toBeLessThan(a.doseAdvice.high)
    }
  })
})

import { describe, it, expect } from 'vitest'
import { runTrial, exerciseSnackFloor, exerciseSnackCap } from '../../src/engine/trial'
import type { TrialForm, TrialContext, TrialResult } from '../../src/engine/trial'
import { INSULINS } from '../../src/engine/insulins'
import { activitySeries, bolusIob } from '../../src/engine/insulinCurve'
import { withAssumedBasal } from '../../src/engine/basal'
import { adviseCarbs, adviseDose } from '../../src/engine/advise'
import { APP_DEFAULT_TARGETS, DEFAULT_TARGETS } from '../../src/engine/params'
import { lowestPoint } from '../../src/engine/predict'
import { formatHHmm } from '../../src/engine/time'
import { DAWN, DAWN_HABIT } from '../helpers'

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
    expect(a12.status === 'ok' && a12.snackAbsorptionMin).toBeUndefined()
    for (const r of [a6, a45]) if (r.status === 'ok' && r.carbAdvice?.kind === 'range') {
      r.carbAdvice.flags.forEach(f => expect(['safetyRaisedLow', 'safetyOverBand']).toContain(f))
      expect(r.snackAbsorptionMin).toBe(60)
    }
  })

  describe('exercise-only snack is fast sugar eaten now', () => {
    type Kind = 'walk' | 'jog'
    const ex = (kind: Kind, durationMin: number, offsetMin: 0 | 30 | 60 = 0) => ({ kind, durationMin, offsetMin })
    // 5 单位门冬 + 50 克，30 分钟前
    const onBoard: TrialContext = {
      ...ctx,
      history: { doses: [{ time: NOW - 30 * MIN, insulinId: 'aspart', units: 5 }], meals: [{ time: NOW - 30 * MIN, carbs: 50, absorptionMin: 180 }] },
    }
    const mid = (low: number, high: number) => Math.min(high, Math.max(low, Math.round((low + high) / 2 / 5) * 5))
    const floorOf = (bg: number) => Math.min(DEFAULT_TARGETS.safeLow, bg)
    const ok = (r: ReturnType<typeof runTrial>) => { if (r.status !== 'ok') throw new Error(`expected ok, got ${r.status}`); return r }

    it('insulin on board, bg 7, jog 45 now: a snack advice that keeps the low away when eaten now as 60-min sugar', () => {
      const exercise = ex('jog', 45)
      const r = ok(runTrial({ ...form, bg: 7, exercise }, onBoard))
      expect(r.prediction.min.bg).toBeLessThan(DEFAULT_TARGETS.hypo)
      if (r.carbAdvice?.kind !== 'range') throw new Error('expected a range snack advice')
      expect(r.carbAdvice.low).toBeGreaterThan(0)
      expect(r.snackAbsorptionMin).toBe(60)
      for (const g of [r.carbAdvice.low, mid(r.carbAdvice.low, r.carbAdvice.high)]) {
        const after = ok(runTrial({ ...form, bg: 7, exercise, carbs: g, absorptionMin: 60 }, onBoard))
        expect(after.prediction.min.bg).toBeGreaterThanOrEqual(floorOf(7))
      }
    })

    it('ignores the form meal offset and absorption', () => {
      const exercise = ex('jog', 45)
      const a = ok(runTrial({ ...form, bg: 7, exercise }, onBoard))
      const b = ok(runTrial({ ...form, bg: 7, exercise, mealOffsetMin: 30, absorptionMin: 270 }, onBoard))
      expect(b.carbAdvice).toEqual(a.carbAdvice)
      expect(b.snackAbsorptionMin).toBe(60)
    })

    it('a predicted hypo always gets either a range snack advice or the cannot-avoid result; advice is always safe', () => {
      let ranges = 0
      for (const c of [ctx, onBoard]) for (const bg of [4.0, 4.5, 5.5, 7, 9, 12]) for (const kind of ['walk', 'jog'] as const)
        for (const d of [15, 45, 90, 180]) for (const off of [0, 30, 60] as const) {
          const exercise = ex(kind, d, off)
          const r = ok(runTrial({ ...form, bg, exercise }, c))
          const adv = r.carbAdvice
          const label = `${c === ctx ? 'basal' : 'onBoard'} bg ${bg} ${kind} ${d} +${off}`
          if (r.prediction.min.bg < DEFAULT_TARGETS.hypo) {
            expect(adv?.kind === 'none' || (adv?.kind === 'range' && adv.low > 0), label).toBe(true)
          }
          if (adv?.kind === 'none') {
            expect(adv.reason, label).toBe('cannotAvoidHypo')
            expect(r.snackAbsorptionMin, label).toBeUndefined()
          } else if (adv?.kind === 'range') {
            ranges++
            expect(adv.low, label).toBeGreaterThanOrEqual(exerciseSnackFloor(bg))
            expect(adv.high, label).toBeLessThanOrEqual(exerciseSnackCap(d))
            expect(r.snackAbsorptionMin, label).toBe(60)
            const after = ok(runTrial({ ...form, bg, exercise, carbs: mid(adv.low, adv.high), absorptionMin: 60 }, c))
            expect(after.prediction.min.bg, label).toBeGreaterThanOrEqual(floorOf(bg))
          }
        }
      expect(ranges).toBeGreaterThan(50)
    })

    it('exerciseSnackCap: about 30 g per 30 minutes, at least 30 g', () => {
      expect([5, 15, 30, 45, 47, 60, 90, 180].map(exerciseSnackCap)).toEqual([30, 30, 30, 45, 45, 60, 90, 180])
    })

    it('5 U + 50 g on board, bg 4.5, jog 45: the 120 g it would need is over the cap, so no grams (alert)', () => {
      const r = ok(runTrial({ ...form, bg: 4.5, exercise: ex('jog', 45) }, onBoard))
      expect(r.carbAdvice).toEqual({ kind: 'none', reason: 'cannotAvoidHypo' })
      expect(r.snackAbsorptionMin).toBeUndefined()
      expect(r.warnings.map(w => w.code)).toEqual(expect.not.arrayContaining(['EX_LOW_START', 'EX_SNACK']))
      // 不封顶时需要的量：60 分钟吸收、现在吃，120 克才不低于 min(安全下限, 当前血糖)
      const need = (g: number) => ok(runTrial({ ...form, bg: 4.5, exercise: ex('jog', 45), carbs: g, absorptionMin: 60 }, onBoard)).prediction.min.bg
      expect(need(45)).toBeLessThan(floorOf(4.5))
    })

    it('a needed amount above the cap gives the alert; at or below the cap gives a range', () => {
      // 走路 45 分钟要 50 克 > 45 → 提醒；走路 90 分钟同样的 50 克 ≤ 90 → 给克数
      const over = ok(runTrial({ ...form, bg: 4.5, exercise: ex('walk', 45) }, onBoard))
      expect(over.carbAdvice).toEqual({ kind: 'none', reason: 'cannotAvoidHypo' })
      const under = ok(runTrial({ ...form, bg: 4.5, exercise: ex('walk', 90) }, onBoard))
      if (under.carbAdvice?.kind !== 'range') throw new Error('expected a range')
      expect(under.carbAdvice.high).toBeLessThanOrEqual(90)
      expect(under.snackAbsorptionMin).toBe(60)
      // 慢跑 45 分钟要 25 克 ≤ 45 → 给克数
      const jog = ok(runTrial({ ...form, bg: 7, exercise: ex('jog', 45) }, onBoard))
      expect(jog.carbAdvice).toMatchObject({ kind: 'range', low: 25, high: 25 })
    })

    it('when no amount up to 300 g avoids the low: no gram advice', () => {
      // 刚打了一大针、血糖在快速下降：前几分钟就会掉下去，吃多少快糖都来不及
      const big: TrialContext = { ...ctx, history: { doses: [{ time: NOW - 60 * MIN, insulinId: 'aspart', units: 15 }], meals: [] } }
      const r = ok(runTrial({ ...form, bg: 4.2, trend: 'downFast', exercise: ex('jog', 60) }, big))
      expect(r.carbAdvice).toEqual({ kind: 'none', reason: 'cannotAvoidHypo' })
      expect(r.snackAbsorptionMin).toBeUndefined()
    })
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
    const codes = (bg: number, extra = {}, c = ctx) => { const r = runTrial({ ...form, bg, exercise: jog30, ...extra }, c); return r.status === 'ok' ? r.warnings.map(w => w.code) : [] }
    const basal = { insulinId: 'glargineU300' as const, units: 20 }
    expect(codes(4.5, basal)).toContain('EX_LOW_START'); expect(codes(6, basal)).toContain('EX_SNACK'); expect(codes(16)).toContain('EX_KETONES')
    expect(codes(4.5, { carbs: 30 })).not.toContain('EX_LOW_START'); expect(codes(8)).toEqual(expect.not.arrayContaining(['EX_LOW_START', 'EX_SNACK', 'EX_KETONES']))
    expect(runTrial({ ...form, bg: 3.5, exercise: jog30 }, ctx)).toMatchObject({ status: 'blocked', warnings: [{ code: 'LOW_NOW' }] })
  })
  it('exercise-only: the card gives the snack amount, so the generic snack tips are dropped (ketones stay)', () => {
    const codes = (bg: number, extra = {}, c = ctx) => { const r = runTrial({ ...form, bg, exercise: jog30, ...extra }, c); return r.status === 'ok' ? r.warnings.map(w => w.code) : [] }
    for (const bg of [4.0, 4.5, 5.0, 6, 6.9]) expect(codes(bg)).toEqual(expect.not.arrayContaining(['EX_LOW_START', 'EX_SNACK']))
    // 吃多少都避免不了时，计划卡片给的是"先吃 15 克快糖、复测"，也不再出现另一个克数
    const big: TrialContext = { ...ctx, history: { doses: [{ time: NOW - 60 * MIN, insulinId: 'aspart', units: 15 }], meals: [] } }
    const none = runTrial({ ...form, bg: 4.2, trend: 'downFast', exercise: { ...jog30, durationMin: 60 } }, big)
    expect(none.status === 'ok' && none.carbAdvice?.kind).toBe('none')
    expect(none.status === 'ok' && none.warnings.map(w => w.code)).toEqual(expect.not.arrayContaining(['EX_LOW_START', 'EX_SNACK']))
    expect(codes(16)).toContain('EX_KETONES')
  })
  it('invalid exercise duration', () => {
    expect(runTrial({ ...form, bg: 8, exercise: { ...jog30, durationMin: 200 } }, ctx)).toEqual({ status: 'invalid', errors: ['运动时长应在 5–180 分钟之间'] })
    for (const bad of [NaN, Infinity, undefined as unknown as number]) {
      expect(runTrial({ ...form, bg: 8, exercise: { ...jog30, durationMin: bad } }, ctx)).toEqual({ status: 'invalid', errors: ['运动时长应在 5–180 分钟之间'] })
    }
  })
  it('a planned bolus with exercise gets a lower dose advice', () => {
    const a = runTrial({ ...form, bg: 8, units: 4, carbs: 60 }, ctx)
    const b = runTrial({ ...form, bg: 8, units: 4, carbs: 60, exercise: jog30 }, ctx)
    if (a.status !== 'ok' || b.status !== 'ok') throw new Error('expected ok')
    if (a.doseAdvice?.kind !== 'range' || b.doseAdvice?.kind !== 'range') throw new Error('expected range advice')
    expect(b.doseAdvice.high).toBeLessThan(a.doseAdvice.high)
  })
})

describe('runTrial breakfast carb ratio', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 10, h, m).getTime()
  const plain = { icr: 12, isf: 2.5 }
  const p = { ...plain, icrBreakfast: 9 }
  const run = (f: Partial<TrialForm>, params: TrialContext['params'], now = at(7, 30)) => {
    const r = runTrial({ ...form, bg: 8, carbs: 45, ...f }, { ...ctx, now, params, targets: APP_DEFAULT_TARGETS })
    if (r.status !== 'ok') throw new Error('expected ok')
    return r as Extract<TrialResult, { status: 'ok' }>
  }

  it('advises more insulin and fewer carbs for breakfast', () => {
    expect(run({ units: 4 }, plain).doseAdvice).toMatchObject({ low: 3, high: 4 })
    const r = run({ units: 4 }, p)
    expect(r.doseAdvice).toMatchObject({ low: 4, high: 5 })
    expect(r.carbAdvice).toMatchObject({ low: 35, high: 35 })
  })
  it('reports the breakfast ratio only when it was used', () => {
    expect(run({ units: 4 }, p).breakfastIcr).toBe(9)
    expect(run({ units: 4, carbs: undefined }, p).breakfastIcr).toBe(9)
    expect(run({ units: 0 }, p).breakfastIcr).toBe(9)
    expect(run({ units: 4 }, plain).breakfastIcr).toBeUndefined()
    expect(run({ units: 0, carbs: undefined }, p).breakfastIcr).toBeUndefined()
    expect(run({ units: 4, absorptionMin: 60 }, p).breakfastIcr).toBeUndefined()
    expect(run({ units: 4 }, p, at(12)).breakfastIcr).toBeUndefined()
    expect(run({ units: 4, mealOffsetMin: 15 }, p, at(10, 50)).breakfastIcr).toBeUndefined()
    expect(run({ units: 20, insulinId: 'glargineU300' }, p).breakfastIcr).toBeUndefined()
  })
  it('exercise snack at breakfast time does not use the smaller ratio', () => {
    const f = { bg: 6, carbs: undefined, exercise: { kind: 'jog' as const, durationMin: 60, offsetMin: 0 as const } }
    const a = run(f, plain), b = run(f, p)
    expect(a.carbAdvice).toMatchObject({ kind: 'range' })
    expect(b.carbAdvice).toEqual(a.carbAdvice)
    expect(b.breakfastIcr).toBeUndefined()
  })
})

describe('runTrial 早上会升', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 28, h, m).getTime()
  const on = { icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: DAWN }
  const off = { ...on, dawn: undefined }
  const run = (now: number, f: Partial<TrialForm>, params: TrialContext['params'] = on, doses: TrialContext['history']['doses'] = []) => {
    const r = runTrial({ ...form, ...f }, {
      ...ctx, now, params, targets: APP_DEFAULT_TARGETS, basalHabit: DAWN_HABIT, penStep: 0.5, history: { doses, meals: [] },
    })
    if (r.status !== 'ok') throw new Error('expected ok')
    return r
  }

  it.each([
    ['8:00、8.0、40 克', at(8), { bg: 8, carbs: 40 }, [2.5, 3.5], [4, 4]],
    ['10:00、8.0、40 克', at(10), { bg: 8, carbs: 40 }, [2.5, 3.5], [3.5, 4]],
    ['8:00、6.1、40 克', at(8), { bg: 6.1, carbs: 40 }, [2, 2.5], [3.5, 3.5]],
    ['8:00、8.0、60 克', at(8), { bg: 8, carbs: 60 }, [4, 5], [5.5, 6]],
    ['8:00、6.1、40 克、快速向上', at(8), { bg: 6.1, carbs: 40, trend: 'upFast' as const }, null, [3.5, 3.5]],
    ['8:00、6.1、40 克、向上', at(8), { bg: 6.1, carbs: 40, trend: 'up' as const }, null, [3.5, 3.5]],
    ['8:00、6.1、40 克、向下', at(8), { bg: 6.1, carbs: 40, trend: 'down' as const }, null, [1.5, 1.5]],
    ['3:00、12.0、20 克', at(3), { bg: 12, carbs: 20 }, [2.5, 3.5], [2.5, 3.5]],
  ])('建议的剂量，今早没升也不低于安全下限：%s', (_, now, f, before, after) => {
    if (before) expect(run(now, f, off).doseAdvice).toMatchObject({ kind: 'range', low: before[0], high: before[1] })
    const advice = run(now, f).doseAdvice
    expect(advice).toMatchObject({ kind: 'range', low: after[0], high: after[1] })
    if (advice?.kind !== 'range') throw new Error('expected a range')
    expect(lowestPoint(run(now, { ...f, units: advice.high }).prediction).bg).toBeGreaterThanOrEqual(5)
  })
  it('身上还有短效、今早没升就会低时，不建议打', () => {
    const doses = [{ time: at(7), insulinId: 'aspart' as const, units: 2.5 }]
    const r = run(at(8), { bg: 7, carbs: 10 }, on, doses)
    expect(r.prediction.min.bg).toBeGreaterThan(5)
    expect(r.doseAdvice).toEqual({ kind: 'none', reason: 'hypoEvenAtZero' })
  })

  it.each([
    [4.5, 'PRED_LOW', 'yellow', '如果今早没升，预计 12:10 起低于 5.0，接近低血糖'],
    [5.5, 'PRED_HYPO', 'red', /^如果今早没升，预计 11:15 起低于 3.9，最低约 2\.[23]$/],
    [6, 'PRED_HYPO', 'red', '如果今早没升，预计 10:50 起低于 3.9，之后会更低'],   // 算上会升也会低于 5.0，按更重的一级提示
    // 算上会升也低于 3.9：照原来的写，再补上没升会更早低
    [6.5, 'PRED_HYPO', 'red', /^预计 12:05 起低于 3.9，最低约 3\.[45]；如果今早没升，10:25 起就会低$/],
    [7, 'PRED_HYPO', 'red', '预计 11:20 起低于 3.9，最低约 2.2；如果今早没升，10:05 起就会低'],
  ])('自己填 %s 单位的低血糖提示', (units, code, level, message) => {
    const { warnings } = run(at(8), { bg: 8, carbs: 40, units })
    expect(warnings).toEqual([{ code, level, message: typeof message === 'string' ? message : expect.stringMatching(message) }])
  })
  it('箭头向上：没升也没有箭头时会低，照样提示', () => {
    const { warnings, prediction } = run(at(8), { bg: 8, carbs: 40, units: 4.5, trend: 'up' })
    expect(prediction.min.bg).toBeGreaterThan(5)
    // 去掉箭头以后和平稳时一样
    expect(warnings).toEqual([{ code: 'PRED_LOW', level: 'yellow', message: '如果今早没升，预计 12:10 起低于 5.0，接近低血糖' }])
  })
  it('箭头向下：没升那条线留着箭头', () => {
    const { warnings } = run(at(8), { bg: 8, carbs: 40, units: 4.5, trend: 'down' })
    expect(warnings).toEqual([{ code: 'PRED_HYPO', level: 'red', message: expect.stringMatching(/^如果今早没升，预计 12:05 起低于 3.9，最低约 3\.[56]$/) }])
  })
  it('没升时正好到 5.0：不算低于 5.0，不提示；再多半单位就提示', () => {
    expect(run(at(8), { bg: 8, carbs: 60, units: 6 }).warnings).toEqual([])
    expect(run(at(8), { bg: 8, carbs: 60, units: 6.5 }).warnings)
      .toEqual([{ code: 'PRED_HYPO', level: 'red', message: expect.stringMatching(/^如果今早没升，预计 \d\d:\d\d 起低于 3.9，最低约 3\.[78]$/) }])
  })
  it('没填食物时，两种「如果」写在一起', () => {
    expect(run(at(8), { bg: 8, units: 2.5 }).warnings)
      .toEqual([{ code: 'PRED_HYPO', level: 'red', message: '如果不吃东西，今早又没升，预计 10:15 起低于 3.9，之后会更低' }])
  })

  it('吃多少：按今早没升也不低来给，不当成吸收慢', () => {
    const { carbAdvice } = run(at(8), { bg: 7, units: 4, absorptionMin: 270 })
    expect(carbAdvice).toMatchObject({ kind: 'range', low: 55, high: 55 })
    expect(carbAdvice).toHaveProperty('flags', expect.arrayContaining(['safetyOverBand']))
  })
  it('运动前补糖：按今早没升也不低来给', () => {
    const walk = { kind: 'walk' as const, durationMin: 60, offsetMin: 0 as const }
    const doses = [{ time: at(8), insulinId: 'aspart' as const, units: 3 }]
    expect(run(at(9), { bg: 7, exercise: walk }, on, doses).carbAdvice).toMatchObject({ kind: 'range', low: 30, high: 30 })
  })
  it('运动前补糖：吃到上限、今早没升仍会低时，不给克数', () => {
    const walk = { kind: 'walk' as const, durationMin: 30, offsetMin: 0 as const }
    const doses = [{ time: at(8), insulinId: 'aspart' as const, units: 4.5 }]
    const full = run(at(9), { bg: 7, exercise: walk, carbs: exerciseSnackCap(30), absorptionMin: 60 }, on, doses)
    expect(full.prediction.min.bg).toBeGreaterThan(5)
    expect(run(at(9), { bg: 7, exercise: walk }, on, doses).carbAdvice).toEqual({ kind: 'none', reason: 'cannotAvoidHypo' })
  })
  it('不吃不打：曲线会升，不给建议，也不提示', () => {
    const r = run(at(8), { bg: 6.1 })
    expect(r.prediction.points.find(x => x.t === at(12))!.bg).toBeCloseTo(9.8, 1)
    expect(r.carbAdvice).toBeUndefined()
    expect(r.doseAdvice).toBeUndefined()
    expect(r.warnings).toEqual([])
  })

  it('dawn：算上了多少、到几点', () => {
    const dawn = (now: number, params: TrialContext['params'] = on) => run(now, { bg: 8 }, params).dawn
    expect(dawn(at(10))).toEqual({ rise: expect.closeTo(2.7, 6), until: at(12) })
    expect(dawn(at(6))).toEqual({ rise: expect.closeTo(3.3, 6), until: at(11) })
    expect(run(at(12), { bg: 8 })).not.toHaveProperty('dawn')
    expect(run(at(8), { bg: 8 }, off)).not.toHaveProperty('dawn')
  })
})

import { describe, it, expect } from 'vitest'
import { lowestPoint, predict } from '../../src/engine/predict'
import type { PredictInput } from '../../src/engine/predict'
import { DAWN, DAWN_HABIT } from '../helpers'
import { INSULINS } from '../../src/engine/insulins'
import { iobFraction } from '../../src/engine/insulinCurve'
import { absorbedFraction } from '../../src/engine/carbs'
import { dawnActive } from '../../src/engine/dawn'
import { basalDeviationEffect, withAssumedBasal } from '../../src/engine/basal'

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

describe('predict 早上会升', () => {
  const at = (h: number, m = 0, day = 28) => new Date(2026, 11, day, h, m).getTime()
  const params = { icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: DAWN }
  const run = (now: number, over: Partial<PredictInput> = {}) => predict({ ...base, now, bg: 6, params, ...over })
  const pick = (points: { t: number; bg: number }[], t: number) => points.find(x => x.t === t)!.bg
  const bg = (now: number, t: number, over: Partial<PredictInput> = {}) => pick(run(now, over).points, t)

  it('窗口开头开始，两个时刻之间按直线算', () => {
    expect(bg(at(8), at(8, 30))).toBeCloseTo(6.3, 2)
    expect(bg(at(8), at(9))).toBeCloseTo(6.6, 2)
    expect(bg(at(8), at(10, 30))).toBeCloseTo(8.15, 2)
    expect(bg(at(8), at(12))).toBeCloseTo(9.7, 2)
    expect(bg(at(8), at(13))).toBeCloseTo(9.7, 2)
  })
  it('窗口前开始', () => {
    expect(bg(at(6), at(8))).toBeCloseTo(6, 2)
    expect(bg(at(6), at(9))).toBeCloseTo(6.6, 2)
  })
  it('窗口中开始', () => {
    expect(bg(at(10, 30), at(11))).toBeCloseTo(7.15, 2)
    expect(bg(at(10, 30), at(12))).toBeCloseTo(7.55, 2)
    expect(bg(at(10, 30), at(14))).toBeCloseTo(7.55, 2)
  })
  it('窗口后开始', () => {
    expect(bg(at(12), at(13))).toBeCloseTo(6, 2)
  })
  it('跨午夜', () => {
    expect(bg(at(22), at(9, 0, 29), { untilMin: 900 })).toBeCloseTo(6.6, 2)
    expect(bg(at(22), at(12, 0, 29), { untilMin: 900 })).toBeCloseTo(9.7, 2)
  })
  it('箭头向上时前 30 分钟不加', () => {
    expect(bg(at(8), at(8, 30), { trend: 'up' })).toBeCloseTo(7.2, 2)
    expect(bg(at(8), at(9), { trend: 'up' })).toBeCloseTo(7.5, 2)
    expect(bg(at(8), at(12), { trend: 'up' })).toBeCloseTo(10.6, 2)
  })
  it('箭头向下时照常加', () => {
    expect(bg(at(8), at(9), { trend: 'down' })).toBeCloseTo(5.4, 2)
    expect(bg(at(8), at(12), { trend: 'down' })).toBeCloseTo(8.5, 2)
  })
  it('最低点按「今早没升」算', () => {
    expect(lowestPoint(run(at(8))).bg).toBeCloseTo(6, 2)
    expect(lowestPoint(run(at(8), { trend: 'down' })).bg).toBeCloseTo(4.8, 2)
    expect(run(at(12)).withoutDawn).toBeUndefined()
    const p = run(at(8))
    expect(p.withoutDawn!.eventual).toBeCloseTo(6, 2)
    expect(lowestPoint(run(at(12)))).toEqual(run(at(12)).min)
  })
  it('会升的时段里，没升那条线也去掉向上的箭头', () => {
    const flat = (now: number, t: number) => pick(run(now, { trend: 'up' }).withoutDawn!.points, t)
    expect(flat(at(7, 20), at(8, 30))).toBeCloseTo(7.2, 2)   // 还没到时段，箭头照留
    expect(flat(at(7, 40), at(8, 30))).toBeCloseTo(6, 2)
    expect(flat(at(11, 40), at(13))).toBeCloseTo(6, 2)
    expect(run(at(11, 40), { trend: 'up' }).withoutDawn!.eventual).toBeCloseTo(6, 2)
  })
  it('没升时正好到 5.0，最低点就是 5.0，不会因为浮点误差略低', () => {
    const doses = [{ time: at(8), insulinId: 'aspart' as const, units: 6 }]
    const p = run(at(8), { bg: 8, doses, meals: [{ time: at(8), carbs: 60, absorptionMin: 180 }],
      basal: { habit: DAWN_HABIT, doses: withAssumedBasal([], DAWN_HABIT, at(8)) } })
    expect(p.withoutDawn!.min.bg).toBeLessThan(5)   // 曲线本身不取整
    expect(lowestPoint(p)).toEqual({ t: p.withoutDawn!.min.t, bg: 5 })
    // 真的低一点点，照样算低
    const flat = { ...p.withoutDawn!, min: { t: at(12), bg: 4.9999 } }
    expect(lowestPoint({ ...p, withoutDawn: flat }).bg).toBeLessThan(5)
    // 没启用时原样返回
    const { withoutDawn: _, ...off } = p
    const raw = { ...off, min: { t: at(12), bg: 4.999999999999999 } }
    expect(lowestPoint(raw)).toBe(raw.min)
  })
  it('打了针、箭头向上时，最低点按没升也没有箭头算', () => {
    const p = run(at(9), { trend: 'up', doses: [{ time: at(9), insulinId: 'aspart', units: 1 }] })
    expect(lowestPoint(p).bg).toBeCloseTo(3.5, 1)
    expect(lowestPoint(p).bg).toBeLessThan(p.min.bg)
  })
  it('没升那条线和没启用时的预测完全相等', () => {
    let seen = 0
    for (const [h, m] of [[3, 0], [7, 20], [7, 40], [8, 0], [9, 25], [11, 40], [12, 0], [15, 0]] as const) {
      for (const trend of ['flat', 'up', 'upFast', 'down'] as const) for (const mask of [0, 1, 2, 3, 4, 5, 6, 7]) {
        const now = at(h, m)
        const over: Partial<PredictInput> = {
          bg: 8, trend,
          doses: mask & 1 ? [{ time: now, insulinId: 'aspart', units: 6 }] : [],
          meals: mask & 2 ? [{ time: now, carbs: 60, absorptionMin: 180 }] : [],
          ...(mask & 4 ? { exercise: { events: [{ time: now, kind: 'walk', durationMin: 45 }], scale: 1 } } : {}),
        }
        const p = run(now, over)
        const arrowDropped = (trend === 'up' || trend === 'upFast') && dawnActive(DAWN, now)
        const off = run(now, { ...over, params: { ...params, dawn: undefined }, trend: arrowDropped ? 'flat' : trend })
        if (p.withoutDawn) {
          seen++
          expect(p.withoutDawn).toEqual({ points: off.points, min: off.min, eventual: off.eventual })
        } else expect(p.points).toEqual(off.points)
      }
    }
    expect(seen).toBeGreaterThan(100)
  })
  it('dawnDelta 是到 eventual 时累计升多少', () => {
    expect(run(at(10)).dawnDelta).toBeCloseTo(2.7, 2)
  })
  it('没启用时结果和以前一样', () => {
    const now = at(8)
    const p = run(now, { trend: 'up', params: { ...params, dawn: undefined } })
    expect(p).toEqual(run(now, { trend: 'up', params: { icr: 12.5, isf: 2.5 } as PredictInput['params'] }))
    expect(p).not.toHaveProperty('dawnDelta')
    expect(p).not.toHaveProperty('withoutDawn')
  })
})

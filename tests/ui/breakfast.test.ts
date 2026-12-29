import { describe, expect, it } from 'vitest'
import type { CalibRecord, ParamVersion, Profile, TrialRecord } from '../../src/data/schema'
import { APP_DEFAULT_TARGETS, effectiveTargets } from '../../src/engine/params'
import type { BreakfastAdvice } from '../../src/engine/breakfastIcr'
import type { InsulinId, Params } from '../../src/engine/types'
import { breakfastChange, breakfastReport, breakfastText, reviewTooEarly, type BreakfastReport } from '../../src/ui/breakfast'
import { candidateKey } from '../../src/ui/candidate'
import { buildReviewRow, type ReviewHistory, type ReviewRow } from '../../src/ui/reviewEvidence'

const MIN = 60_000
const at = (day: number, hour = 8, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
const now = at(26, 21) // 近 14 天是 12 月 13–26 日
const params: Params = { icr: 12.5, isf: 2.5, icrBreakfast: 10.9 }
const unset: Params = { ...params, icrBreakfast: undefined }
const profile = {
  currentParamVersionId: 'v', bolusInsulinId: 'aspart', reviewDelayMin: 180, maxBolus: 10, curveOverrides: {},
  basalHabit: { insulinId: 'glargineU300', times: ['21:30'], unitsPerDose: 12 }, targets: APP_DEFAULT_TARGETS,
} as unknown as Profile
const version = (id: string, p: Partial<ParamVersion> = {}): ParamVersion =>
  ({ id, createdAt: at(1), icr: 12.5, isf: 2.5, source: 'manual', ...p })

interface Log { trials: TrialRecord[]; history: ReviewHistory }
const empty = (): Log => ({ trials: [], history: { bg: [], doses: [], meals: [], exercises: [] } })
interface MealOptions {
  error?: number; minutes?: number; reviewed?: boolean; versionId?: string; insulinId?: InsulinId
  units?: number; carbs?: number; absorptionMin?: number; mealOffsetMin?: 0 | 15 | 30; key?: string
}

/** 记一次试算：打针、吃饭、起始血糖 8，预测一直是 8；默认 3 小时后复盘 */
function eat(log: Log, start: number, o: MealOptions = {}): TrialRecord {
  const { error = 0, minutes = 180, reviewed = true, versionId = 'v', insulinId = 'aspart', units = 4, carbs = 45,
    absorptionMin = 180, mealOffsetMin = 0, key = candidateKey(profile) } = o
  const id = String(start), measured = start + minutes * MIN
  const trial: TrialRecord = {
    id, createdAt: start, paramVersionId: versionId, targets: APP_DEFAULT_TARGETS, warnings: [],
    form: { bg: 8, trend: 'flat', insulinId, units, carbs, mealOffsetMin, absorptionMin },
    prediction: [{ t: start, bg: 8 }, { t: start + 360 * MIN, bg: 8 }], doseId: 'd' + id, mealId: 'm' + id, bgId: 'b' + id,
    review: { dueAt: measured, ...(reviewed && { actualBg: 8 + error, measuredAt: measured, bgId: 'r' + id }) },
    context: { iob: 0, durationMin: 300, curveOverrides: {}, exerciseScale: 1, contextKey: key, basalHabit: profile.basalHabit },
  }
  log.trials.push(trial)
  log.history.doses.push({ id: 'd' + id, time: start, insulinId, units, role: 'bolus', source: 'trial' })
  log.history.meals.push({ id: 'm' + id, time: start + mealOffsetMin * MIN, totalCarbs: carbs, absorptionMin, items: [] })
  log.history.bg.push({ id: 'b' + id, time: start, value: 8, trend: 'flat', source: 'trial' })
  if (reviewed) log.history.bg.push({ id: 'r' + id, time: measured, value: 8 + error, source: 'review' })
  return trial
}
const measure = (log: Log, time: number, value: number) =>
  log.history.bg.push({ id: 'x' + time, time, value, source: 'manual' })
const snack = (log: Log, time: number, totalCarbs = 20) =>
  log.history.meals.push({ id: 's' + time, time, totalCarbs, absorptionMin: 60, items: [] })
const inject = (log: Log, time: number, insulinId: InsulinId, units: number) =>
  log.history.doses.push({ id: 'i' + time, time, insulinId, units, role: insulinId === 'aspart' ? 'bolus' : 'basal', source: 'manual' })

/** 和应用读取的顺序一样：试算新的在前，历史按时间升序 */
function rowsOf(log: Log, until = now): ReviewRow[] {
  log.trials.sort((a, b) => b.createdAt - a.createdAt)
  for (const list of Object.values(log.history)) (list as { time: number }[]).sort((a, b) => a.time - b.time)
  return log.trials.filter(t => t.review?.actualBg !== undefined).map(t => buildReviewRow(t, log.history, until))
}
const report = (log: Log, more: Partial<Parameters<typeof breakfastReport>[0]> = {}) => breakfastReport({
  rows: rowsOf(log, more.now), trials: log.trials, history: log.history, tests: [], profile, params, targets: APP_DEFAULT_TARGETS, now,
  versions: [version('v', { icrBreakfast: 10.9 })], ...more,
})

const HIGH = [0.6, 1.4, 1, 1.2, 0.8]
/** 20–24 日的早餐，20–22 日的晚餐 */
function fiveHighBreakfasts(errors = HIGH, dinner = 0): Log {
  const log = empty()
  errors.forEach((error, i) => eat(log, at(20 + i), { error }))
  for (const day of [20, 21, 22]) eat(log, at(day, 18), { error: dinner })
  return log
}

describe('用哪些早餐', () => {
  it('5 天早餐偏高、3 天晚餐正常，给出改小的建议', () => {
    const r = report(fiveHighBreakfasts())
    expect(r.advice).toEqual({ kind: 'tighten', value: 10.1, low: 9.8, high: 10.1 })
    expect(r).toMatchObject({ total: 5, usable: 5, days: 5, reasons: [] })
    expect(r.meanError).toBeCloseTo(1)
  })
  it('没有记录时次数和平均误差都是 0', () => {
    expect(report(empty())).toEqual({
      advice: { kind: 'wait', reason: 'few' }, total: 0, usable: 0, days: 0, meanError: 0, reasons: [],
    })
  })
  it('不看有没有设早餐系数，没设时一样用自己的记录', () => {
    expect(report(fiveHighBreakfasts([0.6, 1, 1.4, 1, 1]), { params: unset, versions: [version('v')] }))
      .toMatchObject({ advice: { kind: 'tighten', value: 11.4 }, total: 5, usable: 5 })
  })
  it('旧系数版本、其他针型、快糖、没复盘的、11 点后吃的、窗口外的，都不算进早餐次数', () => {
    const others: ((log: Log) => void)[] = [
      log => eat(log, at(25), { error: 9, versionId: 'old' }), log => eat(log, at(25), { error: 9, insulinId: 'lispro' }),
      log => eat(log, at(25), { error: 9, absorptionMin: 60 }), log => eat(log, at(25), { reviewed: false }),
      log => eat(log, at(25, 10, 50), { error: 9, mealOffsetMin: 15 }), log => eat(log, at(12), { error: 9 }),
    ]
    for (const add of others) {
      const log = fiveHighBreakfasts()
      add(log)
      expect(report(log)).toMatchObject({ total: 5, usable: 5, days: 5, reasons: [] })
    }
  })
  it('13 日是近 14 天的第一天，吃饭时间在 11 点前就算早餐', () => {
    const log = fiveHighBreakfasts()
    eat(log, at(13, 4), { error: 1 })
    eat(log, at(14, 10, 45), { error: 1, mealOffsetMin: 0 })
    expect(report(log)).toMatchObject({ total: 7, usable: 7, days: 7 })
  })
  it('记录不可靠、改过设置、核对时间不同、出现低血糖的，算次数但不用，并说明原因', () => {
    const cases: [(log: Log) => void, string][] = [
      [log => { eat(log, at(25), { error: 9 }); snack(log, at(25, 9)) }, '期间有额外进食'],
      [log => eat(log, at(25), { error: 9, key: 'old' }), '中间改过用药或目标设置'],
      [log => eat(log, at(25), { error: 9, minutes: 120 }), '核对时间和设置的不一样'],
      [log => { eat(log, at(25), { error: 9 }); measure(log, at(25, 9), 3.5) }, '出现过低血糖'],
    ]
    for (const [add, reason] of cases) {
      const log = fiveHighBreakfasts()
      add(log)
      expect(report(log)).toMatchObject({ total: 6, usable: 5, days: 5, reasons: [reason] })
    }
  })
  it('核对时碳水还没吸收到九成的不用', () => {
    const log = empty(), early = { ...profile, reviewDelayMin: 120 }, key = candidateKey(early)
    for (const day of [20, 21, 22]) eat(log, at(day), { error: 3, minutes: 120, key }) // 吸收 78%
    eat(log, at(23), { error: 1, minutes: 120, absorptionMin: 120, key })
    expect(report(log, { profile: early })).toMatchObject({
      total: 4, usable: 1, days: 1, meanError: 1, reasons: ['核对得太早，吃的东西还没吸收完'],
    })
  })
  it('吃得晚时按吃饭时间算吸收了多少，已吸收的部分参与折算', () => {
    const log = empty()
    for (const day of [20, 21, 22, 23, 24]) eat(log, at(day), { error: 1.1, mealOffsetMin: 30 }) // 吸收 94%
    for (const day of [20, 21, 22]) eat(log, at(day, 18))
    // 2.5 ÷ (2.5/10.9 + 1.1/(45 × 0.944)) = 9.8；按全吸收算是 9.9
    expect(report(log).advice).toMatchObject({ kind: 'tighten', value: 9.8 })
  })
  it('原因按出现次数从多到少，最多写两条', () => {
    const log = fiveHighBreakfasts([1])
    eat(log, at(13), { key: 'old' })
    for (const day of [14, 15, 16]) { eat(log, at(day)); snack(log, at(day, 9)) }
    for (const day of [17, 18]) eat(log, at(day), { minutes: 120 })
    expect(report(log)).toMatchObject({ total: 7, usable: 1, reasons: ['期间有额外进食', '核对时间和设置的不一样'] })
  })
  it('同一次试算、同一次实测都只用一次', () => {
    const log = fiveHighBreakfasts([9, 9, 9, 9])
    const rows = rowsOf(log), first = rows.find(r => r.trial.createdAt === at(20))!
    const twin = structuredClone(first)
    twin.trial.id = 'twin'
    expect(report(log, { rows: [...rows, first] })).toMatchObject({ total: 4, usable: 4 })
    expect(report(log, { rows: [...rows, twin] })).toMatchObject({ total: 5, usable: 4, reasons: [] })
  })
})

describe('午餐和晚餐作比较', () => {
  it('三餐都高时扣掉共有的部分，但写给人看的平均误差不扣', () => {
    const r = report(fiveHighBreakfasts([1.2, 1, 1.4, 1.2, 1.2], 1.2))
    expect(r.advice).toEqual({ kind: 'keep', reason: 'shared' })
    expect(r.meanError).toBeCloseTo(1.2)
  })
  it('要 3 个不同日期，同一天的午餐和晚餐只算一天', () => {
    const log = fiveHighBreakfasts()
    log.trials = log.trials.filter(t => t.createdAt !== at(22, 18))
    eat(log, at(21, 13))
    expect(report(log).advice).toEqual({ kind: 'wait', reason: 'peers' })
    eat(log, at(23, 13))
    expect(report(log).advice.kind).toBe('tighten')
  })
  it('卡片写的原因和记录对得上', () => {
    const lines = (log: Log) => breakfastText(report(log, { params: unset, versions: [version('v')] }), unset)!.lines
    // 后一组每天几乎一样，只是平均刚好在 5% 边上，所以不说差别大
    for (const errors of [[5, 4, 0, 0, -1.5], [0.52, 0.53, 0.54, 0.55, 0.56]]) {
      expect(lines(fiveHighBreakfasts(errors))).toEqual(['早餐平均偏高，但还看不准。先不改，再记几天。'])
    }
    expect(lines(fiveHighBreakfasts([0.6, 0.6, 0.6, 0.6, 0.6], 0.1)))
      .toEqual(['午餐或晚餐平均也比预计高一些。去掉这部分，早餐多出来的不多，先不用单独改早餐。'])
  })
  it('吃得很少的那次不会算得更重，方向和写出来的平均误差一致', () => {
    const uneven = (list: [carbs: number, error: number][]) => {
      const log = empty()
      list.forEach(([carbs, error], i) => eat(log, at(20 + i), { carbs, error }))
      return report(log, { params: unset, versions: [version('v')] })
    }
    const high = uneven([[20, -1.5], [60, 2], [60, 2]])
    expect(high.advice).toEqual({ kind: 'start', value: 11.5, low: 11.5, high: 11.5 })
    expect(high.meanError).toBeCloseTo(2.5 / 3)
    const low = uneven([[8, 1.5], [60, -1], [60, -1]])
    expect(low.advice).toEqual({ kind: 'keep', reason: 'notHigh' })
    expect(low.meanError).toBeCloseTo(-0.5 / 3)
  })
  it('打没打多只看早餐：早餐高 0.5、晚餐高 1.5 时不说偏低，早餐低时照样改大', () => {
    const high = report(fiveHighBreakfasts([0.5, 0.4, 0.6, 0.5, 0.5], 1.5))
    expect(high.advice).toEqual({ kind: 'keep', reason: 'close' })
    expect(high.meanError).toBeCloseTo(0.5)
    const low = report(fiveHighBreakfasts([-1, -0.6, -0.8], 1.5))
    expect(low.advice).toEqual({ kind: 'loosen', value: 12, low: 11.7, high: 12 })
    expect(low.meanError).toBeCloseTo(-0.8)
  })
  it('同一次实测只算一次，不会把共有的偏差算大', () => {
    const log = fiveHighBreakfasts([1.5, 1.5, 1.5, 1.5, 1.5])
    log.trials = log.trials.filter(t => t.createdAt !== at(20, 18))
    log.history.bg = log.history.bg.filter(b => b.time !== at(20, 21))
    eat(log, at(20, 18), { error: 1.5 }) // 三次晚餐平均高 0.5，早餐自己高 1
    const rows = rowsOf(log), twin = structuredClone(rows.find(r => r.trial.createdAt === at(20, 18))!)
    twin.trial.id = 'twin'
    expect(report(log).advice).toMatchObject({ kind: 'tighten', value: 10 })
    expect(report(log, { rows: [...rows, twin] }).advice).toMatchObject({ kind: 'tighten', value: 10 })
  })
  it('旧版本和不可靠的午晚餐不能拿来比', () => {
    const base = () => {
      const log = fiveHighBreakfasts()
      log.trials = log.trials.filter(t => t.createdAt !== at(22, 18))
      return log
    }
    const old = base(), changed = base()
    eat(old, at(23, 18), { versionId: 'old' })
    eat(changed, at(23, 18))
    snack(changed, at(23, 19))
    for (const log of [old, changed]) expect(report(log).advice).toEqual({ kind: 'wait', reason: 'peers' })
  })
})

describe('近期低血糖', () => {
  it('没有试算的手记低血糖也算，按现在的低血糖线', () => {
    const log = fiveHighBreakfasts()
    measure(log, at(25, 15), 3.8)
    expect(report(log).advice).toEqual({ kind: 'wait', reason: 'recentLow' })
    const line = fiveHighBreakfasts()
    measure(line, at(25, 15), 4.2)
    expect(report(line).advice.kind).toBe('tighten')
    expect(report(line, { targets: { ...APP_DEFAULT_TARGETS, hypo: 4.3 } }).advice).toEqual({ kind: 'wait', reason: 'recentLow' })
  })
  it('近 14 天以前的不算', () => {
    const log = fiveHighBreakfasts()
    measure(log, at(12, 23), 3.5)
    expect(report(log).advice.kind).toBe('tighten')
  })
  it('复盘里填的低血糖，删掉那条血糖记录也还算', () => {
    const log = fiveHighBreakfasts()
    eat(log, at(25, 18), { error: -4.5 })
    log.history.bg = log.history.bg.filter(b => b.value > 4)
    expect(report(log).advice).toEqual({ kind: 'wait', reason: 'recentLow' })
  })
  it('旧版本的复盘出现过低血糖也算', () => {
    const log = fiveHighBreakfasts()
    eat(log, at(25, 18), { versionId: 'old', error: -4.5 })
    expect(report(log).advice).toEqual({ kind: 'wait', reason: 'recentLow' })
  })
  it('早餐后低血糖，不管有没有复盘，都建议改回和全天一样', () => {
    const log = fiveHighBreakfasts()
    eat(log, at(25), { reviewed: false })
    measure(log, at(25, 10), 3.5)
    const r = report(log)
    expect(r.advice).toEqual({ kind: 'reset', value: 12.5, lows: 1 })
    expect(r).toMatchObject({ total: 5, usable: 5 })
    eat(log, at(19), { error: -4.5 })
    expect(report(log).advice).toEqual({ kind: 'reset', value: 12.5, lows: 2 })
  })
  it('清理过待办的早餐也查', () => {
    const log = empty()
    delete eat(log, at(25), { reviewed: false }).review
    measure(log, at(25, 10), 3.5)
    expect(report(log).advice).toEqual({ kind: 'reset', value: 12.5, lows: 1 })
  })
  it('不分系数版本和针型：昨天低过，之后换了版本也建议改回去', () => {
    for (const o of [{ versionId: 'old' }, { insulinId: 'lispro' as const }]) {
      const log = fiveHighBreakfasts()
      eat(log, at(25), { reviewed: false, ...o })
      measure(log, at(25, 10), 3.5)
      expect(report(log).advice).toEqual({ kind: 'reset', value: 12.5, lows: 1 })
    }
    const log = empty()
    eat(log, at(25), { reviewed: false })
    measure(log, at(25, 10), 3.5)
    const versions = [version('v', { icrBreakfast: 10.9 }), version('isf', { icrBreakfast: 10.9, isf: 2.4 })]
    expect(report(log, { profile: { ...profile, currentParamVersionId: 'isf' }, params: { ...params, isf: 2.4 }, versions }).advice)
      .toEqual({ kind: 'reset', value: 12.5, lows: 1 })
  })
  it('低血糖线取当时和现在较高的一条', () => {
    const low41 = (stored: number) => {
      const log = empty()
      const t = eat(log, at(25), { reviewed: false })
      t.targets = { ...t.targets, hypo: stored }
      measure(log, at(25, 10), 4.1)
      return log
    }
    const line = (hypo: number) => ({ targets: { ...APP_DEFAULT_TARGETS, hypo } })
    const reset = { kind: 'reset', value: 12.5, lows: 1 }
    expect(report(low41(3.9), line(3.9)).advice).toEqual({ kind: 'wait', reason: 'few' })
    expect(report(low41(3.9), line(4.3)).advice).toEqual(reset)
    expect(report(low41(4.3), line(3.9)).advice).toEqual(reset)
  })
  it('按现在的线才算低、血糖记录又删掉的早餐复盘，也是近期低血糖', () => {
    const log = empty()
    eat(log, at(25), { versionId: 'all8', error: -3.9 })
    log.history.bg = log.history.bg.filter(b => b.value > 5)
    expect(report(log, { params: unset, versions: [version('v'), version('all8', { icr: 8 })],
      targets: { ...APP_DEFAULT_TARGETS, hypo: 4.3 } }).advice).toEqual({ kind: 'wait', reason: 'recentLow' })
  })
  it('快糖、没打短效的早餐，和药效过后的低血糖，只算近期低血糖', () => {
    const cases: [MealOptions, number][] = [
      [{ absorptionMin: 60 }, at(25, 10)], [{ units: 0 }, at(25, 10)], [{}, at(25, 13, 6)],
    ]
    for (const [options, lowAt] of cases) {
      const log = fiveHighBreakfasts()
      eat(log, at(25), { reviewed: false, ...options })
      measure(log, lowAt, 3.5)
      expect(report(log).advice).toEqual({ kind: 'wait', reason: 'recentLow' })
    }
  })
})

describe('测出过早上会升', () => {
  const fasting = (startedAt: number, readings: number[]): CalibRecord => ({
    id: 't' + startedAt, kind: 'dawn', insulinId: 'aspart', startedAt, dueAt: startedAt + 240 * MIN, startBg: 6.1, readings, status: 'done',
  })
  const RISE = [6.7, 7.1, 9.4, 9.8], DAWN = { kind: 'wait', reason: 'dawn' }
  const all = { params: unset, versions: [version('v')] }

  it('近 14 天测出会升：偏高 5 天也不推荐多打，没有记录也不给研究的起点', () => {
    const tests = [fasting(at(25), RISE)]
    expect(report(fiveHighBreakfasts(), { tests }).advice).toEqual(DAWN)
    expect(report(empty(), { ...all, tests }).advice).toEqual(DAWN)
  })
  it('早餐后低过仍然改回全天，早餐偏低仍然改大', () => {
    const tests = [fasting(at(25), RISE)], log = fiveHighBreakfasts()
    eat(log, at(25), { reviewed: false })
    measure(log, at(25, 10), 3.5)
    expect(report(log, { tests }).advice).toEqual({ kind: 'reset', value: 12.5, lows: 1 })
    expect(report(fiveHighBreakfasts([-1, -0.6, -0.8]), { tests }).advice.kind).toBe('loosen')
  })
  it('只测出稳、或者会升的那次过了 14 天，和没测过一样', () => {
    for (const tests of [[fasting(at(25), [6.5, 6.2, 5.5, 6.9])], [fasting(at(12), RISE)]]) {
      expect(report(fiveHighBreakfasts(), { tests })).toEqual(report(fiveHighBreakfasts()))
      expect(report(empty(), { ...all, tests })).toEqual(report(empty(), all))
    }
  })
})

describe('早餐后出现过低血糖的系数，60 天内不再推荐', () => {
  const versions = [version('v'), version('old', { icrBreakfast: 10.9 }), version('old10', { icrBreakfast: 10 }),
    version('larger', { icrBreakfast: 14 }), version('all8', { icr: 8 })]
  /** days 天前按 old 那一版吃早餐，2 小时后低血糖；之后改回了全天，没有再低 */
  function afterLow(days: number, o: MealOptions = {}, value = 3.5, lowAfter = 120, icr = 12.5) {
    const log = empty(), start = at(26 - days)
    eat(log, start, { versionId: 'old', reviewed: false, ...o })
    measure(log, start + lowAfter * MIN, value)
    return report(log, { params: { ...unset, icr }, versions }).advice
  }
  const RISK = { kind: 'wait', reason: 'risk' }, STARTS = { kind: 'start', value: 10.9 }

  it('20 天前用 10.9 后低血糖，改回全天、安稳了 14 天，也不再推荐 10.9', () => {
    expect(afterLow(20)).toEqual(RISK)
    expect(afterLow(20, { versionId: 'old10' })).toMatchObject(STARTS) // 10.9 比 10 大，可以给
  })
  it('含今天算 60 个本地日，更早的不管', () => {
    expect(afterLow(59)).toEqual(RISK)
    expect(afterLow(60)).toMatchObject(STARTS)
    expect(afterLow(61)).toMatchObject(STARTS)
  })
  it('做过复盘的、其他短效针型的也算', () => {
    expect(afterLow(20, { reviewed: true, error: -4.5 }, 8)).toEqual(RISK)
    expect(afterLow(20, { insulinId: 'lispro' })).toEqual(RISK)
  })
  it('按全天系数打的早餐也算：打得更少都低过，更不能多打', () => {
    expect(afterLow(20, { versionId: 'v' })).toEqual(RISK)
    expect(afterLow(61, { versionId: 'v' })).toMatchObject(STARTS)
    expect(afterLow(20, { versionId: 'larger' })).toEqual(RISK)
  })
  it('和那一版真正用的系数比：以前全天是 8 时低过，不妨碍现在推荐 10.9', () => {
    expect(afterLow(20, { versionId: 'all8' })).toMatchObject(STARTS)
    expect(afterLow(20, { versionId: 'all8' }, 3.5, 120, 9)).toEqual(RISK) // 全天 9 时起点是 7.9，比 8 小
  })
  it('快糖、没打短效的，没有低血糖或药效过后才低的，都不算', () => {
    for (const o of [{ absorptionMin: 60 }, { units: 0 }]) {
      expect(afterLow(20, o)).toMatchObject(STARTS)
    }
    expect(afterLow(20, {}, 4.5)).toMatchObject(STARTS)
    expect(afterLow(20, {}, 3.5, 306)).toMatchObject(STARTS)
  })
  it('午餐后的低血糖不算早餐系数的', () => {
    const log = empty()
    eat(log, at(6, 12), { versionId: 'old', reviewed: false })
    measure(log, at(6, 14), 3.5)
    expect(report(log, { params: unset, versions }).advice).toMatchObject(STARTS)
  })
  it('低血糖线取当时和现在较高的一条', () => {
    const log = empty()
    eat(log, at(6), { versionId: 'old', reviewed: false })
    measure(log, at(6, 10), 4.1)
    expect(report(log, { params: unset, versions }).advice).toMatchObject(STARTS)
    expect(report(log, { params: unset, versions, targets: { ...APP_DEFAULT_TARGETS, hypo: 4.3 } }).advice).toEqual(RISK)
  })
  it('范围里也不出现低血糖过的系数', () => {
    const log = fiveHighBreakfasts()
    eat(log, at(5), { versionId: 'old10', reviewed: false })
    measure(log, at(5, 10), 3.5)
    expect(report(log, { versions: [version('v', { icrBreakfast: 10.9 }), version('old10', { icrBreakfast: 10 })] }).advice)
      .toEqual({ kind: 'tighten', value: 10.1, low: 10.1, high: 10.1 })
  })
  it('改小时也要避开', () => {
    const log = fiveHighBreakfasts([3, 3.4, 2.6, 3, 3])
    eat(log, at(1), { versionId: 'old10', reviewed: false })
    measure(log, at(1, 10), 3.5)
    expect(report(log, { versions: [version('v', { icrBreakfast: 10.9 }), version('old10', { icrBreakfast: 10 })] }).advice)
      .toMatchObject({ kind: 'tighten', value: 10.1, limited: 'safety' })
  })
  it('找不到那一版时按现在的系数算，宁可不给', () => {
    const log = fiveHighBreakfasts([3, 3.4, 2.6, 3, 3])
    eat(log, at(1), { versionId: 'gone', reviewed: false })
    measure(log, at(1, 10), 3.5)
    expect(report(log).advice).toEqual(RISK)
  })
})

describe('最近一次用时打多了的系数，换了版本或设置也不再推荐', () => {
  const NOT_HIGH = { kind: 'keep', reason: 'notHigh' }, FEW = { kind: 'wait', reason: 'few' }, STARTS = { kind: 'start', value: 10.9 }
  const v109 = version('v', { icrBreakfast: 10.9 })
  /** 每天一次早餐，误差都一样 */
  function days(log: Log, list: number[], error: number, o: MealOptions = {}) {
    for (const day of list) eat(log, at(day), { error, ...o })
    return log
  }
  /** 换到新版本 next 以后再看 */
  const after = (log: Log, next: Partial<ParamVersion>, more: Parameters<typeof report>[1] = {}, old = v109) => {
    const v = version('next', next)
    return report(log, {
      profile: { ...profile, currentParamVersionId: 'next' }, versions: [old, v],
      params: { icr: v.icr, isf: v.isf, icrBreakfast: v.icrBreakfast }, ...more,
    }).advice
  }

  const AVOIDS = { kind: 'tighten', value: 11, limited: 'safety' }, FREE = { kind: 'tighten', value: 10.9, limited: 'step' }
  /** 改回全天以后又有 5 天明显偏高：10.9 打多过时只能改到 11，没有时改到 10.9 */
  function highSince(log: Log, more: Parameters<typeof report>[1] = {}) {
    days(log, [20, 21, 22, 23, 24], 3, { versionId: 'next' })
    for (const day of [20, 21, 22]) eat(log, at(day, 18), { versionId: 'next' })
    return after(log, {}, more)
  }

  it('10.9 打多了、刚改回全天，同样的记录不会又推荐 10.9；61 天后才重新给起点', () => {
    const log = days(empty(), [20, 21, 22, 23, 24], -2)
    expect(report(log).advice).toMatchObject({ kind: 'loosen', value: 12.5 })
    expect(after(log, {})).toEqual(FEW)
    expect(after(log, {}, { now: at(26 + 61, 21) })).toMatchObject(STARTS)
  })
  it('10.9 早先偏高、最近才打多：改回全天后也不又推荐 10.9', () => {
    const early = [-14, -12, -10, -8, -6, -4, -2, 0, 2, 4], late = [20, 21, 22, 23, 24]
    const log = days(days(empty(), early, 1), late, -1.5)
    expect(report(log).advice).toMatchObject({ kind: 'loosen', value: 12.5 })
    expect(after(log, {})).toEqual(FEW)

    // 最近 5 天在另一版：同样是 10.9，只是敏感系数不同
    const moved = days(days(empty(), early, 1), late, -1.5, { versionId: 'isf' })
    const isf = version('isf', { icrBreakfast: 10.9, isf: 2.4 })
    expect(report(moved, {
      profile: { ...profile, currentParamVersionId: 'isf' }, params: { ...params, isf: 2.4 }, versions: [v109, isf],
    }).advice).toMatchObject({ kind: 'loosen', value: 12.5 })
    expect(after(moved, {}, { versions: [v109, isf, version('next')] })).toEqual(FEW)
  })
  it('没设早餐系数，以前略低、最近 4 天偏高：按他自己的平均给起点', () => {
    const log = days(days(empty(), [-4, -3, -2, -1, 0, 1, 2, 3, 4, 5], -0.6), [20, 21, 22, 23], 1)
    const r = report(log, { params: unset, versions: [version('v')] })
    expect(r.advice).toEqual({ kind: 'start', value: 11.3, low: 11.3, high: 11.3 })
    expect(r.meanError).toBeCloseTo(1)
  })
  it('只看最后一次用它为止的 14 天，更早的偏低不算', () => {
    const later = (first: number) => days(days(empty(), [first], -3), [14, 15], 1)
    expect(highSince(later(2))).toMatchObject(AVOIDS)
    expect(highSince(later(1))).toMatchObject(FREE)
  })
  it('全天系数已经够用时，只改敏感系数或体重，不会冒出起点', () => {
    const log = days(empty(), [20, 21, 22, 23, 24], -1.4), v = version('v')
    expect(report(log, { params: unset, versions: [v] }).advice).toEqual(NOT_HIGH)
    expect(after(log, { isf: 2.4 }, {}, v)).toEqual(FEW)
    expect(report(log, { params: unset, versions: [v], profile: { ...profile, weightKg: 60 } }).advice).toEqual(FEW)
  })
  it.each<[string, MealOptions]>([
    ['另一种短效', { insulinId: 'lispro' }], ['4 小时后才核对', { minutes: 240 }],
    ['别的设置', { key: 'other' }], ['系数一样的另一版', { versionId: 'other' }],
  ])('偏高的几次是%s，不会把 10.9 的偏低抵消掉', (_, other) => {
    const log = days(days(empty(), [18, 20, 24], -1.5), [19, 21, 22, 23, 25], 3, other)
    const versions = [v109, version('other', { icrBreakfast: 10.9 }), version('next')]
    expect(report(log, { versions }).advice).toMatchObject({ kind: 'loosen', value: 12.5 })
    expect(after(log, {}, { versions })).toEqual(FEW)
    expect(after(log, {}, { versions, now: at(24 + 60, 21) })).toMatchObject(STARTS)
    const earlier = days(days(empty(), [1, 3, 7], -1.5), [2, 4, 5, 6, 8], 3, other)
    expect(highSince(earlier, { versions })).toMatchObject(AVOIDS)
  })
  it.each([[10.5, -1.8], [10.1, -2.2], [10, -2.5], [9.5, -3]])('%s 比研究的起点还小，每次低 %s：改回全天后也不给起点', (icrBreakfast, error) => {
    const log = days(empty(), [20, 21, 22, 23, 24], error), old = version('v', { icrBreakfast })
    expect(report(log, { params: { ...params, icrBreakfast }, versions: [old] }).advice).toMatchObject({ kind: 'loosen', value: 12.5 })
    expect(after(log, {}, {}, old)).toEqual(FEW)
  })
  it.each<[string, Partial<Profile>]>([['核对时间', { reviewDelayMin: 240 }], ['体重', { weightKg: 60 }]])(
    '换过%s，偏低以后又换回来，更早的偏高不算新的记录', (_, change) => {
      const changed = { ...profile, ...change }, RISK = { kind: 'wait', reason: 'risk' }
      const log = days(empty(), [13, 14, 15, 16, 17], 1)
      for (const day of [13, 14, 15]) eat(log, at(day, 18))
      days(log, [20, 21, 22, 23, 24], -2, { minutes: changed.reviewDelayMin, key: candidateKey(changed) })
      expect(report(log, { profile: changed }).advice).toMatchObject({ kind: 'loosen', value: 12.5 })
      expect(report(log).advice).toEqual(RISK)
      const v = [version('v')]
      expect(report(log, { profile: changed, params: unset, versions: v }).advice).toEqual(NOT_HIGH)
      expect(report(log, { params: unset, versions: v }).advice).toEqual(RISK)
    })
  it.each<[string, Partial<Profile>]>([
    ['核对时间', { reviewDelayMin: 240 }], ['体重', { weightKg: 60 }], ['针型', { bolusInsulinId: 'lispro' }],
  ])('先偏低，换了%s以后偏高：来回换也不推荐多打，等偏低的过了 14 天', (_, change) => {
    const before = { ...profile, ...change }, RISK = { kind: 'wait', reason: 'risk' }, v = [version('v')]
    const lowThenHigh = (highs: number[]) => {
      const log = days(empty(), [13, 14, 15, 16, 17], -2, {
        minutes: before.reviewDelayMin, key: candidateKey(before), insulinId: before.bolusInsulinId,
      })
      highs.forEach((error, i) => eat(log, at(20 + i), { error }))
      for (const day of [20, 21, 22]) eat(log, at(day, 18))
      return log
    }
    const log = lowThenHigh(HIGH)
    expect(report(log, { profile: before }).advice).toMatchObject({ kind: 'loosen', value: 12.5 })
    expect(report(log).advice).toEqual(RISK)
    expect(report(log, { profile: before, params: unset, versions: v }).advice).toEqual(NOT_HIGH)
    expect(report(log, { params: unset, versions: v }).advice).toEqual(RISK)
    expect(report(lowThenHigh([1, 1, 1, 1]), { params: unset, versions: v }).advice).toEqual(FEW)
    expect(report(log, { now: at(28, 21) }).advice).toEqual(RISK) // 近 14 天还有 15、16、17 日
    expect(report(log, { now: at(29, 21) }).advice).toMatchObject({ kind: 'tighten', value: 10.1 })
  })
  it('旧版本里同一个系数打多过，换版本后有 5 天更新的偏高，仍然可以改小', () => {
    const log = days(empty(), [13, 14, 15, 16, 17], -2, { versionId: 'old' })
    HIGH.forEach((error, i) => eat(log, at(20 + i), { error }))
    for (const day of [20, 21, 22]) eat(log, at(day, 18))
    expect(report(log, { versions: [v109, version('old', { icrBreakfast: 10.9 })] }).advice)
      .toEqual({ kind: 'tighten', value: 10.1, low: 9.8, high: 10.1 })
  })
  it('三周前 10 打多过，现在没设：有 5 天新的偏高才改小，而且比 10 大', () => {
    const old = version('old', { icrBreakfast: 10 }), recent = (list: number[]) => {
      const log = days(days(empty(), [1, 2, 3, 4, 5], -2, { versionId: 'old' }), list, 1.5)
      for (const day of [20, 21, 22]) eat(log, at(day, 18))
      return report(log, { params: unset, versions: [version('v'), old] }).advice
    }
    expect(recent([20, 21, 22, 23])).toEqual(FEW)
    expect(recent([20, 21, 22, 23, 24])).toMatchObject({ kind: 'tighten', value: 10.9 })
  })
  it('一直偏高、从来没打多过的：先给起点，攒够记录再改小', () => {
    const log = empty(), v = version('v')
    const today = (day: number) => ({ params: unset, versions: [v], now: at(day, 21) })
    expect(report(log, today(1)).advice).toEqual({ kind: 'start', value: 10.9, low: 9.3, high: 10.9 })
    days(log, [2, 3, 4], 2)
    expect(report(log, today(4)).advice).toMatchObject({ kind: 'start', value: 10.9 })
    // 采用 10.9 以后换了版本，仍然偏高
    HIGH.forEach((error, i) => eat(log, at(5 + i), { error, versionId: 'next' }))
    for (const day of [5, 6, 7]) eat(log, at(day, 18), { versionId: 'next' })
    expect(after(log, { icrBreakfast: 10.9 }, { now: at(9, 21) }, v)).toEqual({ kind: 'tighten', value: 10.1, low: 9.8, high: 10.1 })
  })
  it('也不看现在的核对时间和针型', () => {
    const log = days(empty(), [20, 21, 22], -1.4)
    for (const change of [{ reviewDelayMin: 120 }, { bolusInsulinId: 'lispro' as const }]) {
      expect(report(log, { params: unset, versions: [version('v')], profile: { ...profile, ...change } }).advice).toEqual(FEW)
    }
  })
  it('30 天前 10.9 打多了，现在 12 又偏高，改小也不回到 10.9', () => {
    const log = days(empty(), [-6, -5, -4], -1, { versionId: 'old' })
    ;[3, 3.4, 2.6, 3, 3].forEach((error, i) => eat(log, at(20 + i), { error }))
    for (const day of [20, 21, 22]) eat(log, at(day, 18))
    expect(report(log, {
      params: { ...params, icrBreakfast: 12 }, versions: [version('v', { icrBreakfast: 12 }), version('old', { icrBreakfast: 10.9 })],
    }).advice).toEqual({ kind: 'tighten', value: 11, low: 11, high: 11, limited: 'safety' })
  })
  it('以前按全天系数略低，最近 5 天明显偏高，仍然可以改小', () => {
    const older = () => days(empty(), [-4, -3, -2, -1, 0, 1, 2, 3, 4, 5], -0.6), v = version('v')
    expect(report(older(), { params: unset, versions: [v] }).advice).toEqual(FEW)
    const log = older()
    ;[0.6, 1, 1.4, 1, 1].forEach((error, i) => eat(log, at(20 + i), { error }))
    for (const day of [20, 21, 22]) eat(log, at(day, 18))
    expect(report(log, { params: unset, versions: [v] }).advice).toMatchObject({ kind: 'tighten', value: 11.4 })
  })
  it('要 3 个不同日期，同一天两次只算一天，同一次试算和实测只算一次', () => {
    expect(after(days(empty(), [2, 3], -2), {})).toMatchObject(STARTS)
    const twice = days(empty(), [2], -2)
    for (const time of [at(3, 4, 30), at(3, 10)]) eat(twice, time, { error: -2 })
    expect(rowsOf(twice).map(r => r.quality)).toEqual(['strong', 'strong', 'strong'])
    expect(after(twice, {})).toMatchObject(STARTS)
    // −2、+1、+1.2 平均高于预计；−2 那次重复算就会变成低于预计
    const log = empty()
    ;[-2, 1, 1.2].forEach((error, i) => eat(log, at(2 + i), { error }))
    expect(highSince(log)).toMatchObject(FREE)
    const rows = rowsOf(log), twin = structuredClone(rows.find(r => r.trial.createdAt === at(2))!)
    twin.trial.id = 'twin'
    expect(after(log, {}, { rows: [...rows, twin] })).toMatchObject(FREE)
    expect(after(days(empty(), [2, 3, 4], -2), {})).toEqual(FEW)
  })
  it('含今天看 60 个本地日', () => {
    const first = 26 - 59
    expect(after(days(empty(), [first, first + 1, first + 2], -2), {})).toEqual(FEW)
    expect(after(days(empty(), [first - 1, first + 1, first + 2], -2), {})).toMatchObject(STARTS)
  })
  it('不可靠的、没吸收完的、快糖和午餐都不算', () => {
    const list = [2, 3, 4], disturbed = days(empty(), list, -2), lunch = empty()
    for (const day of list) { snack(disturbed, at(day, 9)); eat(lunch, at(day, 12), { error: -2 }) }
    for (const log of [disturbed, lunch, days(empty(), list, -2, { minutes: 120 }), days(empty(), list, -2, { absorptionMin: 60 })]) {
      expect(after(log, {})).toMatchObject(STARTS)
    }
  })
})

describe('研究的起点只给没有早餐记录的人', () => {
  const FEW = { kind: 'wait', reason: 'few' }, STARTS = { kind: 'start', value: 10.9, low: 9.3, high: 10.9 }
  const all = { params: unset, versions: [version('v')] }
  const next = version('next', { isf: 2.4 })
  /** 只改一样，早餐记录还是那些 */
  const CHANGES: [string, Parameters<typeof report>[1]][] = [
    ['敏感系数', { params: { ...unset, isf: 2.4 }, versions: [version('v'), next], profile: { ...profile, currentParamVersionId: 'next' } }],
    ['体重', { profile: { ...profile, weightKg: 60 } }],
    ['长效剂量', { profile: { ...profile, basalHabit: { ...profile.basalHabit, unitsPerDose: 14 } } }],
    ['校准期', { profile: { ...profile, calibrationMode: true }, targets: effectiveTargets(APP_DEFAULT_TARGETS, true) }],
    ['目标值', { profile: { ...profile, targets: { ...APP_DEFAULT_TARGETS, target: 7.5 } }, targets: { ...APP_DEFAULT_TARGETS, target: 7.5 } }],
    ['核对时间', { profile: { ...profile, reviewDelayMin: 240 } }],
    ['针型', { profile: { ...profile, bolusInsulinId: 'lispro' } }],
  ]
  it.each<[string, number[], number]>([
    ['close', [0.1, 0.2, 0, 0.1, 0.1], 0], ['shared', [1.2, 1, 1.4, 1.2, 1.2], 1.2],
    ['unclear', [-1.5, 5, 0, 4, 0], 0], ['notHigh', [-0.5, -0.6, -0.4, -0.5, -0.5], 0],
  ])('刚说过先不用设（%s），只改一样设置、或两周没复盘，都不会变成推荐先用 10.9', (reason, errors, dinner) => {
    const log = fiveHighBreakfasts(errors, dinner)
    expect(report(log, all).advice).toEqual({ kind: 'keep', reason })
    for (const [what, change] of CHANGES) expect(report(log, { ...all, ...change }).advice, what).toEqual(FEW)
    expect(report(log, { ...all, now: at(24 + 14, 21) }).advice).toEqual(FEW)
    expect(report(log, { ...all, now: at(22 + 59, 21) }).advice).toEqual(FEW) // 还有 22、23、24 日
    expect(report(log, { ...all, now: at(22 + 60, 21) }).advice).toEqual(STARTS)
  })
  it('别的设置下的记录也算，要满 3 个不同日期', () => {
    const log = empty()
    eat(log, at(20), { insulinId: 'lispro' })
    eat(log, at(21), { minutes: 240, versionId: 'old' })
    eat(log, at(21, 4), { minutes: 200 })
    expect(report(log, all).advice).toEqual(STARTS)
    eat(log, at(22), { key: 'old' })
    expect(report(log, all).advice).toEqual(FEW)
  })
  it('不能比较的早餐不算有记录', () => {
    const log = empty()
    for (const day of [20, 21]) eat(log, at(day))
    eat(log, at(22), { minutes: 120 })
    eat(log, at(23), { absorptionMin: 60 })
    eat(log, at(24))
    snack(log, at(24, 9))
    eat(log, at(25, 12))
    expect(report(log, all).advice).toEqual(STARTS)
  })
})

describe('随机记录：说过少打或不用多打以后，同样的记录不会又推荐多打', () => {
  function seeded(seed: number) {
    return () => {
      seed = (seed + 0x6D2B79F5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const SETTINGS: [string, Profile][] = [
    ['原来的设置', profile], ['换体重', { ...profile, weightKg: 60 }],
    ['换核对时间', { ...profile, reviewDelayMin: 240 }], ['换针型', { ...profile, bolusInsulinId: 'lispro' }],
    ['换长效剂量', { ...profile, basalHabit: { ...profile.basalHabit, unitsPerDose: 14 } }],
    ['进校准期', { ...profile, calibrationMode: true }],
  ]
  /** 按这份设置吃的一餐 */
  const under = (p: Profile): MealOptions => ({ insulinId: p.bolusInsulinId, minutes: p.reviewDelayMin, key: candidateKey(p) })
  /**
   * mixed 是夹进来的早餐占多少：换了针型、核对时间或体重，而且明显偏高；
   * switches 是隔几天换一次设置，现在用的可能是其中任何一种，不一定是最后一次记录时的。
   */
  it.each([['设置一直没变', 0, false], ['夹着别的设置', 0.25, false], ['设置来回换', 0, true]])('1000 组，%s', (_, mixed, switches) => {
    const next = seeded(20261226)
    const between = (from: number, to: number) => from + (to - from) * next()
    const pick = (from = 0) => SETTINGS[Math.floor(between(from, SETTINGS.length))]![1]
    const said = { 改回全天: 0, 改大一点: 0, 没设不用改: 0, 设了不用改: 0 }
    const kept: Record<string, number> = { close: 0, shared: 0, unclear: 0 }
    const later: Record<string, number> = {}
    for (let i = 0; i < 1000; i++) {
      const icrBreakfast = next() < 0.4 ? undefined : Math.round(between(9.5, 12.4) * 10) / 10
      // 同一个系数，中途可能换过一次敏感系数；误差每隔一段换一个水平
      const older = version('older', { icrBreakfast, isf: 2.3 }), current = version('v', { icrBreakfast })
      const newVersion = Math.floor(between(-33, 22)), log = empty()
      const today = switches ? pick() : profile
      let level = between(-1.5, 2), settings = today
      for (let day = -33; day <= 26; day++) {
        if (next() < 0.12) {
          level = between(-1.5, 2)
          if (switches) settings = pick()
        }
        const versionId = day < newVersion ? 'older' : 'v', carbs = Math.round(between(20, 70))
        const odd = next() < mixed, meal = { versionId, carbs, ...under(odd ? pick(1) : settings) }
        if (next() < 0.6) eat(log, at(day), { ...meal, error: (odd ? 2 : level) + between(-0.8, 0.8) })
        if (next() < 0.3) eat(log, at(day, 18), { ...meal, error: between(-0.5, 1) })
      }
      const rows = rowsOf(log)
      const see = (p: Profile, extra?: Partial<ParamVersion>) => {
        const v = extra ? version('next', { icrBreakfast, ...extra }) : current
        return report(log, {
          rows, profile: { ...p, currentParamVersionId: v.id }, versions: [older, current, ...(extra ? [v] : [])],
          params: { icr: v.icr, isf: v.isf, icrBreakfast: v.icrBreakfast },
          targets: effectiveTargets(p.targets, p.calibrationMode),
        })
      }
      const { advice } = see(today)
      const now: [string, BreakfastReport][] = [['敏感系数', see(today, { isf: 2.4 })], ['敏感系数又改回来', see(today, {})]]
      if (advice.kind === 'loosen') now.push(['照着改', see(today, { icrBreakfast: advice.value === 12.5 ? undefined : advice.value })])
      for (const [name, p] of SETTINGS) if (p !== today) now.push([name, see(p)])
      if (advice.kind === 'loosen' || (advice.kind === 'keep' && advice.reason !== 'atLimit')) {
        // 研究的起点只给没有记录的人：还能给起点的，是那份设置下有 3 天自己的记录
        for (const [name, r] of now) {
          if (r.advice.kind === 'start') expect(r.days, `第 ${i} 组，${name}`).toBeGreaterThanOrEqual(3)
        }
      }
      if (advice.kind === 'keep' && advice.reason in kept && icrBreakfast === undefined) kept[advice.reason]!++
      if (advice.kind === 'loosen') said[advice.value === 12.5 ? '改回全天' : '改大一点']++
      else if (advice.kind === 'keep' && advice.reason === 'notHigh') said[icrBreakfast === undefined ? '没设不用改' : '设了不用改']++
      else continue
      for (const [name, { advice: a }] of now) {
        expect(['start', 'tighten'], `第 ${i} 组，${name}：${JSON.stringify(a)}`).not.toContain(a.kind)
        const kind = a.kind === 'wait' ? 'wait ' + a.reason : a.kind
        later[kind] = (later[kind] ?? 0) + 1
      }
    }
    // 设置来回换时，同一份设置很难攒够记录，后两种原因很少见，合起来数
    const keeps = switches ? { 其他不用改: kept.close! + kept.shared! + kept.unclear! } : kept
    for (const [what, count] of Object.entries({ ...said, ...keeps })) expect(count, what).toBeGreaterThan(5)
    expect(later['wait few']).toBeGreaterThan(500)
    // 换回去以后本来会建议改小的，是被旧记录挡住的
    if (switches) expect(later['wait risk']).toBeGreaterThan(20)
  })
})

describe('回头核对用哪些实测', () => {
  const start = at(25)
  const RISK = { kind: 'wait', reason: 'risk' }
  /** 25 日一次没复盘的早餐，没设早餐系数：通过核对就给起点 10.9，5 小时后多打的约让血糖再低 1.3 */
  function check(add: (log: Log) => void, o: MealOptions = {}, more: Parameters<typeof report>[1] = {}) {
    const log = empty()
    eat(log, start, { reviewed: false, ...o })
    add(log)
    return report(log, { params: unset, versions: [version('v')], ...more }).advice
  }
  const reading = (minutes: number, value: number) => (log: Log) => { measure(log, start + minutes * MIN, value) }
  const STARTS = { kind: 'start', value: 10.9 }

  it('没有手记就没有可核对的，照给起点；历史里没有动态血糖仪读数', () => {
    expect(check(() => {})).toMatchObject(STARTS)
  })
  it('早餐后的手记套上新系数会低于安全下限，就不给', () => {
    expect(check(reading(300, 6))).toEqual(RISK)
    expect(check(reading(300, 6.4))).toMatchObject(STARTS)
  })
  it('只算到那时已经起作用的部分', () => {
    expect(check(reading(30, 6))).toMatchObject(STARTS)
    expect(check(reading(180, 6))).toEqual(RISK)
    expect(check(reading(180, 6.2))).toMatchObject(STARTS)
  })
  it('用那次试算的针型和药效曲线', () => {
    expect(check(reading(300, 6.2))).toEqual(RISK)
    expect(check(reading(300, 6.2), { insulinId: 'regular' })).toMatchObject(STARTS)
    expect(check(reading(300, 6.3))).toEqual(RISK)
    expect(check(log => {
      log.trials[0]!.context!.curveOverrides = { aspart: { type: 'exponential', tp: 75, td: 420 } }
      reading(300, 6.3)(log)
    })).toMatchObject(STARTS)
  })
  it('试算那一刻的血糖不算，之后的从头就算，本来就低于安全下限的直接挡住', () => {
    expect(check(reading(0, 4.6))).toMatchObject(STARTS)
    expect(check(reading(1, 4.9))).toEqual(RISK)
  })
  it.each(['下一餐', '下一针'])('只用到%s那一刻（含）', next => {
    const cut = (log: Log) => next === '下一餐' ? snack(log, start + 240 * MIN) : inject(log, start + 240 * MIN, 'aspart', 2)
    expect(check(log => { cut(log); reading(240, 6)(log) })).toEqual(RISK)
    expect(check(log => { cut(log); reading(241, 6)(log) })).toMatchObject(STARTS)
  })
  it('补糖之后测到低于安全下限，仍然算；不低于的还是只看到下一餐', () => {
    const sugar = (log: Log) => snack(log, at(25, 10), 15)
    expect(check(log => { sugar(log); reading(121, 4.6)(log) })).toEqual(RISK)
    expect(check(log => { sugar(log); reading(300, 4.9)(log) })).toEqual(RISK)
    expect(check(log => { sugar(log); reading(121, 5.4)(log) })).toMatchObject(STARTS)
    expect(check(reading(121, 5.4))).toEqual(RISK) // 没有补糖时要算
    expect(check(log => { sugar(log); reading(361, 4.6)(log) })).toMatchObject(STARTS)
  })
  it('下一针之后测到低于安全下限，不算这次早餐的', () => {
    expect(check(log => {
      snack(log, at(25, 12), 45)
      inject(log, at(25, 12), 'aspart', 4)
      reading(300, 4.6)(log)
    })).toMatchObject(STARTS)
  })
  it('别的日子偏高，也不能盖过补糖前后的偏低', () => {
    const log = fiveHighBreakfasts([3, 3.4, 2.6, 3, 3])
    eat(log, at(25), { reviewed: false })
    snack(log, at(25, 10), 15)
    measure(log, at(25, 10, 1), 4.6)
    expect(report(log).advice).toEqual(RISK)
  })
  it('自己的那一餐那一针（包括后来改过时间的）、没有碳水的、长效和 0 单位都不算下一餐或下一针', () => {
    expect(check(reading(300, 6), { mealOffsetMin: 15 })).toEqual(RISK)
    expect(check(log => { log.history.doses[0]!.time += 10 * MIN; reading(300, 6)(log) })).toEqual(RISK)
    expect(check(log => {
      snack(log, start + 200 * MIN, 0)
      inject(log, start + 210 * MIN, 'glargineU300', 12)
      inject(log, start + 220 * MIN, 'aspart', 0)
      reading(300, 6)(log)
    })).toEqual(RISK)
  })
  it('最多看 6 小时，不看还没到的时间', () => {
    expect(check(reading(360, 6))).toEqual(RISK)
    expect(check(reading(361, 6))).toMatchObject(STARTS)
    expect(check(reading(300, 6), {}, { now: start + 299 * MIN })).toMatchObject(STARTS)
    expect(check(reading(300, 6), {}, { now: start + 300 * MIN })).toEqual(RISK)
  })
  it('各个系数版本的早餐都核对，和那次真正用的系数比', () => {
    const versions = [version('v'), version('same'), version('all10', { icr: 10 }), version('breakfast10', { icrBreakfast: 10 })]
    expect(check(reading(300, 6), { versionId: 'same' }, { versions })).toEqual(RISK)
    expect(check(reading(300, 6), { versionId: 'all10' }, { versions })).toMatchObject(STARTS)
    expect(check(reading(300, 6), { versionId: 'breakfast10' }, { versions })).toMatchObject(STARTS)
    expect(check(reading(300, 4.9), { versionId: 'breakfast10' }, { versions })).toEqual(RISK)
  })
  it('找不到那个版本时按现在的系数算', () => {
    expect(check(reading(300, 6), { versionId: 'gone' })).toEqual(RISK)
    expect(check(reading(300, 6.4), { versionId: 'gone' })).toMatchObject(STARTS)
  })
  it('其他针型的早餐也核对', () => {
    expect(check(reading(300, 6), { insulinId: 'lispro' })).toEqual(RISK)
  })
  it('快糖、没吃碳水、没打短效的早餐和近 14 天以前的不核对，午餐也不核对', () => {
    for (const o of [{ absorptionMin: 60 }, { carbs: 0 }, { units: 0 }]) expect(check(reading(300, 6), o)).toMatchObject(STARTS)
    for (const time of [at(12), at(25, 12)]) {
      const log = empty()
      eat(log, time, { reviewed: false })
      measure(log, time + 300 * MIN, 6)
      expect(report(log, { params: unset, versions: [version('v')] }).advice).toMatchObject(STARTS)
    }
  })
  it('改小时也按同样的实测核对，会过低就少改', () => {
    const log = fiveHighBreakfasts([3, 3.4, 2.6, 3, 3])
    expect(report(log).advice).toMatchObject({ kind: 'tighten', value: 9.5, limited: 'step' })
    measure(log, at(24, 13), 6.2)
    expect(report(log).advice).toMatchObject({ kind: 'tighten', value: 9.8, limited: 'safety' })
  })
})

describe('卡片上的文案', () => {
  const NOTE = '这是按研究推的，不是按你的记录算的。'
  const text = (advice: BreakfastAdvice, more: Partial<BreakfastReport> = {}, p = params) =>
    breakfastText({ advice, total: 5, usable: 5, days: 5, meanError: 1, reasons: [], ...more }, p)
  const tighten = (more: object = {}): BreakfastAdvice => ({ kind: 'tighten', value: 10.1, low: 9.8, high: 10.1, ...more })

  it('起点就是研究的数：写研究范围，说明不是按他的记录算的', () => {
    expect(text({ kind: 'start', value: 10.9, low: 9.3, high: 10.9 }, {}, unset)).toEqual({
      title: '推荐先用 10.9', lines: ['范围约 9.3–10.9 克/单位，先从最保守的一头开始。', NOTE], action: '设为 10.9',
    })
    expect(text({ kind: 'start', value: 10.9, low: 10.9, high: 10.9 }, {}, unset)!.lines).toEqual([NOTE])
  })
  it('起点按他自己的平均少加了一点时，不说是研究的数', () => {
    expect(text({ kind: 'start', value: 11.3, low: 11.3, high: 11.3 }, {}, unset)).toEqual({
      title: '推荐先用 11.3', lines: ['这是按研究推的，又按你已有的早餐记录少加了一点。先用这个数，用几天再看。'], action: '设为 11.3',
    })
  })
  it('改小：几天、平均高多少、算出的范围', () => {
    expect(text(tighten())).toEqual({
      title: '建议改成 10.1',
      lines: ['近 14 天有 5 天早餐能比较，实测平均比预计高约 1.0。', '算下来约 9.8–10.1 克/单位，取打得较少的一头。'],
      action: '改成 10.1',
    })
  })
  it.each([
    ['step', '一次最多多打一成半，先改到这里，用几天再看。'], ['total', '这是上限。还偏高请找医生，不要再改小。'],
    ['safety', '看过去的早餐记录，再改小可能就打多了，先改到这里。'],
  ])('改小被限制住（%s）：不写范围，写为什么只改到这里', (limited, reason) => {
    expect(text(tighten({ low: 10.1, limited }))!.lines).toEqual(['近 14 天有 5 天早餐能比较，实测平均比预计高约 1.0。', reason])
  })
  it('改大：范围两头一样时不写范围', () => {
    const loosen: BreakfastAdvice = { kind: 'loosen', value: 12, low: 11.7, high: 12 }
    const compared = '近 14 天有 3 天早餐能比较，实测平均比预计低约 0.8。'
    expect(text(loosen, { days: 3, meanError: -0.8 })).toEqual({
      title: '建议改成 12', lines: [compared, '早餐可能打多了，算下来约 11.7–12 克/单位，取打得较少的一头。'], action: '改成 12',
    })
    expect(text({ ...loosen, low: 12 }, { days: 3, meanError: -0.8 })!.lines).toEqual([compared, '早餐可能打多了。'])
    expect(text(loosen, { days: 3, meanError: -0.04 })!.lines[0]).toBe('近 14 天有 3 天早餐能比较。')
  })
  it.each([[9.3, 34], [8, 56]])('已经到上限：早餐 %s 时写实际多打的百分比 %s', (icrBreakfast, percent) => {
    expect(text({ kind: 'keep', reason: 'atLimit' }, {}, { ...params, icrBreakfast })).toEqual({
      title: '已经到上限', lines: [`早餐比全天多打约 ${percent}%，已经到推荐的上限。还偏高请找医生，不要再改小。`],
    })
  })
  it('平均误差四舍五入后是 0 时，不写那一句', () => {
    expect(text(tighten(), { meanError: 0.04 })!.lines[0]).toBe('近 14 天有 5 天早餐能比较。')
    expect(text(tighten(), { meanError: 0.05 })!.lines[0]).toContain('高约 0.1')
  })
  it('早餐后低过：改回和全天一样', () => {
    expect(text({ kind: 'reset', value: 12.5, lows: 2 })).toEqual({
      title: '建议先改回和全天一样', lines: ['近 14 天早餐后有 2 次低血糖。'], action: '改回和全天一样',
    })
  })
  it.each<[BreakfastAdvice, string, string]>([
    [{ kind: 'keep', reason: 'notHigh' }, '先不用改', '早餐实测没有高于预计，不用多打。'],
    [{ kind: 'keep', reason: 'close' }, '先不用改', '早餐实测平均和预计接近。'],
    [{ kind: 'keep', reason: 'unclear' }, '先不用改', '早餐平均偏高，但还看不准。先不改，再记几天。'],
    [{ kind: 'keep', reason: 'shared' }, '先不用改', '午餐或晚餐平均也比预计高一些。去掉这部分，早餐多出来的不多，先不用单独改早餐。'],
    [{ kind: 'wait', reason: 'recentLow' }, '先不推荐多打', '近 14 天出现过低血糖，请先和医生核对。'],
    [{ kind: 'wait', reason: 'dawn' }, '先测早上会升多少', '早上不吃也会升，先把「早上会升」测完。'],
    [{ kind: 'wait', reason: 'few' }, '记录还不够', '要有 5 天能比较的早餐，现在有 2 天。'],
    [{ kind: 'wait', reason: 'peers' }, '还缺午餐或晚餐', '要有 3 天能比较的午餐或晚餐，才看得出是不是只有早餐偏高。'],
    [{ kind: 'wait', reason: 'risk' }, '先不推荐多打', '看过去的早餐记录，再加量可能就打多了。请先和医生核对。'],
  ])('%o 不给按钮', (advice, title, line) => {
    expect(text(advice, { days: 2, meanError: 0 })).toEqual({ title, lines: [line] })
  })
  it('没设早餐系数时写「先不用设」', () => {
    for (const reason of ['notHigh', 'close', 'shared', 'unclear'] as const) {
      expect(text({ kind: 'keep', reason }, {}, unset)!.title).toBe('先不用设')
    }
  })
  it('算出来的数存不了时什么都不写', () => {
    const p = { ...unset, icr: 2.2 }, advice: BreakfastAdvice = { kind: 'start', value: 2, low: 2, high: 2 }
    expect(text(advice, {}, p)).toMatchObject({ action: '设为 2' })
    expect(text({ ...advice, value: 1.9 }, {}, p)).toBeUndefined()
  })
})

describe('复盘时间太短的提醒', () => {
  it('普通早餐到那时还没吸收到九成才写，小时数按设置写', () => {
    const line = (hours: string) => `复盘时间设的是 ${hours} 小时，早餐多半还没吸收完，没法比较。可以在设置里改成 3 小时或更久。`
    expect(reviewTooEarly(120)).toBe(line('2'))
    expect(reviewTooEarly(90)).toBe(line('1.5'))
    expect(reviewTooEarly(130)).toBe(line('2.2')) // 87%
    for (const minutes of [150, 180, 210, 240]) expect(reviewTooEarly(minutes)).toBeUndefined()
  })
})

describe('照建议改完以后的系数', () => {
  it('只改早餐系数，和全天一样时就是不单独设', () => {
    expect(breakfastChange({ kind: 'tighten', value: 10.1, low: 9.8, high: 10.1 }, params)).toEqual({ ...params, icrBreakfast: 10.1 })
    for (const advice of [{ kind: 'reset', value: 12.5, lows: 1 }, { kind: 'loosen', value: 12.5, low: 12, high: 12.5 }] as const) {
      expect(breakfastChange(advice, params)).toEqual({ icr: 12.5, isf: 2.5, icrBreakfast: undefined })
    }
  })
  it('没有数、或者数在 2–50 以外，就没有可改的', () => {
    expect(breakfastChange({ kind: 'wait', reason: 'few' }, params)).toBeUndefined()
    expect(breakfastChange({ kind: 'keep', reason: 'close' }, params)).toBeUndefined()
    expect(breakfastChange({ kind: 'start', value: 1.9, low: 1.9, high: 1.9 }, { ...unset, icr: 2.1 })).toBeUndefined()
  })
})

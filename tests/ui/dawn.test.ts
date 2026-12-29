import { describe, expect, it } from 'vitest'
import type { CalibRecord, ParamVersion, Profile, TrialRecord } from '../../src/data/schema'
import { scaleDawn } from '../../src/engine/dawn'
import { adviseDawn, type DawnAdvice } from '../../src/engine/dawnReview'
import { resolveCatalog } from '../../src/engine/insulinCurve'
import { APP_DEFAULT_TARGETS } from '../../src/engine/params'
import { predictedAt } from '../../src/engine/review'
import { localDateKey } from '../../src/engine/time'
import { runTrial, type TrialForm } from '../../src/engine/trial'
import type { DawnRise, InsulinId } from '../../src/engine/types'
import { candidateKey } from '../../src/ui/candidate'
import { dawnEvidence, dawnReport, dawnReportText, riseIn, type DawnReport } from '../../src/ui/dawn'
import { buildReviewRow, type ReviewHistory, type ReviewRow } from '../../src/ui/reviewEvidence'
import { DAWN, DAWN_HABIT } from '../helpers'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
/** 12 月几号的几点 */
const at = (day: number, hour = 8, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
const now = at(26, 21) // 近 14 天是 12 月 13–26 日
const profile = {
  currentParamVersionId: 'v', bolusInsulinId: 'aspart', reviewDelayMin: 180, maxBolus: 10, curveOverrides: {},
  basalHabit: DAWN_HABIT, targets: APP_DEFAULT_TARGETS,
} as unknown as Profile
const version = (id: string, dawn?: DawnRise): ParamVersion => ({ id, createdAt: at(1), icr: 12.5, isf: 2.5, dawn, source: 'calibrated' })
/** v：现在用的，已启用；off：没启用；old：另一版，早上会升一样；less：另一版，早上会升不一样 */
const versions = [version('v', DAWN), version('off'), version('old', DAWN), version('less', scaleDawn(DAWN, 0.8))]

interface Log { trials: TrialRecord[]; history: ReviewHistory; tests: CalibRecord[] }
const empty = (): Log => ({ trials: [], history: { bg: [], doses: [], meals: [], exercises: [] }, tests: [] })
interface MealOptions {
  error?: number; minutes?: number; reviewed?: boolean; versionId?: string; insulinId?: InsulinId; units?: number
  absorptionMin?: number; key?: string; hypo?: number
}
/** 记一次早餐：起点 8，预测一直是 8，默认 3 小时后复盘。8:00 吃的，预测里算了 3.7 − 0.4 = 3.3 */
function eat(log: Log, start: number, o: MealOptions = {}): void {
  const { error = 0, minutes = 180, reviewed = true, versionId = 'v', insulinId = 'aspart', units = 4, absorptionMin = 180,
    key = candidateKey(profile), hypo = APP_DEFAULT_TARGETS.hypo } = o
  const id = String(start), measured = start + minutes * MIN
  log.trials.push({
    id, createdAt: start, paramVersionId: versionId, targets: { ...APP_DEFAULT_TARGETS, hypo }, warnings: [],
    form: { bg: 8, trend: 'flat', insulinId, units, carbs: 45, mealOffsetMin: 0, absorptionMin },
    prediction: [{ t: start, bg: 8 }, { t: start + 360 * MIN, bg: 8 }], doseId: 'd' + id, mealId: 'm' + id, bgId: 'b' + id,
    review: { dueAt: measured, ...(reviewed && { actualBg: 8 + error, measuredAt: measured, bgId: 'r' + id }) },
    context: { iob: 0, durationMin: 300, curveOverrides: {}, exerciseScale: 1, contextKey: key, basalHabit: DAWN_HABIT },
  })
  log.history.doses.push({ id: 'd' + id, time: start, insulinId, units, role: 'bolus', source: 'trial' })
  log.history.meals.push({ id: 'm' + id, time: start, totalCarbs: 45, absorptionMin, items: [] })
  measure(log, start, 8, 'b' + id)
  if (reviewed) measure(log, measured, 8 + error, 'r' + id)
}
const measure = (log: Log, time: number, value: number, id = 'x' + time) =>
  log.history.bg.push({ id, time, value, trend: 'flat', source: 'manual' })
/** 从 first 日起每天一次 */
function days(log: Log, first: number, errors: number[], o: MealOptions = {}): Log {
  errors.forEach((error, i) => eat(log, at(first + i), { error, ...o }))
  return log
}
/** 和应用读取的顺序一样：试算新的在前，历史按时间升序 */
function input(log: Log, dawn: DawnRise | undefined, more: { now?: number; profile?: Profile; versions?: ParamVersion[]; hypo?: number } = {}) {
  const until = more.now ?? now
  log.trials.sort((a, b) => b.createdAt - a.createdAt)
  for (const list of Object.values(log.history)) (list as { time: number }[]).sort((a, b) => a.time - b.time)
  const rows: ReviewRow[] = log.trials.filter(t => t.review?.actualBg !== undefined).map(t => buildReviewRow(t, log.history, until))
  return {
    ...log, rows, versions: more.versions ?? versions, profile: more.profile ?? profile, now: until,
    params: { icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn }, targets: { ...APP_DEFAULT_TARGETS, hypo: more.hypo ?? 3.9 },
  }
}
const report = (log: Log, dawn = DAWN, more: Parameters<typeof input>[2] = {}) => dawnReport(input(log, dawn, more))
const evidence = (log: Log, more: Parameters<typeof input>[2] = {}) => dawnEvidence(input(log, DAWN, more))

describe('dawnReport：用哪些早餐', () => {
  it('3 天早餐平均低于预计：建议按比例改小', () => {
    const r = report(days(empty(), 20, [-1, -0.5, -0.5]))
    expect(r).toMatchObject({ days: 3, advice: { kind: 'reduce', dawn: { basal: DAWN_HABIT } } })
    expect(r.advice.kind === 'reduce' && r.advice.dawn.points.map(p => p.left)).toEqual([2.9, 2.4, 2.1, 0.3, 0])
    expect(r.meanError).toBeCloseTo(-2 / 3)
  })
  it('没有记录', () => {
    expect(report(empty())).toEqual({ advice: { kind: 'wait', days: 0 }, days: 0, meanError: 0 })
  })
  it('预测里算进去不到 0.5 的不算：快测完时才吃的', () => {
    const late = (minute: number, dawn?: DawnRise) => {
      const log = empty()
      for (const day of [20, 21, 22]) eat(log, at(day, 10, minute), { error: -1 })
      return report(log, dawn).days
    }
    expect(late(57)).toBe(3) // 剩 0.52
    expect(late(58)).toBe(0) // 剩 0.48
    // 两次测试合起来的那条：10:55 剩 0.43
    const merged: DawnRise = { ...DAWN, points: [[485, 3], [540, 2.7], [545, 2.6], [600, 1.8], [605, 1.7], [660, 0.3], [665, 0.1], [720, 0]]
      .map(([min, left]) => ({ min: min!, left: left! })) }
    expect(late(55, merged)).toBe(0)
  })
  it.each<[string, MealOptions]>([
    ['核对太早', { minutes: 120 }], ['快糖', { absorptionMin: 60 }], ['没复盘', { reviewed: false }],
  ])('%s的不算', (_, o) => {
    expect(report(days(empty(), 20, [-1, -1, -1], o))).toMatchObject({ days: 0, advice: { kind: 'wait', days: 0 } })
  })
  it('午餐、近 14 天以前的不算', () => {
    const log = days(empty(), 12, [-1, -1, -1])
    eat(log, at(20, 12), { error: -1 })
    expect(report(log).advice).toEqual({ kind: 'wait', days: 2 })
  })
  it('早餐后有过低血糖：先停用，不看哪一版、有没有复盘；15 天前的不管', () => {
    const LOW = { kind: 'stop', reason: 'low' }
    for (const o of [{}, { reviewed: false }, { versionId: 'off' }, { insulinId: 'lispro' as const }]) {
      const log = days(empty(), 20, [1, 1, 1])
      eat(log, at(24), o)
      measure(log, at(24, 10), 3.5)
      expect(report(log).advice).toEqual(LOW)
    }
    const early = empty()
    eat(early, at(12))
    measure(early, at(12, 10), 3.5)
    expect(report(early).advice).toEqual({ kind: 'wait', days: 0 })
  })
})

describe('dawnReport：早上会升没变，只换过系数或设置', () => {
  const WAIT = { advice: { kind: 'wait', days: 0 }, days: 0, meanError: 0 }
  const SMALL = { kind: 'stop', reason: 'small' }
  it.each<[string, MealOptions]>([
    ['系数版本', { versionId: 'old' }], ['目标等设置', { key: 'other' }], ['短效', { insulinId: 'lispro' }], ['复盘时间', { minutes: 240 }],
  ])('换了%s：之前说过的改小、停用还在，偏高、接近、不满 3 天的不看', (_, o) => {
    expect(report(days(empty(), 18, [-2.8, -2.8, -2.8], o))).toMatchObject({ days: 3, advice: SMALL })
    expect(report(days(empty(), 18, [-1, -1, -1], o))).toMatchObject({ days: 3, advice: { kind: 'reduce' } })
    for (const errors of [[1, 1, 1], [-0.1, -0.1, -0.1], [-2.8, -2.8]]) expect(report(days(empty(), 18, errors, o))).toEqual(WAIT)
  })
  it('写的天数和相差，是给出建议的那几次的', () => {
    const r = report(days(days(empty(), 16, [-2.5, -2.5, -2.5], { versionId: 'old' }), 20, [1, 1]))
    expect(r).toMatchObject({ days: 3, advice: SMALL })
    expect(r.meanError).toBeCloseTo(-2.5)
  })
  it('现在的记录满 3 天就只看现在的；还不够、之前的也不用改时，写现在有几天', () => {
    const before = days(empty(), 16, [-2.5, -2.5, -2.5], { versionId: 'old' })
    expect(report(days(before, 20, [1, 1, 1]))).toMatchObject({ days: 3, advice: { kind: 'keep', reason: 'high' } })
    expect(report(days(days(empty(), 16, [1, 1, 1], { versionId: 'old' }), 20, [-1, -1]))).toMatchObject({ days: 2, advice: { kind: 'wait', days: 2 } })
  })
  it('改小或停用以后就没有了：早上会升不一样的版本、没启用的都不看', () => {
    const log = days(empty(), 18, [-2.5, -2.5, -2.5])
    expect(report(log)).toMatchObject({ advice: SMALL })
    const reduced = scaleDawn(DAWN, 0.5)
    expect(report(log, reduced, { profile: { ...profile, currentParamVersionId: 'new' }, versions: [...versions, version('new', reduced)] })).toEqual(WAIT)
    for (const versionId of ['less', 'off']) expect(report(days(empty(), 18, [-2.5, -2.5, -2.5], { versionId }))).toEqual(WAIT)
  })
  it('换过几次：看最近那组说要改的；两组各 2 天不合起来', () => {
    const two = (first: number[], then: number[]) => report(days(days(empty(), 14, first, { versionId: 'old' }), 18, then, { key: 'other' })).advice.kind
    expect(two([-2.5, -2.5, -2.5], [-1, -1, -1])).toBe('reduce')
    expect(two([-1, -1, -1], [-2.5, -2.5, -2.5])).toBe('stop')
    expect(two([-1, -1, -1], [1, 1, 1])).toBe('reduce')
    expect(two([-2.5, -2.5], [-2.5, -2.5])).toBe('wait')
  })
  it('还是只看近 14 天', () => {
    expect(report(days(empty(), 12, [-2.5, -2.5, -2.5], { versionId: 'old' }))).toEqual(WAIT)
  })

  it('说了改小或停用的，不管是哪一组说的，之前的测试一定不能再用', () => {
    let seed = 11
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const pick = <T,>(xs: T[]): T => xs[Math.floor(next() * xs.length)]!
    const NOW_SETUP: MealOptions = {}
    const SAME_RISE: MealOptions[] = [{ versionId: 'old' }, { key: 'other' }, { insulinId: 'lispro' }, { minutes: 240 }, { versionId: 'old', key: 'other' }]
    const OTHER_RISE: MealOptions[] = [{ versionId: 'less' }, { versionId: 'off' }]
    const seen = { current: 0, earlier: 0, reduce: 0, small: 0, none: 0 }
    const saysLess = (a: DawnAdvice) => a.kind === 'reduce' || a.kind === 'stop'
    for (let i = 0; i < 300; i++) {
      const log = empty(), until = at(28, 21)
      // 28 天里换过两三次，最后是现在用的；每一段另有自己的偏差
      const setups = [pick(SAME_RISE), pick([...SAME_RISE, ...OTHER_RISE]), NOW_SETUP]
      const starts = [1, 8 + Math.floor(next() * 12), 20 + Math.floor(next() * 9)]
      const levels = setups.map(() => 4 * next() - 3)
      const eaten = new Map<MealOptions, { date: string; time: number; error: number; rise: number }[]>()
      for (let day = 1; day <= 28; day++) {
        if (next() < 0.35) continue
        const n = starts.findLastIndex(from => day >= from), o = setups[n]!
        const error = Math.round((levels[n]! + 2 * next() - 1) * 10) / 10
        eat(log, at(day), { ...o, error })
        // 3 小时后剩 0.4，4 小时后升完
        if (day >= 15) eaten.set(o, [...eaten.get(o) ?? [], { date: localDateKey(at(day)), time: at(day), error, rise: o.minutes ? 3.7 : 3.3 }])
      }
      const groups = [...eaten].map(([o, samples]) => ({ o, last: samples.at(-1)!.time, advice: adviseDawn({ dawn: DAWN, samples, breakfastLows: 0 }) }))
      const current = groups.find(g => g.o === NOW_SETUP)
      const earlier = groups.filter(g => SAME_RISE.includes(g.o) && saysLess(g.advice)).sort((a, b) => b.last - a.last)[0]
      const from = current && current.advice.kind !== 'wait' ? current : earlier

      const more = { now: until }, { advice } = report(log, DAWN, more)
      expect(advice, `第 ${i} 组`).toEqual(from?.advice ?? current?.advice ?? { kind: 'wait', days: 0 })
      if (!from || !saysLess(advice)) { seen.none++; continue }
      expect(evidence(log, more).tooMuchAt, `第 ${i} 组`).toBeGreaterThanOrEqual(from.last)
      seen[from === current ? 'current' : 'earlier']++
      seen[advice.kind === 'reduce' ? 'reduce' : 'small']++
    }
    for (const count of Object.values(seen)) expect(count, JSON.stringify(seen)).toBeGreaterThan(20)
  })
})

describe('riseIn', () => {
  const ctx = { catalog: resolveCatalog(undefined), targets: APP_DEFAULT_TARGETS, basalHabit: DAWN_HABIT, penStep: 1 as const, maxBolus: 15, history: { doses: [], meals: [] } }
  const predict = (form: TrialForm, now: number, dawn?: DawnRise) => {
    const r = runTrial(form, { ...ctx, now, params: { icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn } })
    if (r.status !== 'ok') throw new Error(r.status)
    return r.prediction.points
  }
  it.each([[8, 0], [8, 20], [9, 40], [10, 50], [6, 30]])('和试算里多出来的一样：%i:%i 吃的', (hour, minute) => {
    for (const trend of ['flat', 'up', 'down'] as const) for (const mealOffsetMin of [0, 30] as const) for (const minutes of [150, 180, 240]) {
      const start = at(20, hour, minute), time = start + minutes * MIN
      const form: TrialForm = { bg: 8, trend, insulinId: 'aspart', units: 4, carbs: 45, mealOffsetMin, absorptionMin: 180 }
      const diff = predictedAt(predict(form, start, DAWN), time) - predictedAt(predict(form, start), time)
      const rise = riseIn({ trial: { createdAt: start, form }, sample: { time } }, DAWN)
      expect(Math.abs(rise - diff), `${trend} ${mealOffsetMin} ${minutes}`).toBeLessThan(0.05)
    }
  })
})

describe('dawnReportText', () => {
  const text = (errors: number[]) => dawnReportText(report(days(empty(), 20, errors)))
  const STOP = '停用「早上会升」'
  it('改小', () => {
    expect(text([-1, -0.5, -0.5])).toEqual({
      title: '建议改成约升 2.9', lines: ['近 14 天有 3 天早餐能比较，实测平均比预计低约 0.7，早餐可能打多了。'], action: '改成约升 2.9',
    })
  })
  it('停用：早餐后低过，或者改小后不到 1.1', () => {
    const log = days(empty(), 20, [1, 1, 1])
    measure(log, at(21, 10), 3.5)
    expect(dawnReportText(report(log))).toEqual({ title: '建议先停用', lines: ['近 14 天早餐后有过低血糖。'], action: STOP })
    expect(text([-2.5, -2.5, -2])).toEqual({ title: '建议先停用', lines: ['实测平均比预计低约 2.3，改小后就不到 1.1 了。'], action: STOP })
  })
  it('不改：没有按钮', () => {
    expect(text([1, 1, 1])).toEqual({ title: '先不改', lines: ['实测平均比预计高约 1.0。这里不会往上加，可以重新测一次。还偏高请找医生。'] })
    expect(text([-0.2, -0.1, -0.1])).toEqual({ title: '先不用改', lines: ['早餐实测平均和预计接近。'] })
  })
  it('还不够：写现在有几天', () => {
    expect(text([-1, -1])).toEqual({ title: '记录还不够', lines: ['要有 3 天能比较的早餐，现在有 2 天。'] })
    expect(text([]).lines).toEqual(['要有 3 天能比较的早餐，现在有 0 天。'])
  })
  it('相差四舍五入后是 0：写一点，不写约 0.0', () => {
    const r = (advice: DawnAdvice, meanError: number): DawnReport => ({ advice, days: 3, meanError })
    expect(dawnReportText(r({ kind: 'reduce', dawn: scaleDawn(DAWN, 0.9) }, -0.04)).lines).toEqual(['近 14 天有 3 天早餐能比较，实测平均比预计低一点，早餐可能打多了。'])
    expect(dawnReportText(r({ kind: 'stop', reason: 'small' }, -0.04)).lines).toEqual(['实测平均比预计低一点，改小后就不到 1.1 了。'])
    expect(dawnReportText(r({ kind: 'keep', reason: 'high' }, 0.04)).lines[0]).toContain('实测平均比预计高一点。这里')
  })
})

describe('dawnEvidence：近 14 天有没有低血糖', () => {
  const lowAt = (time: number, value = 3.8, more = {}) => {
    const log = empty()
    measure(log, time, value)
    return evidence(log, more).recentLow
  }
  it('任何一次手记低于低血糖线，从现在往前数 14 个 24 小时', () => {
    expect(evidence(empty()).recentLow).toBe(false)
    expect(lowAt(at(25, 3))).toBe(true)
    expect(lowAt(at(25, 3), 3.9)).toBe(false)
    expect(lowAt(at(25, 3), 4.1, { hypo: 4.2 })).toBe(true)
    expect(lowAt(now - 14 * DAY)).toBe(true) // 比 14 个本地日早 3 小时
    expect(lowAt(now - 14 * DAY - HOUR)).toBe(false)
  })
  it('试算当时的低血糖线更高：按当时的算', () => {
    const log = empty()
    eat(log, at(24, 18), { reviewed: false, hypo: 4.3 })
    measure(log, at(24, 20), 4.1)
    expect(evidence(log).recentLow).toBe(true)
  })
  it('复盘里填过低血糖，那条血糖记录删了也算', () => {
    const low = (day: number, error: number, hypo?: number) => {
      const log = empty()
      eat(log, at(day, 18), { error })
      log.history.bg = log.history.bg.filter(b => b.value > 5)
      return evidence(log, { hypo }).recentLow
    }
    expect(low(24, -4.5)).toBe(true)
    expect(low(24, -3.9)).toBe(false)
    expect(low(24, -3.9, 4.3)).toBe(true) // 按现在的线才算低
    expect(low(11, -4.5)).toBe(false)
  })
  it('专项测试中途偏低停过，或者填的最低偏低：哪一步都算', () => {
    const test = (over: Partial<CalibRecord>) => evidence({ ...empty(), tests: [{
      id: 't', kind: 'meal', insulinId: 'aspart', startedAt: at(20, 12), dueAt: at(20, 17), startBg: 8, status: 'void', voidReason: 'low', finishedAt: at(20, 14), ...over,
    }] }).recentLow
    for (const kind of ['basal', 'dawn', 'meal', 'correction'] as const) expect(test({ kind })).toBe(true)
    expect(test({ voidReason: 'cancelled' })).toBe(false)
    expect(test({ voidReason: 'interfered' })).toBe(false)
    const done = { kind: 'basal', status: 'done', voidReason: undefined, maxBg: 8 } as const
    expect(test({ ...done, minBg: 3.8 })).toBe(true)
    expect(test({ ...done, minBg: 7 })).toBe(false)
    expect(test({ finishedAt: now - 14 * DAY })).toBe(true)
    expect(test({ finishedAt: now - 14 * DAY - HOUR })).toBe(false)
  })
})

describe('dawnEvidence：最后一次打多了是什么时候', () => {
  const tooMuch = (log: Log, more: Parameters<typeof input>[2] = {}) => evidence(log, more).tooMuchAt
  /** 换到别的版本以后 */
  const now2 = (id: string) => ({ profile: { ...profile, currentParamVersionId: id } })

  it('复盘说过改小或停用，从那次早餐算起；停用、恢复旧版本以后也一样', () => {
    for (const errors of [[-1, -0.5, -0.5], [-2.5, -2.5, -2]]) {
      const log = days(empty(), 20, errors)
      for (const more of [{}, now2('off'), now2('old')]) expect(tooMuch(log, more)).toBe(at(22))
    }
  })
  it('只低一点点、偏高、不满 3 天的都不算', () => {
    for (const errors of [[-0.2, -0.1, -0.1], [1, 1, 1], [-2, -2]]) expect(tooMuch(days(empty(), 20, errors))).toBeUndefined()
  })
  it('没启用的那几天合计低于预计也算', () => {
    expect(tooMuch(days(empty(), 20, [-0.2, -0.1, -0.1], { versionId: 'off' }))).toBe(at(22))
    expect(tooMuch(days(empty(), 20, [1, 1, 1], { versionId: 'off' }))).toBeUndefined()
  })
  it('分在两个版本、两种设置里各 2 天，不合起来看', () => {
    for (const o of [{ versionId: 'old' }, { key: 'other' }, { minutes: 240 }]) {
      expect(tooMuch(days(days(empty(), 18, [-1, -1]), 20, [-1, -1], o))).toBeUndefined()
    }
  })
  it('启用的版本里，算进去不到 0.5 的早餐不能把偏低抵消掉', () => {
    const log = days(days(empty(), 20, [-1]), 22, [-0.5, -0.5])
    eat(log, at(21, 10, 58), { error: 9 })
    expect(tooMuch(log)).toBe(at(23))
    expect(report(log).advice.kind).toBe('reduce')
  })
  it('更早的偏高过期以后卡片才说打多了：之后没有新的早餐也算', () => {
    const log = days(days(empty(), 8, [3, 3, 3]), 20, [-1, -1, -1])
    expect(report(log).advice.kind).toBe('reduce')
    expect(tooMuch(log)).toBe(at(22))
  })
  it('早餐后低过也算，和偏低的比，取晚的', () => {
    const log = empty()
    eat(log, at(24), { reviewed: false, versionId: 'off' })
    measure(log, at(24, 10), 3.5)
    expect(tooMuch(log)).toBe(at(24))
    expect(tooMuch(days(log, 20, [-1, -1, -1]))).toBe(at(24))
    const later = days(empty(), 23, [-1, -1, -1])
    eat(later, at(20), { reviewed: false })
    measure(later, at(20, 10), 3.5)
    expect(tooMuch(later)).toBe(at(25))
  })
  it('午餐、没打短效的、不可靠的都不算', () => {
    const lunch = empty(), snacked = days(empty(), 20, [-1, -1, -1])
    for (const day of [20, 21, 22]) {
      eat(lunch, at(day, 12), { error: -1 })
      snacked.history.meals.push({ id: 's' + day, time: at(day, 9), totalCarbs: 20, absorptionMin: 60, items: [] })
    }
    for (const log of [lunch, snacked, days(empty(), 20, [-1, -1, -1], { units: 0 })]) expect(tooMuch(log)).toBeUndefined()
  })
})

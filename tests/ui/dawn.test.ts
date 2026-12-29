import { describe, expect, it } from 'vitest'
import type { CalibRecord, ParamVersion, Profile, TrialRecord } from '../../src/data/schema'
import { dawnLeft, scaleDawn } from '../../src/engine/dawn'
import { steadyBasal } from '../../src/engine/calibrate'
import { adviseDawn, type DawnAdvice } from '../../src/engine/dawnReview'
import { dawnState } from '../../src/engine/dawnTest'
import { resolveCatalog } from '../../src/engine/insulinCurve'
import { APP_DEFAULT_TARGETS } from '../../src/engine/params'
import { predictedAt } from '../../src/engine/review'
import { localDateKey } from '../../src/engine/time'
import { runTrial, type TrialForm } from '../../src/engine/trial'
import type { DawnRise, InsulinId } from '../../src/engine/types'
import { candidateKey } from '../../src/ui/candidate'
import { dawnEvidence, dawnReport, dawnReportText, givesLess, riseIn, type DawnReport } from '../../src/ui/dawn'
import { dawnLines } from '../../src/ui/dawnText'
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
const version = (id: string, dawn?: DawnRise, createdAt = at(1)): ParamVersion => ({ id, createdAt, icr: 12.5, isf: 2.5, dawn, source: 'calibrated' })
/** v：现在用的，已启用；old：上一版，早上会升一样；off：再早一版，没启用；before：最早启用的那版 */
const versions = [version('v', DAWN, at(1, 3)), version('old', DAWN, at(1, 2)), version('off', undefined, at(1, 1)), version('before', DAWN, at(1, 0))]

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
/** dawn 是现在用的，和现在那一版里存的一样 */
function report(log: Log, dawn = DAWN, more: Parameters<typeof input>[2] = {}) {
  const a = input(log, dawn, more)
  return dawnReport({ ...a, versions: a.versions.map(v => (v.id === a.profile.currentParamVersionId ? { ...v, dawn } : v)) })
}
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
  it('停用以后就没有了；没启用的、停用以前的都不看', () => {
    for (const versionId of ['off', 'before']) expect(report(days(empty(), 18, [-2.5, -2.5, -2.5], { versionId }))).toEqual(WAIT)
  })
  it('换过几次：看最近那组说要改的；两组各 2 天不合起来', () => {
    const two = (first: number[], then: number[]) => report(days(days(empty(), 14, first, { versionId: 'old' }), 18, then, { key: 'other' })).advice.kind
    expect(two([-2.5, -2.5, -2.5], [-1, -1, -1])).toBe('reduce')
    expect(two([-1, -1, -1], [-2.5, -2.5, -2.5])).toBe('stop')
    expect(two([-1, -1, -1], [1, 1, 1])).toBe('reduce')
    expect(two([-2.5, -2.5], [-2.5, -2.5])).toBe('wait')
  })
  it('哪组最近，看算进去的早餐，不看没算的', () => {
    const log = days(days(empty(), 14, [-1, -1, -1], { versionId: 'old' }), 18, [-2.5, -2.5, -2.5], { key: 'other' })
    eat(log, at(24, 10, 58), { versionId: 'old', error: -1 }) // 那时只剩 0.48
    expect(report(log).advice).toEqual(SMALL)
  })
  it('还是只看近 14 天', () => {
    expect(report(days(empty(), 12, [-2.5, -2.5, -2.5], { versionId: 'old' }))).toEqual(WAIT)
  })
})

/** 一版接一版，从旧到新，最后是现在用的 */
type Chain = [id: string, dawn?: DawnRise][]
const inTurn = (chain: Chain) => ({
  versions: chain.map(([id, dawn], i) => version(id, dawn, at(1, 0, i))).reverse(), profile: { ...profile, currentParamVersionId: chain.at(-1)![0] },
})
const after = (log: Log, ...chain: Chain) => report(log, chain.at(-1)![1]!, inTurn(chain))

describe('dawnReport：改小过以后，还看改小之前的早餐', () => {
  const WAIT = { advice: { kind: 'wait', days: 0 }, days: 0, meanError: 0 }
  const rise = (...left: number[]): DawnRise => ({ ...DAWN, points: DAWN.points.map(({ min }, i) => ({ min, left: left[i]! })) })
  /** 又测了一个早上，只升 3.3；8:00 到 11:00 是 2.9 */
  const CUT = rise(3.3, 2.8, 2.4, 0.4, 0)
  const LOWER = days(empty(), 18, [-2.5, -2.5, -2.5]), LOW = days(empty(), 18, [-1.3, -1.3, -1.3])

  it('只改小了一点：按现在用的重新算，该停用、该改小的还在', () => {
    const stop = after(LOWER, ['v', DAWN], ['cut', CUT])
    expect(stop).toMatchObject({ advice: { kind: 'stop', reason: 'small' }, days: 3, recalculated: true })
    expect(stop.meanError).toBeCloseTo(-2.1) // −2.5 + 3.3 − 2.9
    const reduce = after(LOW, ['v', DAWN], ['cut', CUT])
    expect(reduce).toMatchObject({ days: 3, recalculated: true })
    expect(reduce.meanError).toBeCloseTo(-0.9)
    expect(reduce.advice.kind === 'reduce' && reduce.advice.dawn.points.map(p => p.left)).toEqual([2.2, 1.9, 1.6, 0.2, 0]) // × (1 − 0.9 ÷ 2.9)
  })
  it('改小以后又换过系数，也一样', () => {
    expect(after(LOWER, ['v', DAWN], ['cut', CUT], ['icr', CUT])).toMatchObject({ advice: { kind: 'stop' }, recalculated: true })
    expect(after(days(empty(), 18, [-2.5, -2.5, -2.5], { versionId: 'cut' }), ['v', DAWN], ['cut', CUT], ['icr', CUT])).not.toHaveProperty('recalculated')
  })
  it('已经改得够小，或者就是照卡片改的，不再提', () => {
    expect(after(LOW, ['v', DAWN], ['half', scaleDawn(DAWN, 0.5)])).toEqual(WAIT)
    const { advice } = report(LOW)
    if (advice.kind !== 'reduce') throw new Error('应该建议改小')
    expect(after(LOW, ['v', DAWN], ['less', advice.dawn])).toEqual(WAIT)
  })
  it('停用以后重新启用、改大过，之前的早餐就不看了，就算测出来完全一样', () => {
    expect(after(LOWER, ['v', DAWN], ['off'], ['again', DAWN])).toEqual(WAIT)
    expect(after(LOWER, ['v', DAWN], ['off'], ['again', CUT])).toEqual(WAIT)
    expect(after(LOWER, ['v', CUT], ['more', DAWN])).toEqual(WAIT)
    expect(after(LOWER, ['v', CUT], ['more', DAWN], ['less', scaleDawn(DAWN, 0.8)])).toEqual(WAIT)
    // 一共升的更多就算改大，不管别的时刻
    expect(after(LOWER, ['v', CUT], ['more', rise(3.4, 2, 1, 0.2, 0)])).toEqual(WAIT)
  })
  it('按保存的先后看，不管给的顺序；比现在用的还晚存的不看', () => {
    const chain = inTurn([['v', DAWN], ['cut', CUT]]), later = version('later', undefined, at(1, 5))
    expect(report(LOWER, CUT, { ...chain, versions: [version('v', DAWN, at(1, 0, 0)), later, version('cut', CUT, at(1, 0, 1))] }))
      .toMatchObject({ advice: { kind: 'stop' } })
    // 中间停用过，排在后面给也要看到
    expect(report(LOWER, CUT, { ...chain, versions: [version('v', DAWN, at(1, 0, 0)), version('off', undefined, at(1, 0, 1)), version('cut', CUT, at(1, 0, 2))] })).toEqual(WAIT)
  })
  it('挑早餐看当时那一版算了多少，和 dawnEvidence 一样', () => {
    const late = empty()
    for (const day of [18, 19, 20]) eat(late, at(day, 10, 50), { error: -0.7 }) // 当时算了 0.78，按现在用的只有 0.4
    expect(after(late, ['v', DAWN], ['less', scaleDawn(DAWN, 0.55)])).toMatchObject({ days: 3, advice: { kind: 'stop', reason: 'small' } })
  })
  it('改成升得更早的：当时没说打多了的早餐，不拿来说现在打多了，不然停用后马上又能启用', () => {
    const slow = rise(3, 2.9, 2.6, 2, 0), early = rise(2.9, 1.5, 0.8, 0.3, 0) // 到 11:00 从升 1.0 变成 2.6
    const chain: Chain = [['v', slow], ['early', early]]
    const fine = days(empty(), 18, [0, 0, 0]), low = days(empty(), 18, [-0.5, -0.5, -0.5])
    expect(after(fine, ...chain)).toEqual(WAIT)
    expect(dawnEvidence(input(fine, early, inTurn(chain))).tooMuchAt).toBeUndefined()
    expect(after(low, ...chain)).toMatchObject({ advice: { kind: 'stop' }, recalculated: true })
    expect(dawnEvidence(input(low, early, inTurn(chain))).tooMuchAt).toBe(at(20))
  })
})

describe('dawnReport 和 dawnEvidence：很多组随机的记录', () => {
  let seed = 11
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const pick = <T,>(xs: T[]): T => xs[Math.floor(next() * xs.length)]!
  const reshape = (d: DawnRise, by: number[]): DawnRise =>
    ({ ...d, points: d.points.map(({ min, left }, i) => ({ min, left: Math.floor(left * by[i]! * 10 + 1e-9) / 10 })) })
  interface Segment { id: string; dawn?: DawnRise; keeps: boolean; o: MealOptions; hour: number; eaten: { date: string; time: number; error: number }[] }

  /** 28 天里换过 3 次版本。keeps：和上一版比没变大，也没停用过 */
  function history() {
    const log = empty(), versions: ParamVersion[] = [], segments: Segment[] = []
    const starts = [1, 7 + Math.floor(next() * 5), 14 + Math.floor(next() * 6), 21 + Math.floor(next() * 8)]
    let dawn = reshape(DAWN, Array(5).fill(1 - next() / 4))
    starts.forEach((start, n) => {
      const step = n === 0 ? 'same' : pick(['same', 'cut', 'cut', 'early', 'early', 'again', 'raise'])
      if (step === 'cut') dawn = reshape(dawn, Array(5).fill(1 - next() / 4))
      if (step === 'early') dawn = reshape(dawn, [1, 0.8, 0.5 + next() / 4, 0.3, 0])
      if (step === 'raise') dawn = { ...dawn, points: dawn.points.map(({ min, left }, i) => ({ min, left: i === 4 ? 0 : Math.round((left + 0.2) * 10) / 10 })) }
      if (step === 'again') versions.push(version('off' + n, undefined, at(start, 5)))
      versions.push(version('v' + n, dawn, at(start, 6)))
      // 有的还换过设置、短效或复盘时间；现在用的那段和现在的设置一样
      const o = n === 3 ? {} : pick<MealOptions>([{}, { key: 'other' }, { insulinId: 'lispro' }, { minutes: 240 }])
      const segment: Segment = { id: 'v' + n, dawn, keeps: step !== 'again' && step !== 'raise', o, hour: pick([8, 8, 9, 10]), eaten: [] }
      const level = 4 * next() - 3
      for (let day = start; day < (starts[n + 1] ?? 29); day++) {
        if (next() < 0.35) continue
        const time = at(day, segment.hour), error = Math.round((level + 2 * next() - 1) * 10) / 10
        eat(log, time, { ...o, versionId: segment.id, error })
        if (day >= 15) segment.eaten.push({ date: localDateKey(time), time, error })
      }
      segments.push(segment)
    })
    return { log, versions: versions.reverse(), segments, dawn }
  }
  /** 那段早餐，预测里按 dawn 算了多少 */
  const risen = ({ hour, o }: Segment, dawn: DawnRise) => dawnLeft(dawn.points, hour * 60) - dawnLeft(dawn.points, hour * 60 + (o.minutes ?? 180))
  const advise = (s: Segment, dawn: DawnRise, error: (e: number) => number = e => e) =>
    adviseDawn({ dawn, breakfastLows: 0, samples: s.eaten.map(b => ({ date: b.date, error: error(b.error), rise: risen(s, dawn) })) })
  /** 哪一段说要改小或停用：按现在用的 dawn 另外算一遍 */
  function source(segments: Segment[], dawn: DawnRise): { from: Segment; advice: DawnAdvice } | undefined {
    for (const from of [...segments].reverse()) {
      const old = risen(from, from.dawn!), now = risen(from, dawn), corrected = (e: number) => e + old - now
      const changed = JSON.stringify(from.dawn) !== JSON.stringify(dawn), mean = from.eaten.reduce((sum, b) => sum + corrected(b.error), 0) / from.eaten.length
      const advice = advise(from, dawn, corrected)
      if (old >= 0.5 - 1e-9 && givesLess(advise(from, from.dawn!)) && givesLess(advice) && (!changed || mean < -0.1 - 1e-9)) return { from, advice }
      if (!from.keeps) return undefined
    }
    return undefined
  }

  it('说了改小或停用的，不管是哪一段说的，之前的测试一定不能再用；照着改几次就不再说', () => {
    const until = at(28, 21), seen = { current: 0, earlier: 0, recalculated: 0, reduce: 0, small: 0, none: 0, twice: 0 }
    for (let i = 0; i < 600; i++) {
      const { log, versions, segments, dawn } = history()
      let inUse = { id: 'v3', dawn }
      const current = segments.at(-1)!, asked: Segment[] = []
      const more = () => ({ now: until, versions, profile: { ...profile, currentParamVersionId: inUse.id } })
      const own = risen(current, dawn) >= 0.5 - 1e-9 ? advise(current, dawn) : { kind: 'wait', days: 0 } as const
      const expected = own.kind === 'wait' ? source(segments, dawn) : { from: current, advice: own }
      let r = report(log, dawn, more())
      expect(r.advice, `第 ${i} 组`).toEqual(expected?.advice ?? own)
      if (!expected || !givesLess(r.advice)) { seen.none++; continue }
      seen[expected.from === current ? 'current' : 'earlier']++
      seen[r.advice.kind === 'reduce' ? 'reduce' : 'small']++
      if (r.recalculated) seen.recalculated++

      let next: ReturnType<typeof source> = expected
      while (next) {
        expect(evidence(log, more()).tooMuchAt, `第 ${i} 组`).toBeGreaterThanOrEqual(next.from.eaten.at(-1)!.time)
        // 照着改过以后，不会再为同样的几次早餐要他改
        expect(asked, `第 ${i} 组`).not.toContain(next.from)
        asked.push(next.from)
        if (r.advice.kind !== 'reduce') break
        inUse = { id: 'accepted' + asked.length, dawn: r.advice.dawn }
        versions.unshift(version(inUse.id, inUse.dawn, until + asked.length))
        r = report(log, inUse.dawn, more())
        next = source(segments, inUse.dawn)
        expect(givesLess(r.advice), `第 ${i} 组`).toBe(next !== undefined)
        if (next) expect(r.advice, `第 ${i} 组`).toEqual(next.advice)
      }
      if (asked.length > 1) seen.twice++
    }
    for (const count of Object.values(seen)) expect(count, JSON.stringify(seen)).toBeGreaterThan(10)
  })

  it('同样的记录里又有早上的测试和长效：近 5 天长效不一样时不给启用和改大，没法比就说没法比，改小和停用不受影响', () => {
    const until = at(28, 21), seen = { enable: 0, raise: 0, less: 0, held: 0, lessHeld: 0, apart: 0, tooMuch: 0 }
    for (let i = 0; i < 1500; i++) {
      const { log, versions, dawn } = history(), current = pick([dawn, dawn, scaleDawn(dawn, 0.5), undefined])
      const first = pick([300, 330, 480, 480, 540]), top = pick([1, 2.5, 4])
      log.tests = [24, 26, 28].slice(pick([0, 1])).map((day): CalibRecord => {
        const startedAt = at(day, 0, first + Math.floor(next() * 20)), readings = [0.25, 0.5, 0.75, 1].map(x => 6 + x * (top + next()))
        return { id: 'am' + day, kind: 'dawn', insulinId: 'aspart', startedAt, dueAt: startedAt + 4 * HOUR, finishedAt: startedAt + 4 * HOUR,
          startBg: 6, readings, basal: DAWN_HABIT, status: 'done' }
      })
      // 每天早上 8:00 的长效，有的有一针多打了
      const odd = pick([undefined, 21, 22, 23, 25, 28])
      for (let day = 18; day <= 28; day++) {
        log.history.doses.push({ id: 'L' + day, time: at(day), insulinId: 'glargineU300', units: day === odd ? 9 : 7, role: 'basal', source: 'manual' })
      }
      const a = input(log, current, { now: until, versions })
      const facts = { tests: log.tests, now: until, habit: DAWN_HABIT, current, afternoon: 'pass' as const, ...dawnEvidence(a) }
      const s = dawnState({ ...facts, basalChanged: !steadyBasal(a.history.doses, DAWN_HABIT, resolveCatalog(undefined), until) })
      const without = dawnState({ ...facts, basalChanged: false }), text = dawnLines(s, current).join('\n'), name = `第 ${i} 组`

      const held = odd !== undefined && odd >= 23 // 28 号往前 5 天
      expect(s.needs.includes('basalChanged'), name).toBe(held)
      const more = without.change?.kind === 'enable' || without.change?.kind === 'raise'
      expect(s.change, name).toEqual(held && more ? undefined : without.change)
      if (held && more) expect(text, name).toContain(current ? '满 5 天再改大' : '满 5 天再启用')

      const points = s.merge.points, shared = points && current
        ? Math.min(points.at(-1)!.min, current.points.at(-1)!.min) - Math.max(points[0]!.min, current.points[0]!.min) : undefined
      const apart = shared !== undefined && shared < 120
      expect(!!s.apart, name).toBe(apart)
      if (apart) expect(more, name).toBe(false)
      expect(text.includes('没法比'), name).toBe(apart && !s.change)

      if (more && !held) seen[current ? 'raise' : 'enable']++
      if (more && held) seen.held++
      if (s.change && !more) seen[held ? 'lessHeld' : 'less']++
      if (text.includes('没法比')) seen.apart++
      if (s.needs.includes('tooMuch')) seen.tooMuch++
    }
    for (const count of Object.values(seen)) expect(count, JSON.stringify(seen)).toBeGreaterThan(10)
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
  it('那几次早餐预测时算的升高和现在用的不一样：写明是按现在用的算的', () => {
    const r = (advice: DawnAdvice): DawnReport => ({ advice, days: 3, meanError: -2.1, recalculated: true })
    expect(dawnReportText(r({ kind: 'stop', reason: 'small' })).lines).toEqual(['按现在用的算，实测平均比预计低约 2.1，改小后就不到 1.1 了。'])
    expect(dawnReportText(r({ kind: 'reduce', dawn: scaleDawn(DAWN, 0.9) })).lines).toEqual(['近 14 天有 3 天早餐能比较，按现在用的算，实测平均比预计低约 2.1，早餐可能打多了。'])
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

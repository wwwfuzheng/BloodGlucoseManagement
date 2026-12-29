import type { BasalHabit, DawnPoint, DawnRise, EpochMs } from './types'
import type { CalibTest } from './calibrate'
import { sameHabit } from './basal'
import { DAWN_RULES, dawnLeft, floor1, minuteOfDay } from './dawn'
import { localDateKey } from './time'

/**
 * 早上不吃不打的测试：每次的结果、几次合起来还会升多少、该启用还是该改小
 * （docs/superpowers/specs/2026-12-27-dawn-rise-design.md 第 3、4 节）。
 * steady：离开始时不超过这么多算稳。minWindowMin：几次合起来，都测到的时间至少这么长。
 * minSharedMin：和现在用的比，都有的时间至少这么长。same：相差不超过这么多算一样，免得被取整影响。
 */
export const DAWN_TEST = {
  steady: 1.1, needed: 2, used: 3, keepDays: 14, minWindowMin: 180, minSharedMin: 120, same: 0.1,
} as const

const HOUR = 3_600_000
const DAY = 24 * HOUR
const EPS = 1e-9
/** 一次测 4 小时，每小时一个读数 */
const HOURS = 4

export type DawnVerdict = 'rise' | 'steady' | 'falling' | 'unclear'

/** 一次测试的结果。降过就算在降，先于别的；读数不全的按看不准 */
export function dawnVerdict(t: Pick<CalibTest, 'startBg' | 'readings'>): DawnVerdict {
  const diffs = (t.readings ?? []).map(r => r - t.startBg)
  const above = (d: number) => d > DAWN_TEST.steady + EPS
  if (diffs.some(d => above(-d))) return 'falling'
  if (diffs.length !== HOURS || !diffs.every(Number.isFinite)) return 'unclear'
  if (above(diffs[HOURS - 1]!)) return 'rise'
  return diffs.some(above) ? 'unclear' : 'steady'
}

/**
 * 填完 4 个读数以后，这次算什么。偏低先于有干扰：低了就要吃东西，不能因此只当成有干扰。
 * 偏低看起点、4 个读数、那 4 小时里的手记，还有别的测试在这期间偏低停了的。
 * 偏低的 finishedAt 是第一次低的那一刻，不是填的时候：开始条件里的 24 小时从那时算起。
 */
export function dawnOutcome(
  t: Pick<CalibTest, 'startedAt' | 'dueAt' | 'startBg'>, readings: number[],
  a: { bg: { time: EpochMs; value: number }[]; tests: CalibTest[]; hypo: number; interfered: boolean; now: EpochMs },
): Pick<CalibTest, 'readings' | 'status' | 'voidReason' | 'finishedAt'> {
  const read = [t.startBg, ...readings].map((value, i) => ({ time: t.startedAt + i * HOUR, value }))
  const lows = [
    ...[...read, ...a.bg].filter(b => b.value < a.hypo).map(b => b.time),
    ...a.tests.filter(wentLow).map(o => o.finishedAt ?? o.startedAt),
  ].filter(time => time >= t.startedAt && time <= t.dueAt)
  if (lows.length > 0) return { readings, status: 'void', voidReason: 'low', finishedAt: Math.min(...lows) }
  if (a.interfered) return { readings, status: 'void', voidReason: 'interfered', finishedAt: a.now }
  return { readings, status: 'done', finishedAt: a.now }
}

/** 近 14 天的早上测试，按开始时间升序 */
const recentDawn = (tests: CalibTest[], now: EpochMs): CalibTest[] => tests
  .filter(t => t.kind === 'dawn' && t.startedAt >= now - DAWN_TEST.keepDays * DAY)
  .sort((a, b) => a.startedAt - b.startedAt)

/** 测的时候长效习惯和现在一样；没存的旧记录不算 */
export const measuredUnder = (t: CalibTest, habit: BasalHabit): boolean => t.basal !== undefined && sameHabit(t.basal, habit)
/** 中途偏低停的 */
export const wentLow = (t: CalibTest): boolean => t.status === 'void' && t.voidReason === 'low'

/** 一次测试从几点到几点（从 0 点算的分钟） */
function span(t: CalibTest): { from: number; to: number } {
  const from = minuteOfDay(t.startedAt)
  return { from, to: from + HOURS * 60 }
}

/** 同一天有几次时（合并导入可能带来）只留一次：在降的最先，其次别的没升的，都升了留升得最少的 */
function onePerDay(tests: CalibTest[]): CalibTest[] {
  const rank = (t: CalibTest) => ({ falling: 0, steady: 1, unclear: 1, rise: 2 })[dawnVerdict(t)]
  const rose = (t: CalibTest) => (t.readings?.[HOURS - 1] ?? NaN) - t.startBg
  const days = new Map<string, CalibTest>()
  for (const t of tests) {
    const day = localDateKey(t.startedAt), kept = days.get(day)
    if (!kept || rank(t) < rank(kept) || (rank(t) === rank(kept) && rose(t) < rose(kept))) days.set(day, t)
  }
  return [...days.values()]
}

/** 能算的测试：近 14 天做完、长效习惯和现在一样、在 after 之后开始的，一天一次。换了时区导入后会跨过半夜的不算，存不下 */
const usable = (tests: CalibTest[], a: { now: EpochMs; habit: BasalHabit; after?: EpochMs }): CalibTest[] =>
  onePerDay(recentDawn(tests, a.now).filter(t => t.status === 'done' && measuredUnder(t, a.habit)
    && (a.after === undefined || t.startedAt > a.after) && span(t).to < 1440))

const pointsSpan = (points: DawnPoint[]) => ({ from: points[0]!.min, to: points[points.length - 1]!.min })

/** 近 14 天测出会升的，和已经启用的，合起来从几点到几点（从 0 点算的分钟） */
export function riseWindow(tests: CalibTest[], now: EpochMs, dawn?: DawnRise): { from: number; to: number } | undefined {
  const spans = recentDawn(tests, now).filter(t => t.status === 'done' && dawnVerdict(t) === 'rise').map(span)
  if (dawn) spans.push(pointsSpan(dawn.points))
  if (spans.length === 0) return undefined
  return { from: Math.min(...spans.map(s => s.from)), to: Math.max(...spans.map(s => s.to)) }
}

/** 测试里 min 那一刻的血糖，两个读数之间按直线 */
function bgAt(t: CalibTest, min: number): number {
  const values = [t.startBg, ...t.readings!]
  const hours = (min - span(t).from) / 60
  const i = Math.min(Math.floor(hours), HOURS - 1)
  return values[i]! + (values[i + 1]! - values[i]!) * (hours - i)
}

const sortedTimes = (mins: number[]): number[] => [...new Set(mins)].sort((a, b) => a - b)

export interface DawnMerge {
  /** none = 没有能算的；more = 还要再测；short = 几次都测到的时间不够长；small = 升得不多，不用设 */
  status: 'none' | 'more' | 'steady' | 'notDaily' | 'falling' | 'short' | 'small' | 'ok'
  /** 用了几次，最多 3 次 */
  count: number
  /** ok、small 时有 */
  points?: DawnPoint[]
  /** 用到的几次里，有一次升了超过 4.0 */
  capped: boolean
  /** 用到的几次里，有一次中间升过又回来 */
  unclear: boolean
  /** 近 14 天做完、但长效习惯不同而不算的次数 */
  otherHabit: number
}

/** 取最近 3 次合起来：只算几次都测到的时间，每个时刻取还会升得最少的 */
export function mergeDawn(
  tests: CalibTest[], a: { now: EpochMs; habit: BasalHabit; after?: EpochMs; needed?: number },
): DawnMerge {
  const used = usable(tests, a).slice(-DAWN_TEST.used)
  const verdicts = used.map(dawnVerdict)
  const base = {
    count: used.length,
    capped: used.some(t => (t.readings?.[HOURS - 1] ?? NaN) - t.startBg > DAWN_RULES.maxRise + EPS),
    unclear: verdicts.includes('unclear'),
    otherHabit: recentDawn(tests, a.now).filter(t => t.status === 'done' && !measuredUnder(t, a.habit)).length,
  }
  if (used.length === 0) return { ...base, status: 'none' }
  if (verdicts.includes('falling')) return { ...base, status: 'falling' }
  if (used.length < (a.needed ?? DAWN_TEST.needed)) return { ...base, status: 'more' }
  if (verdicts.every(v => v === 'steady')) return { ...base, status: 'steady' }
  if (verdicts.some(v => v !== 'rise')) return { ...base, status: 'notDaily' }

  const from = Math.max(...used.map(t => span(t).from)), to = Math.min(...used.map(t => span(t).to))
  if (to - from < DAWN_TEST.minWindowMin) return { ...base, status: 'short' }
  const readAt = (t: CalibTest) => Array.from({ length: HOURS }, (_, i) => span(t).from + i * 60)
  const toRise = (t: CalibTest, min: number) => bgAt(t, to) - bgAt(t, min)
  // 第一个时刻之前也按它算，所以开始得早的那次，之前的读数也要看：降过再升的不能算多
  let left = Math.min(DAWN_RULES.maxRise, ...used.flatMap(t => readAt(t).filter(min => min < from).map(min => toRise(t, min))))
  const inside = used.flatMap(readAt).filter(min => min > from && min < to)
  // 有一次冲过头又回落时，它一升到结束时的血糖就没得升了：在那一分钟加一个时刻，不然按直线算会偏多
  const peaked = Array.from({ length: to - from }, (_, i) => from + i).find(min => used.some(t => toRise(t, min + 1) < -EPS))
  const points = sortedTimes([from, ...inside, peaked ?? to, to]).map(min => {
    left = Math.max(0, Math.min(left, ...used.map(t => toRise(t, min))))
    return { min, left: floor1(left) }
  })
  return { ...base, status: points[0]!.left < DAWN_RULES.minRise - EPS ? 'small' : 'ok', points }
}

export type DawnStop = 'steady' | 'falling' | 'unclear' | 'small' | 'afternoon' | 'low'
/** 测出来的升得更早：at 起只再升 measured，现在用的是 inUse。有 until 时测完了、现在用的还没升完，两个数都只算到 until */
export interface DawnEarlier { at: number; until?: number; measured: number; inUse: number }
/**
 * 要改小，可是测出来一共升的并不比现在用的少时，写明原因；一共就升得少时没有。
 * other = 找不出升得更早的时刻，比如开始得晚、有一部分在现在用的升完以后才升。
 */
export type DawnWhy = DawnEarlier | 'other'
/** why 只用来说明，不存进系数 */
export type DawnChange = { kind: 'enable' | 'raise'; dawn: DawnRise } | { kind: 'reduce'; dawn: DawnRise; why?: DawnWhy }
  | { kind: 'stop'; reason: DawnStop; why?: DawnWhy }
/** 改了以后会多打 */
export const givesMore = (c: { kind: string }): boolean => c.kind === 'enable' || c.kind === 'raise'
/** 启用还差什么：下午没测过、下午没通过、近 5 天记过的长效和设置里的不一样、有过低血糖、早餐打多过要重新测 */
export type DawnNeed = 'afternoon' | 'afternoonFail' | 'basalChanged' | 'recentLow' | 'tooMuch'
export interface DawnFacts {
  tests: CalibTest[]; now: EpochMs; habit: BasalHabit
  /** 现在用的，没启用时为 undefined */
  current: DawnRise | undefined
  /** 下午的第 1 步，见设计第 4 节 */
  afternoon: 'none' | 'pass' | 'fail'
}

const differs = (d: number): boolean => d > DAWN_TEST.same + EPS

/** 两条都有的时间；太短就没法比，为 undefined */
function sharedSpan(a: DawnPoint[], b: DawnPoint[]): { from: number; to: number } | undefined {
  const sa = pointsSpan(a), sb = pointsSpan(b)
  const from = Math.max(sa.from, sb.from), to = Math.min(sa.to, sb.to)
  return to - from < DAWN_TEST.minSharedMin ? undefined : { from, to }
}

/**
 * 两条都有的时间里，a 是不是比 b 升得多。都只算到这段时间的结束为止，
 * 不然开始得晚、结束得早的那条会显得升得少。都是折线，只看转折的时刻就够；没法比的不算多。
 */
function risesMore(a: DawnPoint[], b: DawnPoint[]): boolean {
  const both = sharedSpan(a, b)
  if (!both) return false
  const { from, to } = both
  const rise = (points: DawnPoint[], min: number) => dawnLeft(points, min) - dawnLeft(points, to)
  return [from, ...[...a, ...b].map(p => p.min).filter(min => min > from && min < to)]
    .some(min => differs(rise(a, min) - rise(b, min)))
}

/** 已经启用时该改小还是停用；没启用或不用改时为 undefined。只要一次新的测试就够，早餐打多以前的也算 */
export function dawnLess(a: DawnFacts): DawnChange | undefined {
  if (!a.current) return undefined
  const stop = (reason: DawnStop): DawnChange => ({ kind: 'stop', reason })
  if (a.afternoon === 'fail') return stop('afternoon')
  const last = recentDawn(a.tests, a.now).filter(t => measuredUnder(t, a.habit) && (t.status === 'done' || wentLow(t))).pop()
  if (last && wentLow(last)) return stop('low')
  const recent = usable(a.tests, a).slice(-DAWN_TEST.used)
  const notRise = recent.map(dawnVerdict).filter(v => v !== 'rise')
  if (notRise.length > 0) return stop(notRise.includes('falling') ? 'falling' : notRise[notRise.length - 1]!)

  const mergeAny = (tests: CalibTest[]) => mergeDawn(tests, { now: a.now, habit: a.habit, needed: 1 })
  // 几次凑不满时间，就从最近的起逐次单看：改小只要一次就够，之后又测了别的也不会让它消失
  const groups = mergeAny(recent).status === 'short' ? recent.reverse().map(t => [t]) : [recent]
  for (const tests of groups) {
    const { points } = mergeAny(tests)
    const change = points && lower(a.current, points, tests, a.habit)
    if (change) return change
  }
  return undefined
}

/** 现在用的比测出来的多时，改成逐点取小的那条；不到 1.1 就停用。measured 是 tests 合起来的 */
function lower(current: DawnRise, measured: DawnPoint[], tests: CalibTest[], habit: BasalHabit): DawnChange | undefined {
  const inUse = current.points
  if (!risesMore(inUse, measured)) return undefined
  // 逐点取小：任何时刻都不会比现在用的多
  const { from, to } = pointsSpan(measured)
  const points = sortedTimes([...inUse, ...measured].map(p => p.min).filter(min => min >= from && min <= to))
    .map(min => ({ min, left: floor1(Math.min(dawnLeft(inUse, min), dawnLeft(measured, min))) }))
  // 新的一次结束得晚时，取小以后可能和现在用的一样
  if (![...inUse, ...points].some(({ min }) => differs(dawnLeft(inUse, min) - dawnLeft(points, min)))) return undefined
  const small = (p: DawnPoint[]) => p[0]!.left < DAWN_RULES.minRise - EPS
  // 测出来的本来就不到 1.1 时，「升得不多」就是原因
  const why = small(measured) ? undefined : whyLower(inUse, measured, tests)
  return { ...(small(points) ? { kind: 'stop', reason: 'small' } : { kind: 'reduce', dawn: { points, basal: habit } }), ...(why && { why }) }
}

/** 见 DawnWhy。只比测过的那段时间；第一个时刻以前、升完以后，现在用的都不升 */
function whyLower(inUse: DawnPoint[], measured: DawnPoint[], tests: CalibTest[]): DawnWhy | undefined {
  const { from, to } = pointsSpan(measured)
  const rest = dawnLeft(inUse, to)
  const used = (min: number) => dawnLeft(inUse, min) - rest
  if (differs(used(from) - measured[0]!.left)) return undefined
  // measured 最多 4.0，中间落过的也抹平了，和读数对不上，所以按读数重新算
  const read = (min: number) => Math.max(0, Math.min(...tests.map(t => bgAt(t, to) - bgAt(t, min))))
  let most: DawnEarlier | undefined, gap: number = DAWN_TEST.same
  for (const at of sortedTimes([...inUse, ...measured].map(p => p.min).filter(min => min > from && min < to))) {
    const now = { at, measured: read(at), inUse: used(at) }
    // 差得一样多时留最早的
    if (now.inUse - now.measured > gap + EPS) { most = now; gap = now.inUse - now.measured }
  }
  // 现在用的只剩不到 0.05，写出来是 0.0，就当升完了
  return most ? { ...most, ...(rest >= 0.05 && { until: to }) } : 'other'
}

export interface DawnState {
  merge: DawnMerge
  /** 已经启用，而且测出来的比现在用的多：都有的时间里升得更多，总共也更多。条件没满足、不能改大时也写明 */
  larger: boolean
  /** 已经启用，也测完了，可是和现在用的都有的时间太短，没法比：不知道是多了还是少了，要从差不多的时间再测 */
  apart?: true
  needs: DawnNeed[]
  change?: DawnChange
}

/**
 * 第 2 步现在的情况：合起来的结果、还差什么、该启用还是该改。先看要不要改小或停用。
 * basalChanged：近 5 天记过的长效和设置里的不一样，和开始测试前的检查一样（steadyBasal）；改小和停用不受它影响
 */
export function dawnState(a: DawnFacts & { basalChanged: boolean; recentLow: boolean; tooMuchAt?: EpochMs }): DawnState {
  const { tests, now, habit, current, tooMuchAt } = a
  const merge = mergeDawn(tests, { now, habit, after: tooMuchAt })
  const needs: DawnNeed[] = []
  if (a.afternoon === 'none') needs.push('afternoon')
  if (a.afternoon === 'fail') needs.push('afternoonFail')
  if (a.basalChanged) needs.push('basalChanged')
  if (a.recentLow || recentDawn(tests, now).some(wentLow)) needs.push('recentLow')

  const points = merge.status === 'ok' ? merge.points : undefined
  const larger = current !== undefined && points !== undefined
    && points[0]!.left > current.points[0]!.left + EPS && risesMore(points, current.points)
  const apart = current !== undefined && merge.points !== undefined && !sharedSpan(merge.points, current.points)
  const offer = points && (!current || larger) ? { points, basal: habit } : undefined
  // 早餐打多以前的测试不算次数，但还在最近 3 次里、又没升或升得少的，照样挡住：不然刚启用就又提示改小
  const all = usable(tests, a)
  const blocked = offer !== undefined && dawnLess({ ...a, tests: all, afternoon: 'pass', current: offer }) !== undefined
  const notEnough = (merge.status === 'none' || merge.status === 'more')
    && tooMuchAt !== undefined && all.some(t => t.startedAt <= tooMuchAt)
  if (blocked || notEnough) needs.push('tooMuch')

  let change = dawnLess(a)
  if (!change && offer && needs.length === 0) change = { kind: current ? 'raise' : 'enable', dawn: offer }
  return { merge, larger, ...(apart && { apart }), needs, change }
}

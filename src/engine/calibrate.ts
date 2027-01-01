import type {
  BasalHabit, CurveModel, DawnRise, DoseEvent, EpochMs, ExerciseEvent, InsulinCatalog, InsulinId, MealEvent, Params, Targets,
  Trend,
} from './types'
import { basalFits, basalMissed } from './basal'
import { BOUNDS } from './bounds'
import { dawnVerdict, measuredUnder, riseWindow, wentLow } from './dawnTest'
import { durationMin } from './insulinCurve'
import { INSULINS } from './insulins'
import { BREAKFAST, isBreakfastTime } from './params'
import { predict, type PredictInput } from './predict'
import { localDateKey } from './time'

/**
 * 专项校准：分开测，一次只测一个数（docs/superpowers/specs/2026-12-22-quick-calibration-design.md）。
 * 查长效（下午不吃不打）→ 早上会升多少（早上不吃不打，见 dawnTest.ts）→ 定量餐（碳水系数）→ 单独纠正（敏感系数）。
 */
export type CalibKind = 'basal' | 'dawn' | 'meal' | 'correction'
export type CalibVoidReason = 'low' | 'interfered' | 'cancelled'
export interface CalibTest {
  kind: CalibKind; insulinId: InsulinId; startedAt: EpochMs; dueAt: EpochMs; startBg: number
  units?: number; carbs?: number
  status: 'running' | 'done' | 'void'; voidReason?: CalibVoidReason; finishedAt?: EpochMs
  /** 定量餐、单独纠正：dueAt 时的血糖 */
  endBg?: number
  /** 查长效：期间最低、最高 */
  minBg?: number; maxBg?: number
  /** 早上：满 1、2、3、4 小时的血糖 */
  readings?: number[]
  /** 查长效、早上：测的时候的长效习惯 */
  basal?: BasalHabit
}

const MIN = 60_000
const DAY = 1440 * MIN

export const CALIB = {
  basalMin: 240, basalDriftMax: 1.1,
  startAboveSafeLow: 1.5, startMax: 10, corrStartMin: 11, corrStartMax: 16, ketoneBg: 13.9,
  carbsMin: 30, carbsMax: 60, mealAbsorptionMin: 180, corrUnitsMax: 2,
  /** 选剂量时按偏保守的假设：当两个系数都比现在大 1.5 倍（同样一针降得更多、需要的更少） */
  margin: 1.5,
  mealGapMin: 180, exerciseGapMin: 720, lowGapMin: 1440, tailMin: 15,
  /** 测试要在睡觉前结束：不早于 5 点开始，不晚于 23 点结束 */
  dayStartHour: 5, dayEndHour: 23,
  /** 查长效从几点起可以开始；早上那一步在 dayStartHour 点到 dawnUntilHour 点之间开始，起点比安全下限高这么多就行 */
  afternoonHour: 11, dawnUntilHour: 10, dawnAboveSafeLow: 0.5,
  /** 长效换过以后，这么多天才稳定；忘了在应用里开始的早上，这么多天内可以补记 */
  steadyDays: 5, backfillDays: 7,
  keepDays: 14, needed: 2, maxTests: 5, agree: 0.2, maxTighten: 0.25,
} as const

const EPS = 1e-9

/** 要打针、用来算系数的两种；查长效和早上不吃不打的不是 */
export const forRatio = (kind: CalibKind): kind is 'meal' | 'correction' => kind === 'meal' || kind === 'correction'

/** 不吃不打的两种固定 4 小时；另外两种等短效起完作用 */
export function testDurationMin(kind: CalibKind, model: CurveModel): number {
  return forRatio(kind) ? durationMin(model) : CALIB.basalMin
}

/** t 那天（days 天后）从 0 点起 min 分钟的时刻 */
function onDay(t: EpochMs, min: number, days = 0): EpochMs {
  const d = new Date(t)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 0, min).getTime()
}

/** 定量餐打完多少分钟再吃：常规胰岛素 30 分钟，速效马上吃 */
export function calibMealDelayMin(insulinId: InsulinId): number {
  return INSULINS[insulinId].family === 'regular' ? 30 : 0
}

/** 最近 14 天的测试，按开始时间升序；要打针的两种只看当前这种短效 */
export function recentTests<T extends CalibTest>(tests: T[], now: EpochMs, insulinId: InsulinId): T[] {
  return tests
    .filter(t => t.startedAt >= now - CALIB.keepDays * DAY && (!forRatio(t.kind) || t.insulinId === insulinId))
    .sort((a, b) => a.startedAt - b.startedAt)
}

export function basalVerdict(t: CalibTest): 'pass' | 'fail' {
  const drift = Math.max(Math.abs((t.minBg ?? NaN) - t.startBg), Math.abs((t.maxBg ?? NaN) - t.startBg))
  return drift <= CALIB.basalDriftMax + EPS ? 'pass' : 'fail'
}

const inAfternoon = (t: CalibTest): boolean => new Date(t.startedAt).getHours() >= CALIB.afternoonHour

/** 早上那一步只能在 5:00–9:59 之间开始 */
export function inDawnHours(t: EpochMs): boolean {
  const hour = new Date(t).getHours()
  return hour >= CALIB.dayStartHour && hour < CALIB.dawnUntilHour
}

/** 按开始时间升序的查长效里，最近一次过没过；中途偏低停的算没过 */
function lastBasal(basals: CalibTest[]): 'none' | 'pass' | 'fail' {
  const last = basals.filter(t => t.status === 'done' || wentLow(t)).pop()
  if (!last) return 'none'
  return last.status === 'done' ? basalVerdict(last) : 'fail'
}

/** retest = 以前上午测的只升不降、没过，要下午再测一次才看得出是不是长效的问题 */
export type BasalStatus = 'none' | 'pass' | 'fail' | 'retest'

/** 早上不吃不打时降过，或者偏低停了；以前上午测的第 1 步也看。早上自己会升，解释不了血糖在降 */
function fellInMorning(t: CalibTest): boolean {
  if (forRatio(t.kind) || (t.kind === 'basal' && inAfternoon(t))) return false
  if (t.status !== 'done') return wentLow(t)
  return t.kind === 'dawn' ? dawnVerdict(t) === 'falling' : t.startBg - (t.minBg ?? NaN) > CALIB.basalDriftMax + EPS
}

/**
 * 第 1 步过没过（recent 是近 14 天的，按开始时间升序）。先看早上有没有在降，再看下午的，最后才看上午的：
 * 早上血糖自己可能会升，上午测时升了不能说明长效有问题；下午没过，也只有下午再测通过才能推翻。
 */
export function basalStatus(recent: CalibTest[]): BasalStatus {
  const basals = recent.filter(t => t.kind === 'basal'), dawns = recent.filter(t => t.kind === 'dawn')
  const afternoon = basals.filter(inAfternoon)
  const fell = recent.filter(fellInMorning).pop()
  if (fell && !afternoon.some(t => t.startedAt > fell.startedAt && lastBasal([t]) === 'pass')) return 'fail'
  const byAfternoon = lastBasal(afternoon)
  if (byAfternoon !== 'none') return byAfternoon
  const lastDawn = dawns.filter(t => t.status === 'done').pop()
  if (lastDawn && dawnVerdict(lastDawn) === 'steady') return 'pass'
  const byMorning = lastBasal(basals)
  return byMorning === 'fail' ? 'retest' : byMorning
}

/** 第 1 步没通过，是不是因为在这一步偏低停过，之后也没在下午测完过（recent 同上） */
export function basalStoppedLow(recent: CalibTest[]): boolean {
  const last = recent.filter(t => t.kind === 'basal' && (wentLow(t) || (t.status === 'done' && inAfternoon(t)))).pop()
  return last !== undefined && wentLow(last)
}

/** 启用「早上会升」要看的：近 14 天、11:00 以后测、长效习惯和现在一样的第 1 步，最近一次过没过 */
export function afternoonBasal(tests: CalibTest[], now: EpochMs, habit: BasalHabit): 'none' | 'pass' | 'fail' {
  return lastBasal(tests
    .filter(t => t.kind === 'basal' && t.startedAt >= now - CALIB.keepDays * DAY && inAfternoon(t) && measuredUnder(t, habit))
    .sort((a, b) => a.startedAt - b.startedAt))
}

/** since 以后有没有测过早上、知道不吃不打升不升：做完过第 2 步，或者以前上午测的第 1 步通过了 */
const morningKnown = (tests: CalibTest[], since: EpochMs): boolean => tests.some(t => t.status === 'done' && t.startedAt >= since
  && (t.kind === 'dawn' || (t.kind === 'basal' && !inAfternoon(t) && basalVerdict(t) === 'pass')))

/**
 * 第 3、4 步要避开的时段。从近 14 天最早的那次测试（recent[0]）再往前看 14 天：
 * 测出会升的那次先过期，之前跳过的不能又算进来。
 * 没测过早上会不会升的，上午都当成会升：真的升了，测出来的系数会偏小，变成建议多打。
 */
function riseBefore(tests: CalibTest[], recent: CalibTest[], now: EpochMs, dawn?: DawnRise): ReturnType<typeof riseWindow> {
  const at = recent[0]?.startedAt ?? now
  return riseWindow(tests, at, dawn) ?? (morningKnown(tests, at - CALIB.keepDays * DAY)
    ? undefined : { from: CALIB.dayStartHour * 60, to: CALIB.afternoonHour * 60 })
}

/**
 * 从 from 测到 to，碰到当天早上会升的时段时，返回那段时间几点结束；没碰到为 undefined。
 * 开始条件和校准结果都用它判断，免得开始时说可以、算的时候又不算。
 */
function riseEnd(rise: ReturnType<typeof riseWindow>, from: EpochMs, to: EpochMs): EpochMs | undefined {
  if (!rise) return undefined
  const end = onDay(from, rise.to)
  return from < end && to > onDay(from, rise.from) ? end : undefined
}

export type CalibBlock =
  | { code: 'bolusActive' | 'mealRecent' | 'exerciseRecent' | 'lowRecent'; until: EpochMs }
  /** 测试要跨夜，until = 现在开始的话几点结束 */
  | { code: 'overnight'; until: EpochMs }
  /** 设了早餐系数，这顿会落在早餐时间；until = 最早几点可以开始 */
  | { code: 'breakfast'; until: EpochMs }
  /** 查长效：上午不能测。查长效、早上那一步：今天早上已经空腹测过。早上那一步：不在 5:00–9:59。定量餐、单独纠正：会碰到早上会升、或者没测过会不会升的时段 */
  | { code: 'notAfternoon' | 'fastedToday' | 'dawnHours' | 'dawnWindow'; until: EpochMs }
  /** basalFailed = 第 1 步测过、没通过；没测过的不挡。basalChanged = 近 5 天记过的长效和设置里的不一样 */
  | { code: 'basalOff' | 'basalFailed' | 'basalChanged' }

/** 看近 5 天的长效时，从哪一刻记的看起 */
export const steadySince = (at: EpochMs): EpochMs => onDay(at, 0, -CALIB.steadyDays)

/** at 那天和之前 5 天记过的长效，到 until 为止是不是都和习惯一样 */
export function steadyBasal(
  doses: DoseEvent[], habit: BasalHabit, catalog: InsulinCatalog, at: EpochMs, until: EpochMs = at,
): boolean {
  const since = steadySince(at)
  return basalFits(doses.filter(d => catalog[d.insulinId]?.role === 'basal' && d.time >= since && d.time <= until), habit)
}

/**
 * 早上那一步期间的长效有没有问题；没问题为 null。没打或打少了，血糖升了也不能算是早上自己升的。
 * basalOff = 那天或前一天点过「还没打」（dismissedOn），测完以前该打的后来也没记；
 * basalChanged = 那天和之前 5 天记过的和习惯不一样，开始以后打的也看。
 */
export function dawnBasalIssue(a: {
  startedAt: EpochMs; dueAt: EpochMs; doses: DoseEvent[]; habit: BasalHabit; catalog: InsulinCatalog; dismissedOn?: string
}): 'basalOff' | 'basalChanged' | null {
  const { startedAt, habit, catalog } = a
  const basal = a.doses.filter(d => catalog[d.insulinId]?.role === 'basal')
  // 过了习惯时间 2 小时才算到期，所以多看 2 小时
  if (basalMissed(habit, basal, a.dueAt + 120 * MIN, a.dismissedOn)) return 'basalOff'
  return steadyBasal(a.doses, habit, catalog, startedAt, onDay(startedAt, 0, 1) - 1) ? null : 'basalChanged'
}

/**
 * 现在不能开始测的原因（与血糖无关的）；空数组 = 可以开始填血糖。
 * habit：设置里的长效习惯，传了才检查近 5 天的长效。dawn：已经启用的「早上会升」
 */
export function startBlocks(a: {
  kind: CalibKind; now: EpochMs; insulinId: InsulinId; catalog: InsulinCatalog
  doses: DoseEvent[]; meals: MealEvent[]; exercises: ExerciseEvent[]; bg: { time: EpochMs; value: number }[]
  tests: CalibTest[]; hypo: number; basalOff: boolean; breakfastSet?: boolean
  habit?: BasalHabit; dawn?: DawnRise
}): CalibBlock[] {
  const { now, catalog, kind, habit } = a
  const out: CalibBlock[] = []
  const block = (code: 'bolusActive' | 'mealRecent' | 'exerciseRecent' | 'lowRecent', ends: EpochMs[]) => {
    const until = Math.max(...ends)
    if (until > now) out.push({ code, until })
  }
  const recent = recentTests(a.tests, now, a.insulinId)
  if (forRatio(kind) && basalStatus(recent) === 'fail') out.push({ code: 'basalFailed' })
  if (a.basalOff) out.push({ code: 'basalOff' })
  if (!forRatio(kind) && habit && !steadyBasal(a.doses, habit, catalog, now)) out.push({ code: 'basalChanged' })
  const ends = now + testDurationMin(kind, catalog[a.insulinId].model) * MIN
  const at = (hour: number, days = 0) => onDay(now, hour * 60, days)
  const today = a.tests.filter(t => t.kind === 'dawn' && localDateKey(t.startedAt) === localDateKey(now))
  if (kind === 'dawn') {
    if (!inDawnHours(now)) out.push({ code: 'dawnHours', until: at(CALIB.dayStartHour, now < at(CALIB.dayStartHour) ? 0 : 1) })
    // 一天只算一个早上，不然同一个早上能当成两次
    if (today.some(t => t.voidReason !== 'cancelled')) out.push({ code: 'fastedToday', until: at(CALIB.dayStartHour, 1) })
  } else if (now < at(CALIB.dayStartHour) || ends > at(CALIB.dayEndHour)) out.push({ code: 'overnight', until: ends })
  if (kind === 'basal') {
    const rise = riseWindow(a.tests, now, a.dawn)
    const from = Math.max(at(CALIB.afternoonHour), rise ? onDay(now, rise.to) : 0)
    if (now < from) out.push({ code: 'notAfternoon', until: from })
    if (today.some(t => t.status === 'done')) out.push({ code: 'fastedToday', until: at(CALIB.afternoonHour, 1) })
  }
  const delay = calibMealDelayMin(a.insulinId) * MIN
  if (kind === 'meal' && a.breakfastSet && isBreakfastTime(now + delay)) {
    out.push({ code: 'breakfast', until: at(BREAKFAST.untilHour) - delay })
  }
  const riseOver = forRatio(kind) ? riseEnd(riseBefore(a.tests, recent, now, a.dawn), now, ends) : undefined
  if (riseOver !== undefined) out.push({ code: 'dawnWindow', until: riseOver })
  block('bolusActive', a.doses
    .filter(d => catalog[d.insulinId]?.role === 'bolus' && d.units > 0)
    .map(d => d.time + durationMin(catalog[d.insulinId].model) * MIN))
  block('mealRecent', a.meals.filter(m => m.carbs > 0).map(m => m.time + Math.max(CALIB.mealGapMin, m.absorptionMin) * MIN))
  block('exerciseRecent', a.exercises.map(e => e.time + (e.durationMin + CALIB.exerciseGapMin) * MIN))
  block('lowRecent', [
    ...a.bg.filter(b => b.value < a.hypo).map(b => b.time),
    ...a.tests.filter(wentLow).map(t => t.finishedAt ?? t.startedAt),
  ].map(t => t + CALIB.lowGapMin * MIN))
  return out
}

export interface CalibBgRange { min: number; max: number }
export function startRange(kind: CalibKind, targets: Targets): CalibBgRange {
  if (kind === 'correction') return { min: CALIB.corrStartMin, max: CALIB.corrStartMax }
  // 早上那一步不打短效，起点可以低一点
  return { min: targets.safeLow + (kind === 'dawn' ? CALIB.dawnAboveSafeLow : CALIB.startAboveSafeLow), max: CALIB.startMax }
}

export type CalibBgBlock = 'tooLow' | 'tooHigh' | 'notFlat'
export function bgBlock(kind: CalibKind, bg: number, trend: Trend, targets: Targets): CalibBgBlock | null {
  const { min, max } = startRange(kind, targets)
  if (bg < min - EPS) return 'tooLow'
  if (bg > max + EPS) return 'tooHigh'
  // 早上本来就可能在升，缓慢向上也可以开始
  return trend === 'flat' || (kind === 'dawn' && trend === 'up') ? null : 'notFlat'
}

/**
 * 这次可以选的剂量（升序，最多三档；空数组 = 今天不适合测）。
 * 每一档都用 predict() 按偏保守的假设算过，最低血糖不低于安全下限；base 不含这一针和这一餐。
 */
export function unitOptions(a: {
  kind: 'meal' | 'correction'; base: PredictInput; insulinId: InsulinId
  penStep: number; maxBolus: number; safeLow: number; meal?: MealEvent
}): number[] {
  const { base, meal } = a
  const { icr, isf } = base.params
  const step = Number.isFinite(a.penStep) && a.penStep > 0 ? a.penStep : 1
  const { icrBreakfast } = base.params
  const params = {
    icr: icr * CALIB.margin, isf: isf * CALIB.margin,
    icrBreakfast: icrBreakfast === undefined ? undefined : icrBreakfast * CALIB.margin,
    dawn: undefined,
  }
  const need = a.kind === 'meal' ? (meal?.carbs ?? 0) / icr : CALIB.corrUnitsMax
  const floorStep = (x: number) => Math.floor(x / step + EPS) * step
  const top = Math.min(floorStep(need), floorStep(a.maxBolus))
  const safe: number[] = []
  for (let k = 1; k * step <= top + EPS; k++) {
    const units = k * step
    const p = predict({
      ...base, params, doses: [...base.doses, { time: base.now, insulinId: a.insulinId, units }],
      meals: meal ? [...base.meals, meal] : base.meals,
    })
    if (p.min.bg >= a.safeLow - EPS) safe.push(units)
  }
  if (a.kind === 'meal') {
    // 比需要的少太多，血糖会冲高，测出来也不准；但笔的一格就很大时，留下最接近的那一格
    const least = Math.min(0.6 * need, floorStep(need))
    return safe.filter(u => u >= least - EPS).slice(-3)
  }
  const whole = safe.filter(u => u >= 1 - EPS)
  return (whole.length > 0 ? whole : safe).slice(-3)
}

/** 测试期间多出来的针、饭、运动（传入的记录不含这次测试自己的）；最后 15 分钟内的不算 */
export function interference(
  t: { startedAt: EpochMs; dueAt: EpochMs },
  other: { doses: DoseEvent[]; meals: MealEvent[]; exercises: ExerciseEvent[] }, catalog: InsulinCatalog,
): 'dose' | 'meal' | 'exercise' | null {
  const end = t.dueAt - CALIB.tailMin * MIN
  const inside = (x: EpochMs) => x >= t.startedAt && x < end
  if (other.doses.some(d => catalog[d.insulinId]?.role === 'bolus' && d.units > 0 && inside(d.time))) return 'dose'
  if (other.meals.some(m => m.carbs > 0 && inside(m.time))) return 'meal'
  if (other.exercises.some(e => e.time < end && e.time + e.durationMin * MIN > t.startedAt)) return 'exercise'
  return null
}

const within = (x: number, [lo, hi]: readonly [number, number]): number | undefined =>
  (Number.isFinite(x) && x >= lo && x <= hi ? x : undefined)

/** 单独纠正：敏感系数 = 下降值 ÷ 剂量；算不出合理的数时为 undefined */
export function isfFrom(t: CalibTest): number | undefined {
  return within((t.startBg - (t.endBg ?? NaN)) / (t.units ?? NaN), BOUNDS.isf)
}

/** 定量餐：碳水系数 = 碳水 ÷（剂量 + 血糖变化 ÷ 敏感系数） */
export function icrFrom(t: CalibTest, isf: number): number | undefined {
  return within((t.carbs ?? NaN) / ((t.units ?? NaN) + ((t.endBg ?? NaN) - t.startBg) / isf), BOUNDS.icr)
}

/**
 * 下一次测试选剂量用的系数：现在的系数和已经测出来的里面，取最保守（最大）的。
 * 偏低中止的那次，按「降到了安全下限」反推，真实系数只会比这更大。
 */
export function cautiousParams(a: {
  tests: CalibTest[]; now: EpochMs; insulinId: InsulinId; current: Params; safeLow: number
}): Params {
  const recent = recentTests(a.tests, a.now, a.insulinId)
    .filter(t => t.status === 'done' || t.voidReason === 'low')
    .map(t => (t.status === 'done' ? t : { ...t, endBg: a.safeLow }))
  const known = (kind: CalibKind, from: (t: CalibTest) => number | undefined) =>
    recent.filter(t => t.kind === kind).map(from).filter((x): x is number => x !== undefined)
  const isf = Math.max(a.current.isf, ...known('correction', isfFrom))
  // 血糖掉得越多、敏感系数越小，反推的碳水系数越大：用现在的敏感系数反推，不用刚放大的那个
  const icr = Math.max(a.current.icr, ...known('meal', t => icrFrom(t, a.current.isf)))
  return { icr, isf, icrBreakfast: a.current.icrBreakfast, dawn: undefined }
}

export interface CalibSummary {
  /** more = 还要再测；scattered = 测满 5 次还对不上 */
  status: 'more' | 'ok' | 'scattered'
  count: number; value?: number; low?: number; high?: number
}

/** 2 次相差 ≤ 20% 取平均；3 次以上，超过一半的结果离中位数 ≤ 20% 时取这些结果的平均 */
export function summarize(values: number[]): CalibSummary {
  const n = values.length
  if (n < CALIB.needed) return { status: 'more', count: n }
  const xs = [...values].sort((a, b) => a - b)
  const mid = n % 2 ? xs[(n - 1) / 2]! : (xs[n / 2 - 1]! + xs[n / 2]!) / 2
  const agreeing = n === 2
    ? (xs[1]! - xs[0]! <= CALIB.agree * mid + EPS ? xs : [])
    : xs.filter(x => Math.abs(x - mid) <= CALIB.agree * mid + EPS)
  if (agreeing.length < 2 || agreeing.length <= n / 2) return { status: n >= CALIB.maxTests ? 'scattered' : 'more', count: n }
  const value = agreeing.reduce((a, b) => a + b, 0) / agreeing.length
  return {
    status: 'ok', count: n, value,
    low: Math.min(agreeing[0]!, value * 0.9), high: Math.max(agreeing[agreeing.length - 1]!, value * 1.1),
  }
}

export interface CalibProposal extends Pick<Params, 'icr' | 'isf'> {
  /** 因为一次最多改 25%，或者测试中偏低过，没有改到测出来的数 */
  limited: ('icr' | 'isf')[]
  /** 与现在的系数不同 */
  changed: boolean
}
export interface CalibResult {
  basal: BasalStatus
  icr: CalibSummary; isf: CalibSummary
  /** 做完了但算不出合理数值的次数 */
  unusable: { meal: number; correction: number }
  /** 设了早餐系数时，做完了但在早餐时间吃、没有算进全天系数的定量餐次数 */
  skippedBreakfast: number
  /** 做完了但碰到早上会升、或者没测过会不会升的时段，没有算进系数的次数；已经算在 skippedBreakfast 里的不重复算 */
  skippedDawn: { meal: number; correction: number }
  proposal?: CalibProposal
}

/**
 * 汇总测试结果并给出建议的系数（只是建议，由使用者确认后才保存）。
 * 系数变小 = 多打胰岛素：一次最多小 25%，那一步偏低过就不许变小；变大不限。
 * 幅度以这批测试开始前生效的系数为准（versions 新→旧），同一批测试反复保存不会越改越小；
 * 之后调大过的，按调大后的算，不然会一次改小超过 25%。
 * 另看不会被跳过的第一次测试开始前的版本，两者取较大的：早餐时间、早上会升时跳过的测试不能放宽下限。
 */
export function calibrate(a: {
  tests: CalibTest[]; now: EpochMs; insulinId: InsulinId; current: Params
  versions: { createdAt: EpochMs; icr: number; isf: number }[]
}): CalibResult {
  const recent = recentTests(a.tests, a.now, a.insulinId)
  const done = (kind: CalibKind) => recent.filter(t => t.kind === kind && t.status === 'done')
  const known = (xs: (number | undefined)[]) => xs.filter((x): x is number => x !== undefined)

  // 早上吃的那顿只能说明早餐系数；早上血糖自己会升时，测出来的也不准。偏低中止的照旧在下面当警告
  const atBreakfast = (t: CalibTest) => a.current.icrBreakfast !== undefined && t.kind === 'meal'
    && isBreakfastTime(t.startedAt + calibMealDelayMin(t.insulinId) * MIN)
  const rise = riseBefore(a.tests, recent, a.now, a.current.dawn)
  const inRise = (t: CalibTest) => riseEnd(rise, t.startedAt, t.dueAt) !== undefined
  const allMeals = done('meal'), allCorrections = done('correction')
  const ownMeals = allMeals.filter(t => !atBreakfast(t))
  const meals = ownMeals.filter(t => !inRise(t)), corrections = allCorrections.filter(t => !inRise(t))
  const isfs = known(corrections.map(isfFrom))
  const isf = summarize(isfs)
  const isfUsed = isf.value ?? a.current.isf
  const icrs = known(meals.map(t => icrFrom(t, isfUsed)))
  const icr = summarize(icrs)
  const basal = basalStatus(recent)
  const result: CalibResult = {
    basal, icr, isf, unusable: { meal: meals.length - icrs.length, correction: corrections.length - isfs.length },
    skippedBreakfast: allMeals.length - ownMeals.length,
    skippedDawn: { meal: ownMeals.length - meals.length, correction: allCorrections.length - corrections.length },
  }
  if (basal === 'fail' || (icr.value === undefined && isf.value === undefined)) return result

  const low = (kind: CalibKind) => recent.some(t => t.kind === kind && wentLow(t))
  const inForce = (first: CalibTest | undefined) =>
    a.versions.find(v => first !== undefined && v.createdAt <= first.startedAt) ?? a.current
  const ratioTests = recent.filter(t => forRatio(t.kind))
  const first = ratioTests[0]
  const atStart = inForce(first)
  // 会跳过的测试不论有没有做完都另看一次。只会把下限改高：
  // 这些测试也不能丢开，靠它们改小过的系数不能接着再改小一次
  const before = {
    icr: Math.max(atStart.icr, inForce(ratioTests.find(t => !atBreakfast(t) && !inRise(t))).icr),
    isf: Math.max(atStart.isf, inForce(ratioTests.find(t => !inRise(t))).isf),
  }
  // 这批测试开始以后用过的最大的系数：中途调大过的，改小的幅度要按调大后的算
  const since = [a.current, ...a.versions.filter(v => first !== undefined && v.createdAt > first.startedAt)]
  const limited: ('icr' | 'isf')[] = []
  const settle = (key: 'icr' | 'isf', s: CalibSummary, hadLow: boolean): number => {
    if (s.value === undefined) return a.current[key]
    const keep = hadLow ? 1 : 1 - CALIB.maxTighten
    // 调大后又改回来的，只挡住再改小，不把建议推到比现在还大
    const floor = Math.max(before[key] * keep, Math.min(Math.max(...since.map(v => v[key])) * keep, a.current[key]))
    const rounded = Math.round(s.value * 10) / 10
    if (s.value >= floor - EPS && rounded >= floor - EPS) return rounded
    limited.push(key)
    return Math.ceil(floor * 10 - 1e-6) / 10
  }
  const next = { icr: settle('icr', icr, low('meal')), isf: settle('isf', isf, low('correction')) }
  result.proposal = { ...next, limited, changed: next.icr !== a.current.icr || next.isf !== a.current.isf }
  return result
}

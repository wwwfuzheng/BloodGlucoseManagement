import type {
  BasalHabit, CurveModel, DoseEvent, EpochMs, ExerciseEvent, InsulinCatalog, InsulinId, MealEvent, Params, Targets, Trend,
} from './types'
import { BOUNDS } from './bounds'
import { durationMin } from './insulinCurve'
import { INSULINS } from './insulins'
import { BREAKFAST, isBreakfastTime } from './params'
import { predict, type PredictInput } from './predict'

/**
 * 专项校准：分开测，一次只测一个数（docs/superpowers/specs/2026-12-22-quick-calibration-design.md）。
 * 查长效（不吃不打）→ 早上会升多少（不吃不打，见 dawnTest.ts）→ 定量餐（碳水系数）→ 单独纠正（敏感系数）。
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
  keepDays: 14, needed: 2, maxTests: 5, agree: 0.2, maxTighten: 0.25,
} as const

const EPS = 1e-9

/** 查长效固定 4 小时；另外两种等短效起完作用 */
export function testDurationMin(kind: CalibKind, model: CurveModel): number {
  return kind === 'basal' ? CALIB.basalMin : durationMin(model)
}

/** 定量餐打完多少分钟再吃：常规胰岛素 30 分钟，速效马上吃 */
export function calibMealDelayMin(insulinId: InsulinId): number {
  return INSULINS[insulinId].family === 'regular' ? 30 : 0
}

/** 最近 14 天、当前这种短效的测试，按开始时间升序 */
export function recentTests<T extends CalibTest>(tests: T[], now: EpochMs, insulinId: InsulinId): T[] {
  return tests
    .filter(t => t.startedAt >= now - CALIB.keepDays * DAY && (t.kind === 'basal' || t.insulinId === insulinId))
    .sort((a, b) => a.startedAt - b.startedAt)
}

export function basalVerdict(t: CalibTest): 'pass' | 'fail' {
  const drift = Math.max(Math.abs((t.minBg ?? NaN) - t.startBg), Math.abs((t.maxBg ?? NaN) - t.startBg))
  return drift <= CALIB.basalDriftMax + EPS ? 'pass' : 'fail'
}

function basalStatus(recent: CalibTest[]): 'none' | 'pass' | 'fail' {
  const last = recent.filter(t => t.kind === 'basal' && t.status === 'done').pop()
  return last ? basalVerdict(last) : 'none'
}

export type CalibBlock =
  | { code: 'bolusActive' | 'mealRecent' | 'exerciseRecent' | 'lowRecent'; until: EpochMs }
  /** 测试要跨夜，until = 现在开始的话几点结束 */
  | { code: 'overnight'; until: EpochMs }
  /** 设了早餐系数，这顿会落在早餐时间；until = 最早几点可以开始 */
  | { code: 'breakfast'; until: EpochMs }
  | { code: 'basalOff' | 'needBasal' }

/** 现在不能开始测的原因（与血糖无关的）；空数组 = 可以开始填血糖 */
export function startBlocks(a: {
  kind: CalibKind; now: EpochMs; insulinId: InsulinId; catalog: InsulinCatalog
  doses: DoseEvent[]; meals: MealEvent[]; exercises: ExerciseEvent[]; bg: { time: EpochMs; value: number }[]
  tests: CalibTest[]; hypo: number; basalOff: boolean; breakfastSet?: boolean
}): CalibBlock[] {
  const { now, catalog } = a
  const out: CalibBlock[] = []
  const block = (code: 'bolusActive' | 'mealRecent' | 'exerciseRecent' | 'lowRecent', ends: EpochMs[]) => {
    const until = Math.max(...ends)
    if (until > now) out.push({ code, until })
  }
  if (a.kind !== 'basal' && basalStatus(recentTests(a.tests, now, a.insulinId)) !== 'pass') out.push({ code: 'needBasal' })
  if (a.basalOff) out.push({ code: 'basalOff' })
  const ends = now + testDurationMin(a.kind, catalog[a.insulinId].model) * MIN
  const day = new Date(now)
  const at = (hour: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour).getTime()
  if (now < at(CALIB.dayStartHour) || ends > at(CALIB.dayEndHour)) out.push({ code: 'overnight', until: ends })
  const delay = calibMealDelayMin(a.insulinId) * MIN
  if (a.kind === 'meal' && a.breakfastSet && isBreakfastTime(now + delay)) {
    out.push({ code: 'breakfast', until: at(BREAKFAST.untilHour) - delay })
  }
  block('bolusActive', a.doses
    .filter(d => catalog[d.insulinId]?.role === 'bolus' && d.units > 0)
    .map(d => d.time + durationMin(catalog[d.insulinId].model) * MIN))
  block('mealRecent', a.meals.filter(m => m.carbs > 0).map(m => m.time + Math.max(CALIB.mealGapMin, m.absorptionMin) * MIN))
  block('exerciseRecent', a.exercises.map(e => e.time + (e.durationMin + CALIB.exerciseGapMin) * MIN))
  block('lowRecent', [
    ...a.bg.filter(b => b.value < a.hypo).map(b => b.time),
    ...a.tests.filter(t => t.status === 'void' && t.voidReason === 'low').map(t => t.finishedAt ?? t.startedAt),
  ].map(t => t + CALIB.lowGapMin * MIN))
  return out
}

export interface CalibBgRange { min: number; max: number }
export function startRange(kind: CalibKind, targets: Targets): CalibBgRange {
  return kind === 'correction'
    ? { min: CALIB.corrStartMin, max: CALIB.corrStartMax }
    : { min: targets.safeLow + CALIB.startAboveSafeLow, max: CALIB.startMax }
}

export type CalibBgBlock = 'tooLow' | 'tooHigh' | 'notFlat'
export function bgBlock(kind: CalibKind, bg: number, trend: Trend, targets: Targets): CalibBgBlock | null {
  const { min, max } = startRange(kind, targets)
  if (bg < min - EPS) return 'tooLow'
  if (bg > max + EPS) return 'tooHigh'
  return trend === 'flat' ? null : 'notFlat'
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
  basal: 'none' | 'pass' | 'fail'
  icr: CalibSummary; isf: CalibSummary
  /** 做完了但算不出合理数值的次数 */
  unusable: { meal: number; correction: number }
  /** 设了早餐系数时，做完了但在早餐时间吃、没有算进全天系数的定量餐次数 */
  skippedBreakfast: number
  proposal?: CalibProposal
}

/**
 * 汇总测试结果并给出建议的系数（只是建议，由使用者确认后才保存）。
 * 系数变小 = 多打胰岛素：一次最多小 25%，那一步偏低过就不许变小；变大不限。
 * 幅度以这批测试开始前生效的系数为准（versions 新→旧），同一批测试反复保存不会越改越小；
 * 之后调大过的，按调大后的算，不然会一次改小超过 25%。
 * 设了早餐系数时，icr 另看早餐定量餐以外的第一次测试开始前的版本，两者取较大的：早餐测试不能放宽下限。
 */
export function calibrate(a: {
  tests: CalibTest[]; now: EpochMs; insulinId: InsulinId; current: Params
  versions: { createdAt: EpochMs; icr: number; isf: number }[]
}): CalibResult {
  const recent = recentTests(a.tests, a.now, a.insulinId)
  const done = (kind: CalibKind) => recent.filter(t => t.kind === kind && t.status === 'done')
  const known = (xs: (number | undefined)[]) => xs.filter((x): x is number => x !== undefined)

  // 早上吃的那顿只能说明早餐系数；偏低中止的照旧在下面当警告
  const corrections = done('correction'), allMeals = done('meal')
  const atBreakfast = (t: CalibTest) => a.current.icrBreakfast !== undefined && t.kind === 'meal'
    && isBreakfastTime(t.startedAt + calibMealDelayMin(t.insulinId) * MIN)
  const meals = allMeals.filter(t => !atBreakfast(t))
  const isfs = known(corrections.map(isfFrom))
  const isf = summarize(isfs)
  const isfUsed = isf.value ?? a.current.isf
  const icrs = known(meals.map(t => icrFrom(t, isfUsed)))
  const icr = summarize(icrs)
  const basal = basalStatus(recent)
  const result: CalibResult = {
    basal, icr, isf, unusable: { meal: meals.length - icrs.length, correction: corrections.length - isfs.length },
    skippedBreakfast: allMeals.length - meals.length,
  }
  if (basal !== 'pass' || (icr.value === undefined && isf.value === undefined)) return result

  const low = (kind: CalibKind) => recent.some(t => t.kind === kind && t.status === 'void' && t.voidReason === 'low')
  const inForce = (first: CalibTest | undefined) =>
    a.versions.find(v => first !== undefined && v.createdAt <= first.startedAt) ?? a.current
  const first = recent.find(t => t.kind !== 'basal')
  const before = inForce(first)
  // 早餐时间的定量餐不论有没有做完都另看一次。只会把下限改高：
  // 这些测试也不能丢开，靠它们改小过的系数不能接着再改小一次
  const icrBefore = Math.max(before.icr, inForce(recent.find(t => t.kind !== 'basal' && !atBreakfast(t))).icr)
  // 这批测试开始以后用过的最大的系数：中途调大过的，改小的幅度要按调大后的算
  const since = [a.current, ...a.versions.filter(v => first !== undefined && v.createdAt > first.startedAt)]
  const limited: ('icr' | 'isf')[] = []
  const settle = (key: 'icr' | 'isf', s: CalibSummary, hadLow: boolean): number => {
    if (s.value === undefined) return a.current[key]
    const base = key === 'icr' ? icrBefore : before.isf
    const keep = hadLow ? 1 : 1 - CALIB.maxTighten
    // 调大后又改回来的，只挡住再改小，不把建议推到比现在还大
    const floor = Math.max(base * keep, Math.min(Math.max(...since.map(v => v[key])) * keep, a.current[key]))
    const rounded = Math.round(s.value * 10) / 10
    if (s.value >= floor - EPS && rounded >= floor - EPS) return rounded
    limited.push(key)
    return Math.ceil(floor * 10 - 1e-6) / 10
  }
  const next = { icr: settle('icr', icr, low('meal')), isf: settle('isf', isf, low('correction')) }
  result.proposal = { ...next, limited, changed: next.icr !== a.current.icr || next.isf !== a.current.isf }
  return result
}

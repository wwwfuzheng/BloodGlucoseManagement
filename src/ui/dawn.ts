import type { CalibRecord, TrialRecord } from '../data/schema'
import { BREAKFAST_RULES, groupBy } from '../engine/breakfastIcr'
import { DAWN_RULES, dawnAtLeast, dawnRiseFn } from '../engine/dawn'
import { adviseDawn, DAWN_REVIEW, tooMuchAt, type DawnAdvice, type DawnSample } from '../engine/dawnReview'
import { DAWN_TEST, wentLow } from '../engine/dawnTest'
import type { DawnRise, EpochMs } from '../engine/types'
import {
  allBreakfasts, breakfastSample, comparable, isBreakfast, lowAfter, lowBreakfasts, reviewedIn, setupOf, type ReportInput,
} from './breakfastSamples'
import { mealSample, type MealSample } from './dailyTrends'
import { dawnParts } from './paramText'
import { periodFacts } from './reviewPeriod'

const DAY = 86_400_000
const EPS = 1e-9

export interface DawnReport {
  advice: DawnAdvice
  /** 给出建议的那组里，能比较的早餐有几天，和它们平均「实测 − 预测」 */
  days: number; meanError: number
  /** 那几次早餐预测时算的早上会升和现在用的不一样，上面的数是按现在用的重新算的 */
  recalculated?: true
}

/** 那次早餐的预测里，到核对那刻算了多少早上会升，和 predict 里加的一样 */
export const riseIn = (
  { trial, sample }: { trial: Pick<TrialRecord, 'createdAt' | 'form'>; sample: Pick<MealSample, 'time'> }, dawn: DawnRise,
): number => dawnRiseFn(dawn, trial.createdAt, trial.form.trend)(sample.time)

/** 要改小或停用 */
export type DawnLess = Extract<DawnAdvice, { kind: 'reduce' | 'stop' }>
export const givesLess = (advice: DawnAdvice): advice is DawnLess =>
  advice.kind === 'reduce' || advice.kind === 'stop'

/** 能看出早上会升算多没有的早餐，和预测里按当时那一版算了多少；没启用的 rise 是 undefined，算了不到 0.5 的不要 */
function countedBreakfasts(a: ReportInput, days: number) {
  const versions = new Map(a.versions.map(v => [v.id, v]))
  return allBreakfasts(a, days).flatMap(found => {
    const dawn = versions.get(found.trial.paramVersionId)?.dawn, rise = dawn && riseIn(found, dawn)
    return rise !== undefined && rise < DAWN_REVIEW.minRise ? [] : [{ ...found, dawn, rise }]
  })
}

/** 从现在用的版本往回数，早上会升没变过或者一次比一次小的那几版；停用过、重新启用或改大过，就到那里为止 */
function sinceEnabled({ versions, profile, params }: ReportInput): Set<string> {
  const run = new Set<string>()
  const current = versions.find(v => v.id === profile.currentParamVersionId)
  if (!current) return run
  let newer = params.dawn!
  const older = versions.filter(v => v !== current && v.createdAt <= current.createdAt).sort((x, y) => y.createdAt - x.createdAt)
  for (const { id, dawn } of [current, ...older]) {
    if (!dawn || !dawnAtLeast(dawn, newer)) break
    run.add(id)
    newer = dawn
  }
  return run
}

function reportOf(dawn: DawnRise, samples: DawnSample[], breakfastLows = 0): DawnReport {
  return {
    advice: adviseDawn({ dawn, samples, breakfastLows }),
    days: new Set(samples.map(s => s.date)).size,
    meanError: samples.length ? samples.reduce((sum, s) => sum + s.error, 0) / samples.length : 0,
  }
}

/**
 * 换过系数、设置，或者只改小了一点以前的早餐，按现在用的重新算，是不是还要改小或停用。看最近说要改的那组。
 * 当时就说打多了的才算：dawnEvidence 也是这样看的，停用以后，那之前的测试才不能又拿来启用。
 */
function stillTooMuch(a: ReportInput): DawnReport | undefined {
  const dawn = a.params.dawn!, run = sinceEnabled(a)
  const counted = countedBreakfasts(a, DAWN_REVIEW.days).flatMap(({ dawn: before, rise, ...found }) =>
    before && rise !== undefined && run.has(found.trial.paramVersionId) ? [{ ...found, before, rise }] : [])
  const groups = [...groupBy(counted, b => setupOf(b.trial)).values()]
    .map(group => ({ group, before: group[0]!.before, last: Math.max(...group.map(b => b.trial.createdAt)) }))
    .sort((x, y) => y.last - x.last)
  for (const { group, before } of groups) {
    const sample = ({ breakfast }: typeof group[number], error: number, rise: number): DawnSample => ({ date: breakfast.date, error, rise })
    const then = reportOf(before, group.map(b => sample(b, b.breakfast.error, b.rise)))
    if (!givesLess(then.advice)) continue
    if (dawnAtLeast(dawn, before)) return then // 没变过
    const now = reportOf(dawn, group.map(b => {
      const rise = riseIn(b, dawn)
      return sample(b, b.breakfast.error + b.rise - rise, rise)
    }))
    // 往小取一位小数会差不到 0.1；照着改过以后，不能因为这点零头又要他改
    if (givesLess(now.advice) && now.meanError < -DAWN_TEST.same - EPS) return { ...now, recalculated: true }
  }
  return undefined
}

/**
 * 启用以后，近 14 天的早餐说明该不该改小或停用。只在启用时用；挑早餐的规则和早餐系数一样。
 * 现在的版本和设置下记录还不够时，之前说过要改小或停用的仍然算数，免得换一下系数、改小一点就不提醒了。
 */
export function dawnReport(a: ReportInput): DawnReport {
  const dawn = a.params.dawn!
  const rows = reviewedIn(a, DAWN_REVIEW.days).filter(r => isBreakfast(r.trial))
  const samples = [...comparable(rows, row => mealSample(row, a.profile, a.now)).values()].flatMap((found): DawnSample[] => {
    const breakfast = breakfastSample(found), rise = riseIn(found, dawn)
    return breakfast && rise >= DAWN_REVIEW.minRise ? [{ date: breakfast.date, error: breakfast.error, rise }] : []
  })
  const current = reportOf(dawn, samples, lowBreakfasts(a, DAWN_REVIEW.days).length)
  return (current.advice.kind === 'wait' && stillTooMuch(a)) || current
}

/** 复盘里「早上会升」卡片的文案；要改小或停用时才有按钮 */
export function dawnReportText({ advice, days, meanError, recalculated }: DawnReport): { title: string; lines: string[]; action?: string } {
  const size = Math.abs(meanError).toFixed(1)
  // 四舍五入后是 0 时不写数
  const apart = Number(size) > 0 ? `约 ${size}` : '一点'
  const lower = `${recalculated ? '按现在用的算，' : ''}实测平均比预计低${apart}`
  switch (advice.kind) {
    case 'reduce': {
      const to = `改成约升 ${dawnParts(advice.dawn.points).total}`
      return {
        title: `建议${to}`, action: to,
        lines: [`近 ${DAWN_REVIEW.days} 天有 ${days} 天早餐能比较，${lower}，早餐可能打多了。`],
      }
    }
    case 'stop': return {
      title: '建议先停用', action: '停用「早上会升」',
      lines: [advice.reason === 'low' ? `近 ${DAWN_REVIEW.days} 天早餐后有过低血糖。`
        : `${lower}，改小后就不到 ${DAWN_RULES.minRise} 了。`],
    }
    case 'keep': return advice.reason === 'high'
      ? { title: '先不改', lines: [`实测平均比预计高${apart}。这里不会往上加，可以重新测一次。还偏高请找医生。`] }
      : { title: '先不用改', lines: ['早餐实测平均和预计接近。'] }
    case 'wait': return { title: '记录还不够', lines: [`要有 ${DAWN_REVIEW.minDays} 天能比较的早餐，现在有 ${advice.days} 天。`] }
  }
}

/** 专项测试里低过：中途偏低停了，或者查长效时填的最低偏低 */
const lowInTest = (t: CalibRecord, hypo: number): boolean => wentLow(t) || (t.minBg ?? Infinity) < hypo

/** 近 14 天（从现在往前数 14 个 24 小时）有没有低血糖：手记、复盘和专项测试里的都算 */
function lowSince(a: ReportInput, since: EpochMs): boolean {
  const hypo = a.targets.hypo
  // 看 30 天里最近的一次：14 个本地日比 14 个 24 小时短一点
  const lows = [periodFacts(a.trials, a.history.bg, a.profile, hypo, a.now, 30).lastLowAt, ...a.rows.map(r => lowAfter(r.trial, a))]
  return lows.some(t => t !== undefined && t >= since)
    || a.tests.some(t => lowInTest(t, hypo) && (t.finishedAt ?? t.startedAt) >= since)
}

/**
 * 能不能启用或加大，要从日常记录里看的两样。每次都重新算，不看他点没点过建议、在哪里停用的。
 * tooMuchAt：最近一次早餐打多了、或者早餐后低血糖的那次；没启用的那些天也看。
 */
export function dawnEvidence(a: ReportInput): { recentLow: boolean; tooMuchAt?: EpochMs } {
  const past = countedBreakfasts(a, BREAKFAST_RULES.pastDays).map(({ trial, breakfast: { date, error }, rise }) =>
    ({ date, error, time: trial.createdAt, rise, setup: setupOf(trial) }))
  const strong = tooMuchAt(past, a.now), lows = lowBreakfasts(a, BREAKFAST_RULES.pastDays).map(t => t.createdAt)
  const times = strong === undefined ? lows : [strong, ...lows]
  return {
    recentLow: lowSince(a, a.now - DAWN_TEST.keepDays * DAY),
    ...(times.length && { tooMuchAt: Math.max(...times) }),
  }
}

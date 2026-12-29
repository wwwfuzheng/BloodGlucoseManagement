import type { CalibRecord } from '../data/schema'
import { BREAKFAST_RULES } from '../engine/breakfastIcr'
import { dawnRiseFn } from '../engine/dawn'
import { adviseDawn, DAWN_REVIEW, tooMuchAt, type DawnAdvice, type DawnSample } from '../engine/dawnReview'
import { DAWN_TEST, wentLow } from '../engine/dawnTest'
import type { DawnRise, EpochMs } from '../engine/types'
import {
  allBreakfasts, breakfastSample, comparable, isBreakfast, lowAfter, lowBreakfasts, reviewedIn, setupOf, type Compared, type ReportInput,
} from './breakfastSamples'
import { mealSample } from './dailyTrends'
import { periodFacts } from './reviewPeriod'

const DAY = 86_400_000

export interface DawnReport {
  advice: DawnAdvice
  /** 能比较的早餐有几天，和它们平均「实测 − 预测」 */
  days: number; meanError: number
}

/** 那次早餐的预测里，到核对那刻算了多少早上会升，和 predict 里加的一样 */
const riseIn = ({ trial, sample }: Compared, dawn: DawnRise): number =>
  dawnRiseFn(dawn, trial.createdAt, trial.form.trend)(sample.time)

/** 启用以后，近 14 天的早餐说明该不该改小或停用。只在启用时用；挑早餐的规则和早餐系数一样 */
export function dawnReport(a: ReportInput): DawnReport {
  const dawn = a.params.dawn!
  const rows = reviewedIn(a, DAWN_REVIEW.days).filter(r => isBreakfast(r.trial))
  const samples = [...comparable(rows, row => mealSample(row, a.profile, a.now)).values()].flatMap((found): DawnSample[] => {
    const breakfast = breakfastSample(found), rise = riseIn(found, dawn)
    return breakfast && rise >= DAWN_REVIEW.minRise ? [{ date: breakfast.date, error: breakfast.error, rise }] : []
  })
  return {
    advice: adviseDawn({ dawn, samples, breakfastLows: lowBreakfasts(a, DAWN_REVIEW.days).length }),
    days: new Set(samples.map(s => s.date)).size,
    meanError: samples.length ? samples.reduce((sum, s) => sum + s.error, 0) / samples.length : 0,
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
  const versions = new Map(a.versions.map(v => [v.id, v]))
  const past = allBreakfasts(a).flatMap(found => {
    const { trial, breakfast } = found, dawn = versions.get(trial.paramVersionId)?.dawn
    const rise = dawn && riseIn(found, dawn)
    if (rise !== undefined && rise < DAWN_REVIEW.minRise) return []
    return [{ date: breakfast.date, error: breakfast.error, time: trial.createdAt, rise, setup: setupOf(trial) }]
  })
  const strong = tooMuchAt(past, a.now), lows = lowBreakfasts(a, BREAKFAST_RULES.pastDays).map(t => t.createdAt)
  const times = strong === undefined ? lows : [strong, ...lows]
  return {
    recentLow: lowSince(a, a.now - DAWN_TEST.keepDays * DAY),
    ...(times.length && { tooMuchAt: Math.max(...times) }),
  }
}

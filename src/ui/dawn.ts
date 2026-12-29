import type { CalibRecord, TrialRecord } from '../data/schema'
import { BREAKFAST_RULES, groupBy } from '../engine/breakfastIcr'
import { DAWN_RULES, dawnRiseFn } from '../engine/dawn'
import { adviseDawn, DAWN_REVIEW, tooMuchAt, type DawnAdvice, type DawnSample } from '../engine/dawnReview'
import { DAWN_TEST, wentLow } from '../engine/dawnTest'
import type { DawnRise, EpochMs } from '../engine/types'
import {
  allBreakfasts, breakfastSample, comparable, isBreakfast, lowAfter, lowBreakfasts, reviewedIn, setupOf, type Compared, type ReportInput,
} from './breakfastSamples'
import { mealSample, reviewedMeal, type MealSample } from './dailyTrends'
import { dawnParts } from './paramText'
import type { ReviewRow } from './reviewEvidence'
import { periodFacts } from './reviewPeriod'

const DAY = 86_400_000

export interface DawnReport {
  advice: DawnAdvice
  /** 给出建议的那组里，能比较的早餐有几天，和它们平均「实测 − 预测」 */
  days: number; meanError: number
}

/** 那次早餐的预测里，到核对那刻算了多少早上会升，和 predict 里加的一样 */
export const riseIn = (
  { trial, sample }: { trial: Pick<TrialRecord, 'createdAt' | 'form'>; sample: Pick<MealSample, 'time'> }, dawn: DawnRise,
): number => dawnRiseFn(dawn, trial.createdAt, trial.form.trend)(sample.time)

/** 要改小或停用 */
export const givesLess = (advice: DawnAdvice): advice is Extract<DawnAdvice, { kind: 'reduce' | 'stop' }> =>
  advice.kind === 'reduce' || advice.kind === 'stop'

/**
 * 早上会升和现在一样的早餐，按当时的系数版本和设置分组，最近吃过的那组在前。
 * 每次只和自己当时的预测比，和 dawnEvidence 挑的一样：这里说打多了，那之前的测试就不能再用。
 */
function sameRiseGroups(a: ReportInput, rows: ReviewRow[], dawn: DawnRise): Compared[][] {
  const same = new Set(a.versions.filter(v => JSON.stringify(v.dawn) === JSON.stringify(dawn)).map(v => v.id))
  const found = [...comparable(rows, row => reviewedMeal(row, a.now)).values()].filter(({ trial }) => same.has(trial.paramVersionId))
  const last = (group: Compared[]) => Math.max(...group.map(({ trial }) => trial.createdAt))
  return [...groupBy(found, ({ trial }) => setupOf(trial)).values()].sort((x, y) => last(y) - last(x))
}

/**
 * 启用以后，近 14 天的早餐说明该不该改小或停用。只在启用时用；挑早餐的规则和早餐系数一样。
 * 只换了系数或设置、早上会升没变时，现在这组记录还不够，但换之前说过要改小或停用的仍然算数，免得一换就不提醒了。
 */
export function dawnReport(a: ReportInput): DawnReport {
  const dawn = a.params.dawn!
  const rows = reviewedIn(a, DAWN_REVIEW.days).filter(r => isBreakfast(r.trial))
  const breakfastLows = lowBreakfasts(a, DAWN_REVIEW.days).length
  function report(group: Iterable<Compared>): DawnReport {
    const samples = [...group].flatMap((found): DawnSample[] => {
      const breakfast = breakfastSample(found), rise = riseIn(found, dawn)
      return breakfast && rise >= DAWN_REVIEW.minRise ? [{ date: breakfast.date, error: breakfast.error, rise }] : []
    })
    return {
      advice: adviseDawn({ dawn, samples, breakfastLows }),
      days: new Set(samples.map(s => s.date)).size,
      meanError: samples.length ? samples.reduce((sum, s) => sum + s.error, 0) / samples.length : 0,
    }
  }
  const current = report(comparable(rows, row => mealSample(row, a.profile, a.now)).values())
  if (current.advice.kind !== 'wait') return current
  return sameRiseGroups(a, rows, dawn).map(report).find(r => givesLess(r.advice)) ?? current
}

/** 复盘里「早上会升」卡片的文案；要改小或停用时才有按钮 */
export function dawnReportText({ advice, days, meanError }: DawnReport): { title: string; lines: string[]; action?: string } {
  const size = Math.abs(meanError).toFixed(1)
  // 四舍五入后是 0 时不写数
  const apart = Number(size) > 0 ? `约 ${size}` : '一点'
  switch (advice.kind) {
    case 'reduce': {
      const to = `改成约升 ${dawnParts(advice.dawn.points).total}`
      return {
        title: `建议${to}`, action: to,
        lines: [`近 ${DAWN_REVIEW.days} 天有 ${days} 天早餐能比较，实测平均比预计低${apart}，早餐可能打多了。`],
      }
    }
    case 'stop': return {
      title: '建议先停用', action: '停用「早上会升」',
      lines: [advice.reason === 'low' ? `近 ${DAWN_REVIEW.days} 天早餐后有过低血糖。`
        : `实测平均比预计低${apart}，改小后就不到 ${DAWN_RULES.minRise} 了。`],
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

import type { Profile } from '../data/schema'
import { INSULINS } from '../engine/insulins'
import { localDateKey } from '../engine/time'
import { candidateKey } from './candidate'
import { mealSlot } from './occasions'
import { MATCH_MS, type ReviewRow } from './reviewEvidence'
import type { ReviewWindow } from './reviewInsights'
import { DEVIATION_LIMIT, reviewDates } from './reviewPeriod'

const MIN = 60_000
const MEALS = ['早餐', '午餐', '晚餐'] as const
type Meal = typeof MEALS[number]
type Sample = { label: Meal; date: string; error: number }
/** error：实测 − 预测；time：实测时间；minutes：从试算时算起的分钟数 */
export type MealSample = Sample & { time: number; minutes: number }

export interface DailyTrend {
  label: Meal
  count: number
  days: number
  status: 'few' | 'high' | 'low' | 'close' | 'mixed' | 'risk'
  mae?: number
  previous?: { count: number; mae: number }
}

function distinctDays(samples: Sample[]) {
  return new Set(samples.map(s => s.date)).size
}

function mae(samples: Sample[]) {
  return samples.reduce((sum, s) => sum + Math.abs(s.error), 0) / samples.length
}

/** ±2 只描述实测相对预计的偏差，不用于调整系数。 */
function pattern(samples: Sample[]): DailyTrend['status'] {
  if (samples.every(s => s.error > DEVIATION_LIMIT)) return 'high'
  if (samples.every(s => s.error < -DEVIATION_LIMIT)) return 'low'
  if (samples.every(s => Math.abs(s.error) <= DEVIATION_LIMIT)) return 'close'
  return 'mixed'
}

/** 一次可靠的正餐复盘，和它自己当时的预测比，不看现在的版本、针型和设置。低血糖和去重由调用方处理。 */
export function reviewedMeal({ trial, quality, points }: ReviewRow, now: number): MealSample | undefined {
  const { createdAt, form, review } = trial
  if (quality !== 'strong' || INSULINS[form.insulinId]?.role !== 'bolus' || (form.carbs ?? 0) <= 0
    || review?.actualBg === undefined) return
  const label = mealSlot(createdAt + form.mealOffsetMin * MIN)
  if (label === '加餐') return
  const time = review.measuredAt ?? review.dueAt
  if (time <= createdAt || time > now) return
  const point = points.find(p => p.time === time)
  if (!point || !Number.isFinite(point.value) || !Number.isFinite(point.predicted)) return
  return { label, date: localDateKey(createdAt), error: point.value - point.predicted, time, minutes: (time - createdAt) / MIN }
}

/** 能放在一起看的复盘：现用版本、针型和设置，按现用复盘时间实测的。 */
export function mealSample(row: ReviewRow, profile: Profile, now: number): MealSample | undefined {
  const { createdAt, form, paramVersionId, context } = row.trial
  if (paramVersionId !== profile.currentParamVersionId || form.insulinId !== profile.bolusInsulinId
    || context?.contextKey !== candidateKey(profile)) return
  const sample = reviewedMeal(row, now)
  if (!sample || Math.abs(sample.time - createdAt - profile.reviewDelayMin * MIN) > MATCH_MS) return
  return sample
}

/** 窗口按本地试算日期，餐次按计划进餐时刻。两个低血糖标记也涵盖复盘以外的手记。 */
export function dailyTrends(rows: ReviewRow[], profile: Profile, now: number, days: ReviewWindow,
  hasLow: boolean, previousHasLow = false): DailyTrend[] {
  const { start, previousStart } = reviewDates(now, days)
  const current: Sample[] = [], previous: Sample[] = []
  const trials = new Set<string>(), measurements = new Set<number>()

  for (const row of rows) {
    const { id, createdAt } = row.trial
    if (createdAt < previousStart || createdAt > now) continue
    const recent = createdAt >= start
    // 先查风险，排除干扰或旧版本时不能把低血糖一起排除。
    if (row.low) {
      if (recent) hasLow = true
      else previousHasLow = true
      continue
    }
    const sample = mealSample(row, profile, now)
    if (!sample || trials.has(id) || measurements.has(sample.time)) continue
    trials.add(id)
    measurements.add(sample.time)
    const period = recent ? current : previous
    period.push(sample)
  }

  return MEALS.map(label => {
    const samples = current.filter(s => s.label === label)
    const counts = { label, count: samples.length, days: distinctDays(samples) }
    if (hasLow) return { ...counts, status: 'risk' }
    if (counts.days < 3) return { ...counts, status: 'few' }
    const trend: DailyTrend = { ...counts, status: pattern(samples), mae: mae(samples) }
    const prior = previous.filter(s => s.label === label)
    if (!previousHasLow && distinctDays(prior) >= 3) {
      trend.previous = { count: prior.length, mae: mae(prior) }
    }
    return trend
  })
}

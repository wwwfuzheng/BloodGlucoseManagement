import type { CalibRecord, ParamVersion, Profile, TrialRecord } from '../data/schema'
import { BREAKFAST_RULES, type BreakfastSample, type PastBreakfast } from '../engine/breakfastIcr'
import { ABSORPTION, absorbedFraction } from '../engine/carbs'
import { INSULINS } from '../engine/insulins'
import { isBreakfastTime } from '../engine/params'
import type { EpochMs, Params, Targets } from '../engine/types'
import { reviewedMeal, type MealSample } from './dailyTrends'
import { firstLow, type ReviewHistory, type ReviewRow } from './reviewEvidence'
import { reviewDates } from './reviewPeriod'

// 从复盘记录里挑早餐。早餐系数和「早上会升」的推荐都用这一套，挑的规则才一样
const MIN = 60_000

export interface ReportInput {
  rows: ReviewRow[]; trials: TrialRecord[]; history: ReviewHistory; tests: CalibRecord[]; versions: ParamVersion[]
  profile: Profile; params: Params; targets: Targets; now: number
}

export const isBolus = (id: TrialRecord['form']['insulinId']) => INSULINS[id]?.role === 'bolus'

/** 早餐时间吃的碳水，不含快糖（快糖不按早餐系数算） */
export function isBreakfast({ createdAt, form }: TrialRecord): boolean {
  return isBolus(form.insulinId) && (form.carbs ?? 0) > 0 && form.absorptionMin > ABSORPTION.veryFast
    && isBreakfastTime(createdAt + form.mealOffsetMin * MIN)
}

/** 是不是近几个本地日（含今天）里的试算 */
function inLastDays(now: number, days: number) {
  const { start } = reviewDates(now, days)
  return (t: TrialRecord) => t.createdAt >= start && t.createdAt <= now
}

/** 打了短效的早餐，不管哪个系数版本、哪种短效、有没有复盘 */
export function dosedBreakfasts({ trials, now }: ReportInput, days: number): TrialRecord[] {
  const recent = inLastDays(now, days)
  return trials.filter(t => recent(t) && isBreakfast(t) && t.form.units > 0)
}

export function reviewedIn({ rows, now }: ReportInput, days: number): ReviewRow[] {
  const recent = inLastDays(now, days)
  return rows.filter(r => recent(r.trial))
}

export type Compared = { trial: TrialRecord; sample: MealSample }

/** 能和预计比较的复盘，按试算 id 取，低血糖的除外。每次试算、每次实测各只用一次，和三餐复盘趋势一样 */
export function comparable(rows: ReviewRow[], sampleOf: (row: ReviewRow) => MealSample | undefined): Map<string, Compared> {
  const found = new Map<string, Compared>()
  const measurements = new Set<number>()
  for (const row of rows) {
    const sample = row.low ? undefined : sampleOf(row)
    if (!sample || found.has(row.trial.id) || measurements.has(sample.time)) continue
    found.set(row.trial.id, { trial: row.trial, sample })
    measurements.add(sample.time)
  }
  return found
}

export const absorbedAt = ({ form }: TrialRecord, minutes: number) =>
  absorbedFraction(minutes - form.mealOffsetMin, form.absorptionMin)

/** 推算用的早餐样本。核对时还没吸收到九成的不能用 */
export function breakfastSample({ trial, sample }: Compared): BreakfastSample | undefined {
  const absorbed = absorbedAt(trial, sample.minutes)
  if (absorbed < BREAKFAST_RULES.minAbsorbed) return
  return { date: sample.date, carbs: trial.form.carbs!, absorbed, error: sample.error }
}

/** 试算当时的系数版本、针型、设置和核对时间，都用存下的值。mealSample 按这几样挑记录，要一致 */
export const setupOf = ({ paramVersionId, form, context, review, createdAt }: TrialRecord): string =>
  JSON.stringify([paramVersionId, form.insulinId, context?.contextKey, review!.dueAt - createdAt])

/** 近几天（默认 60 天）能比较、也吸收完了的早餐。每次只和自己当时的预测比，不看现在的版本和设置，免得换个版本就忘了打多过 */
export function allBreakfasts(a: ReportInput, days: number = BREAKFAST_RULES.pastDays): (Compared & { breakfast: BreakfastSample })[] {
  const rows = reviewedIn(a, days).filter(r => isBreakfast(r.trial))
  return [...comparable(rows, row => reviewedMeal(row, a.now)).values()].flatMap(found => {
    const breakfast = breakfastSample(found)
    return breakfast ? [{ ...found, breakfast }] : []
  })
}

/** 用过的早餐系数。compared 是现在的版本和设置下能比较的，用来标出推算用的那几次 */
export function pastBreakfasts(a: ReportInput, compared: Map<string, Compared>, usedIcr: (t: TrialRecord) => number): PastBreakfast[] {
  const inWindow = inLastDays(a.now, BREAKFAST_RULES.days)
  return allBreakfasts(a).map(({ trial, breakfast }) => ({
    ...breakfast, icr: usedIcr(trial), time: trial.createdAt, setup: setupOf(trial),
    recent: trial.paramVersionId === a.profile.currentParamVersionId && inWindow(trial), current: compared.has(trial.id),
  }))
}

/** 这次试算后，药效期间第一次低血糖的时间；没有为 undefined。低血糖线取当时和现在较高的一条 */
export function lowAfter(t: TrialRecord, { history, targets, now }: ReportInput): EpochMs | undefined {
  const hypo = Math.max(t.targets.hypo, targets.hypo)
  return firstLow({ ...t, targets: { ...t.targets, hypo } }, history, now)
}

/** 近几天打了短效、之后有过低血糖的早餐 */
export const lowBreakfasts = (a: ReportInput, days: number): TrialRecord[] =>
  dosedBreakfasts(a, days).filter(t => lowAfter(t, a) !== undefined)

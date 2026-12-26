import type { Candidate, Profile } from '../data/schema'
import { ABSORPTION } from '../engine/carbs'
import { INSULINS } from '../engine/insulins'
import { mealIcr } from '../engine/params'
import { predictedAt } from '../engine/review'
import type { Params, PredictionPoint } from '../engine/types'
import { localDateKey } from '../engine/time'
import { candidateKey } from './candidate'
import { DEVIATION_LIMIT, hasMealOrBolus, reviewDates } from './reviewPeriod'
import { mealSlot } from './occasions'
import type { ReviewRow } from './reviewEvidence'

type Point = ReviewRow['points'][number]
export const REVIEW_WINDOWS = [7, 14, 30] as const
export type ReviewWindow = typeof REVIEW_WINDOWS[number]
export const DEFAULT_REVIEW_WINDOW = 14

function inWindow(rows: ReviewRow[], now: number, days: ReviewWindow) {
  const { start } = reviewDates(now, days)
  return rows.filter(({ trial }) => trial.createdAt >= start && trial.createdAt <= now)
}

const current = ({ trial }: ReviewRow, profile: Profile) =>
  trial.paramVersionId === profile.currentParamVersionId && trial.form.insulinId === profile.bolusInsulinId

/** 汇总只看用户核对的主点。不能因补了几次血糖就让这次试算占更大比重。 */
function primary(row: ReviewRow) {
  const review = row.trial.review
  if (!review || row.quality === 'excluded') return
  return row.points.find(p => p.time === (review.measuredAt ?? review.dueAt)
    && Number.isFinite(p.predicted) && Number.isFinite(p.value))
}

function summarize(points: Point[]) {
  const count = points.length
  const errors = points.map(p => p.value - p.predicted)
  return {
    count,
    mean: count ? errors.reduce((sum, e) => sum + e, 0) / count : 0,
    mae: count ? errors.reduce((sum, e) => sum + Math.abs(e), 0) / count : 0,
  }
}

function mainPoints(rows: ReviewRow[]) {
  return rows.map(primary).filter((p): p is Point => !!p)
}

function grouped<T>(items: T[], labels: string[], labelOf: (item: T) => string, points: (group: T[]) => Point[]) {
  return labels.flatMap(label => {
    const group = items.filter(item => labelOf(item) === label)
    return group.length ? [{ label, ...summarize(points(group)) }] : []
  })
}

function meal({ trial }: ReviewRow) {
  const form = trial.form
  return form.carbs ? mealSlot(trial.createdAt + form.mealOffsetMin * 60000) : '未进餐'
}

function absorption({ trial }: ReviewRow) {
  const t = trial.form.absorptionMin
  return t <= ABSORPTION.fast ? '吸收快' : t <= ABSORPTION.medium ? '吸收一般' : '吸收慢'
}

function timeSlot(p: Point) {
  if (p.end) return '作用末期'
  const hour = Math.round(p.minutes / 30) / 2
  return hour >= 1 && hour <= 4 ? '约 ' + hour + ' 小时' : '其他时点'
}

function historyByVersion(rows: ReviewRow[]) {
  const groups = new Map<string, ReviewRow[]>()
  for (const row of rows) {
    const key = row.trial.paramVersionId + ':' + row.trial.form.insulinId
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return [...groups].map(([key, group]) => {
    const { paramVersionId, form } = group[0]!.trial
    return {
      key, paramVersionId, insulinId: form.insulinId,
      latest: Math.max(...group.map(r => r.trial.createdAt)),
      low: group.filter(r => r.low).length, ...summarize(mainPoints(group)),
    }
  }).sort((a, b) => b.latest - a.latest)
}

type FactorKind = '早餐' | '其他餐' | '单独纠正'

function factorKind(row: ReviewRow): FactorKind {
  const slot = meal(row)
  return slot === '未进餐' ? '单独纠正' : slot === '早餐' ? '早餐' : '其他餐'
}

// 只描述反复出现的偏差。沿用使用说明中的 ±2 参考范围，不能据此推断系数或剂量。
function factors(rows: ReviewRow[], profile: Profile, breakfastSet: boolean) {
  const signals: string[] = []
  const key = candidateKey(profile)
  const checkCarbs = (name: string) => '先核对饭量、进餐时间，再和医生核对' + name + '。'
  // 没单独设早餐系数时，三餐用的是同一个
  const hints: Record<FactorKind, string> = {
    早餐: checkCarbs(breakfastSet ? '早餐碳水系数' : '碳水系数'),
    其他餐: checkCarbs(breakfastSet ? '全天碳水系数' : '碳水系数'),
    单独纠正: '可和医生核对敏感系数。',
  }
  for (const kind of ['早餐', '其他餐', '单独纠正'] as const) {
    const meals = kind !== '单独纠正'
    const errors: number[] = []
    const dates = new Set<string>(), measured = new Set<number>()
    for (const row of rows) {
      const { form } = row.trial
      if (row.quality !== 'strong' || row.low || row.trial.context?.contextKey !== key
        || form.exercise || form.trend !== 'flat' || form.units <= 0
        || INSULINS[form.insulinId].role !== 'bolus' || factorKind(row) !== kind) continue
      if (!meals && !(form.bg !== undefined && form.bg > row.trial.targets.bandHigh)) continue
      const end = row.points.find(p => p.end)
      if (end && !measured.has(end.time) && (!meals || end.minutes >= form.mealOffsetMin + form.absorptionMin)) {
        dates.add(localDateKey(row.trial.createdAt))
        measured.add(end.time)
        errors.push(end.value - end.predicted)
      }
    }
    if (dates.size < 3) continue
    const direction = errors.every(e => e > DEVIATION_LIMIT) ? '高' : errors.every(e => e < -DEVIATION_LIMIT) ? '低' : ''
    if (!direction) continue
    signals.push(kind + '的 ' + errors.length + ' 次复盘中，作用末期实测都比预计' + direction + ' 2 mmol/L 以上。' + hints[kind])
  }
  return signals
}

/** 看实测首次偏低时是否已经能预见风险，不能用更晚的预测低点算作命中。 */
function firstLowTime(row: ReviewRow) {
  return row.firstLowAt ?? row.points.find(p => p.value < row.trial.targets.hypo)?.time
}

function missedLow(row: ReviewRow, prediction: PredictionPoint[]) {
  const threshold = row.trial.targets.hypo
  const time = firstLowTime(row)
  if (time === undefined) return false
  return !prediction.some(p => p.t <= time && p.bg < threshold)
    && (!covers(prediction, time) || predictedAt(prediction, time) >= threshold)
}

/** breakfastSet：现用系数有没有单独的早餐系数，只影响提示里写哪个系数 */
export function reviewInsights(rows: ReviewRow[], profile: Profile, now: number, days: ReviewWindow, breakfastSet = false) {
  const recent = inWindow(rows, now, days)
  const sameVersion = recent.filter(r => current(r, profile))
  const active = sameVersion.filter(r => hasMealOrBolus(r.trial))
  const history = historyByVersion(recent.filter(r => !current(r, profile)))
  const lows = sameVersion.filter(r => r.low)
  const usable = active.filter(r => primary(r))
  const points = mainPoints(usable)
  const reasons = [...new Set(active.flatMap(r => r.reasons))]
  const times = usable.flatMap(r => r.points).filter(p => Number.isFinite(p.predicted) && Number.isFinite(p.value))
  return {
    history, reasons, total: active.length,
    strong: usable.filter(r => r.quality === 'strong').length,
    standard: usable.filter(r => r.quality === 'standard').length,
    excluded: active.length - usable.length,
    low: lows.length, excludedLow: lows.filter(r => r.quality === 'excluded').length,
    otherLow: history.reduce((sum, h) => sum + h.low, 0),
    missed: lows.filter(r => missedLow(r, r.trial.prediction)).length,
    summary: summarize(points), pairs: points.map(p => ({ actual: p.value, predicted: p.predicted })),
    meals: grouped(usable, ['早餐', '午餐', '晚餐', '加餐', '未进餐'], meal, mainPoints),
    times: grouped(times, ['约 1 小时', '约 1.5 小时', '约 2 小时', '约 2.5 小时', '约 3 小时', '约 3.5 小时', '约 4 小时', '作用末期', '其他时点'], timeSlot, g => g),
    contexts: [
      ...grouped(active.filter(r => r.trial.form.carbs), ['吸收快', '吸收一般', '吸收慢'], absorption, mainPoints),
      ...grouped(active, ['计划运动', '未计划运动'], r => r.trial.form.exercise ? '计划运动' : '未计划运动', mainPoints),
    ],
    signals: recent.some(r => r.low) ? [] : factors(usable, profile, breakfastSet),
  }
}

export function reviewHeadline(rows: ReviewRow[], profile: Profile, now: number): string {
  const recent = inWindow(rows, now, DEFAULT_REVIEW_WINDOW)
  const span = '近 ' + DEFAULT_REVIEW_WINDOW + ' 天'
  const low = recent.filter(r => r.low).length
  if (low) return span + '有 ' + low + ' 次复盘出现低血糖，请先和医生核对。'
  const summary = summarize(mainPoints(recent.filter(r => current(r, profile) && hasMealOrBolus(r.trial))))
  return summary.count
    ? span + '现用系数核对了 ' + summary.count + ' 次，平均相差约 ' + summary.mae.toFixed(1) + ' mmol/L。'
    : span + '还没有可比较的复盘。'
}

function covers(points: PredictionPoint[], t: number) {
  return points.length > 0 && points[0]!.t <= t && points[points.length - 1]!.t >= t
}

/** 候选对照不受日常报告天数限制，只比较候选建立后、两套预测同时留存的实测。 */
export function compareCandidate(rows: ReviewRow[], candidate: Candidate, current?: Params) {
  const times = new Set<number>(), trials = new Set<string>(), lows = new Set<number>()
  const currentMisses = new Set<number>(), candidateMisses = new Set<number>()
  let currentError = 0, candidateError = 0
  for (const row of rows) {
    const t = row.trial
    if (t.createdAt <= candidate.createdAt || t.paramVersionId !== candidate.baseVersionId
      || t.form.insulinId !== candidate.insulinId || t.context?.contextKey !== candidate.contextKey
      || t.shadow?.candidateId !== candidate.id) continue
    const shadow = t.shadow.prediction
    // 干扰可能造成低血糖，不能因为不进平均误差就藏起这次风险。
    if (row.low) {
      const lowAt = firstLowTime(row) ?? t.createdAt
      lows.add(lowAt)
      if (missedLow(row, t.prediction)) currentMisses.add(lowAt)
      if (missedLow(row, shadow)) candidateMisses.add(lowAt)
    }
    if (row.quality !== 'strong' || trials.has(t.id)) continue
    if (current && candidate.icr !== current.icr) {
      if (!t.form.carbs) continue
      // 这一餐用不到全天碳水系数（比如设了早餐系数时的早餐），不能拿来验证它
      const meal = { time: t.createdAt + t.form.mealOffsetMin * 60_000, absorptionMin: t.form.absorptionMin }
      if (mealIcr(meal, current) === mealIcr(meal, { ...current, icr: candidate.icr })) continue
    }
    const p = primary(row)
    if (!p || p.time <= t.createdAt || times.has(p.time) || !covers(shadow, p.time) || !covers(t.prediction, p.time)) continue
    const predicted = predictedAt(shadow, p.time)
    // 两套预测完全相同，不能检验系数的差别。
    if (!Number.isFinite(predicted) || Math.abs(predicted - p.predicted) < 1e-6) continue
    trials.add(t.id)
    times.add(p.time)
    currentError += Math.abs(p.value - p.predicted)
    candidateError += Math.abs(p.value - predicted)
  }
  const count = times.size
  return {
    count, currentMae: count ? currentError / count : 0, candidateMae: count ? candidateError / count : 0,
    currentMisses: currentMisses.size, candidateMisses: candidateMisses.size, lowCount: lows.size,
  }
}

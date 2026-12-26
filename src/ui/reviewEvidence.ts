import type { BgReading, DoseRecord, ExerciseRecord, MealRecord, TrialRecord } from '../data/schema'
import { bolusIob, resolveCatalog } from '../engine/insulinCurve'
import { INSULINS } from '../engine/insulins'
import { predictedAt } from '../engine/review'
import { localDateKey, localTimeOn } from '../engine/time'

const MIN = 60_000
export const MATCH_MS = 5 * MIN
export interface ReviewHistory {
  bg: BgReading[]; doses: DoseRecord[]; meals: MealRecord[]; exercises: ExerciseRecord[]
}
export interface ReviewRow {
  trial: TrialRecord
  quality: 'excluded' | 'standard' | 'strong'
  reasons: string[]
  low: boolean
  firstLowAt?: number
  points: { time: number; value: number; minutes: number; predicted: number; end: boolean }[]
}

/** 只找手记，保留时间与来源。多个候选由使用者自己选择。 */
export function matchingReadings(t: TrialRecord, bg: BgReading[], now: number, target = t.review!.dueAt) {
  const distance = (b: BgReading) => Math.abs(b.time - target)
  return bg.filter(b => b.id !== t.bgId && b.time > t.createdAt && b.time <= now && distance(b) <= MATCH_MS)
    .sort((a, b) => distance(a) - distance(b) || a.time - b.time)
}

export function reviewTimes(t: TrialRecord, now: number): number[] {
  const offsets = new Set([60, 120, 180])
  if (t.context && t.form.units > 0) offsets.add(t.context.durationMin)
  const last = t.prediction.at(-1)?.t ?? 0
  return [...offsets].map(m => t.createdAt + m * MIN)
    .filter(time => time <= Math.min(last, now) && Math.abs(time - t.review!.dueAt) > MATCH_MS)
    .sort((a, b) => a - b)
}

/** Repository 按时间升序返回记录。只截取这一餐附近的部分，避免每次复盘都扫描所有历史。 */
export function between<T extends {time: number}>(rows: T[], from: number, until: number) {
  let lo = 0, hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid]!.time < from) lo = mid + 1
    else hi = mid
  }
  const start = lo
  while (lo < rows.length && rows[lo]!.time <= until) lo++
  return rows.slice(start, lo)
}

export function riskWindowEnd(t: TrialRecord, now: number) {
  const measured = t.review?.measuredAt ?? t.review?.dueAt ?? t.createdAt
  // 药效末期可匹配前后 5 分钟，不能漏掉稍晚的那次实测。
  return Math.min(now, Math.max(measured, t.createdAt + (t.context?.durationMin ?? 180) * MIN + MATCH_MS))
}

/** 药效期间的手记低血糖独立于复盘完成状态。清理待办不应抹掉已发生的风险。 */
export function firstLow(t: TrialRecord, history: ReviewHistory, now: number) {
  const r = t.review
  const measured = r?.measuredAt ?? r?.dueAt ?? t.createdAt
  const end = riskWindowEnd(t, now)
  const time = between(history.bg, t.createdAt, end).find(b => b.value < t.targets.hypo)?.time
  if (r?.actualBg !== undefined && r.actualBg < t.targets.hypo && measured <= now) return Math.min(time ?? measured, measured)
  return time
}

/** 长效和习惯时间相差不超过这么多分钟，算按时打的 */
const BASAL_MATCH_MIN = 60

/** 这一针对应哪个习惯时间：前一天、当天、后一天里最近的一个，差得太多就没有。按记录上显示的时分比，不看秒。 */
function habitTime(time: number, times: string[]): number | undefined {
  const minute = Math.floor(time / MIN) * MIN
  const gap = (slot: number) => Math.abs(slot - minute)
  return [-1, 0, 1].flatMap(offset => {
    const day = new Date(time)
    day.setHours(12, 0, 0, 0)
    day.setDate(day.getDate() + offset)
    return times.map(hhmm => localTimeOn(day.getTime(), hhmm))
  }).filter(slot => gap(slot) <= BASAL_MATCH_MIN * MIN).sort((a, b) => gap(a) - gap(b))[0]
}

export function buildReviewRow(t: TrialRecord, history: ReviewHistory, now: number): ReviewRow {
  const r = t.review!
  const start = t.createdAt, measured = r.measuredAt ?? r.dueAt
  const end = Math.min(now, Math.max(measured, start + (t.context?.durationMin ?? 180) * MIN))
  const bg = between(history.bg, start - 15 * MIN, Math.min(now, end + MATCH_MS))
  const points: ReviewRow['points'] = []
  const invalid: string[] = [], caveats: string[] = []
  const add = (time: number, value: number) => {
    if (time > now || time <= start || time > (t.prediction.at(-1)?.t ?? 0) || time < (t.prediction[0]?.t ?? 0)) return
    const predicted = predictedAt(t.prediction, time)
    if (!Number.isFinite(predicted) || !Number.isFinite(value) || points.some(p => p.time === time)) return
    const minutes = (time - start) / MIN
    points.push({ time, value, minutes, predicted, end: !!t.context && t.form.units > 0 && Math.abs(minutes - t.context.durationMin) <= 5 })
  }
  if (r.actualBg !== undefined) {
    add(measured, r.actualBg)
    if (!points.length || Math.abs(measured - r.dueAt) > MATCH_MS) invalid.push('没有对应时刻的原预测')
    if (r.bgId && !bg.some(b => b.id === r.bgId && b.value === r.actualBg && b.time === measured)) {
      invalid.push('复盘读数已修改或删除')
    }
  }
  for (const target of reviewTimes(t, now)) {
    const hits = matchingReadings(t, bg, now, target)
    if (hits.length === 1) add(hits[0]!.time, hits[0]!.value)
  }
  points.sort((a,b) => a.time - b.time)
  const until = Math.min(now, Math.max(measured, points.at(-1)?.time ?? 0))
  const doses = between(history.doses, start, until)
  const meals = between(history.meals, start - 270 * MIN, until)
  const exercises = between(history.exercises, start - 18 * 60 * MIN, Math.max(until, Math.min(now, start + 60 * MIN)))
  const f = t.form
  if (r.interfered || r.change) invalid.push(r.change === 'meal' ? '实际饮食有变化' : r.change === 'dose' ? '实际打针有变化' : '已标记有干扰')
  if (t.doseId && !doses.some(d => d.id === t.doseId && d.time === start && d.insulinId === f.insulinId && d.units === f.units)) invalid.push('原打针记录已修改或删除')
  if (t.mealId && !meals.some(m => m.id === t.mealId && m.time === start + f.mealOffsetMin * MIN
    && m.totalCarbs === f.carbs && m.absorptionMin === f.absorptionMin)) invalid.push('原饮食记录已修改或删除')
  if (t.bgId && !bg.some(b => b.id === t.bgId && b.time <= start && b.value === f.bg && b.trend === f.trend)) invalid.push('起始血糖已修改或删除')
  const ex = f.exercise
  if (t.exerciseId && !exercises.some(e => ex && e.id === t.exerciseId && e.time === start + ex.offsetMin * MIN
    && e.kind === ex.kind && e.durationMin === ex.durationMin)) invalid.push('原运动已修改或删除')
  // 主点之后的下一餐等变化只影响后面的补记点。药效期内的低血糖始终单独检查。
  let changedAt = Infinity
  function markChange(event: { time: number } | undefined, reason: string) {
    if (!event) return
    changedAt = Math.min(changedAt, event.time)
    if (event.time <= measured) invalid.push(reason)
  }
  markChange(doses.find(d => d.id !== t.doseId && d.units > 0 && INSULINS[d.insulinId]?.role === 'bolus'), '期间又打了短效')
  const habit = t.context?.basalHabit
  const taken = new Set<number>()
  /** 种类、剂量和习惯一样，又对得上一个还没用过的习惯时间 */
  function fitsHabit(d: DoseRecord) {
    if (!habit || d.insulinId !== habit.insulinId || d.units !== habit.unitsPerDose) return false
    const slot = habitTime(d.time, habit.times)
    if (slot === undefined || taken.has(slot)) return false
    taken.add(slot)
    return true
  }
  const isBasal = (d: DoseRecord) => INSULINS[d.insulinId]?.role === 'basal' && d.units > 0
  // 试算前刚打过的那针先占用它的习惯时间，试算后再打一针才看得出是重复的
  between(history.doses, start - (2 * BASAL_MATCH_MIN + 1) * MIN, start - 1).filter(isBasal).forEach(fitsHabit)
  markChange(doses.find(d => isBasal(d) && !fitsHabit(d)), '期间长效记录与习惯不符')
  markChange(meals.find(m => m.id !== t.mealId && m.totalCarbs > 0 && m.time >= start), '期间有额外进食')
  markChange(exercises.find(e => e.id !== t.exerciseId && e.time + e.durationMin * MIN > start && e.time <= until), '期间有额外运动')
  if (changedAt > measured && changedAt <= until) {
    const firstAffected = points.findIndex(p => p.time >= changedAt)
    if (firstAffected !== -1) points.splice(firstAffected)
  }
  if (t.context?.basalDismissedOn === localDateKey(start)) invalid.push('当天长效曾标记还没打')
  if (!t.context || !r.bgId || !t.bgId || !t.doseId || !(f.units > 0) || (f.carbs && !t.mealId)) caveats.push('缺少完整的用药或测量依据')
  if (t.context) {
    const prior = between(history.doses, start - 72 * 60 * MIN, start - 1)
    const iob = bolusIob(prior, resolveCatalog(t.context.curveOverrides), start)
    if (Math.max(iob, t.context.iob) > 0.05) caveats.push('还有上一针的作用')
  }
  if (f.trend !== 'flat') caveats.push('起始血糖在变化')
  if (t.context?.priorMeal || f.absorptionMin > 180 || meals.some(m => m.time < start && m.time + m.absorptionMin * MIN > start)) caveats.push('食物仍可能在吸收')
  if (t.context?.recentExercise || ex || exercises.some(e => e.time < start && e.time + (e.durationMin + 15 * 60) * MIN >= start)) caveats.push('运动可能影响结果')
  const firstLowAt = firstLow(t, history, now)
  return { trial: t, points, reasons: invalid.length ? invalid : caveats, low: firstLowAt !== undefined, firstLowAt,
    quality: invalid.length ? 'excluded' : caveats.length ? 'standard' : 'strong' }
}

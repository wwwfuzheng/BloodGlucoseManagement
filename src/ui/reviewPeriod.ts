import type { BgReading, Profile, TrialRecord } from '../data/schema'
import { INSULINS } from '../engine/insulins'
import { between, riskWindowEnd } from './reviewEvidence'
import type { ReviewWindow } from './reviewInsights'

// 仅用来描述实测和原预测之间的差距。避免 8.3 − 6.3 的浮点误差越过边界。
export const DEVIATION_LIMIT = 2 + 1e-12

/** 含今天。上期是紧挨着本期的前 N 个本地日。 */
export function reviewDates(now: number, days: ReviewWindow) {
  const first = new Date(now)
  first.setHours(0, 0, 0, 0)
  const start = first.setDate(first.getDate() - days + 1)
  const previousStart = first.setDate(first.getDate() - days)
  return { start, previousStart }
}

export function hasMealOrBolus({ form }: TrialRecord) {
  return INSULINS[form.insulinId]?.role === 'bolus' && (form.units > 0 || (form.carbs ?? 0) > 0)
}

/** 试算按版本和针型计数。手记低血糖单独检查，不要求有一条对应的复盘。 */
export function periodFacts(trials: TrialRecord[], bg: BgReading[], profile: Profile, hypo: number, now: number, days: ReviewWindow) {
  const { start, previousStart } = reviewDates(now, days)
  const active = trials.filter(t => t.createdAt >= start && t.createdAt <= now
    && t.paramVersionId === profile.currentParamVersionId && t.form.insulinId === profile.bolusInsulinId
    && hasMealOrBolus(t))
  const lowTimes = new Set<number>()
  let lastLowAt: number | undefined
  let previousLow = false
  function noteLow(b: BgReading) {
    if (b.time < start) previousLow = true
    else {
      lowTimes.add(b.time)
      lastLowAt = Math.max(lastLowAt ?? b.time, b.time)
    }
  }
  for (const b of bg) {
    if (b.time >= previousStart && b.time <= now && b.value < hypo) noteLow(b)
  }
  // 降低设置中的低血糖线，也不能抹去当时已出现的风险。按实测时间去重。
  for (const t of trials) {
    if (t.createdAt > now || t.targets.hypo <= hypo || !hasMealOrBolus(t)) continue
    const end = riskWindowEnd(t, now)
    if (end < previousStart) continue
    for (const b of between(bg, Math.max(previousStart, t.createdAt), end)) {
      if (b.value < t.targets.hypo) noteLow(b)
    }
  }
  return { trials: active.length, lowCount: lowTimes.size, lastLowAt, previousLow }
}

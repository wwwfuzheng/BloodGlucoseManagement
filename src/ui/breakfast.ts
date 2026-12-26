import type { ParamVersion, Profile, TrialRecord } from '../data/schema'
import { checkParams } from '../engine/bounds'
import {
  adviseBreakfastIcr, BREAKFAST_RULES, distinctDays, ratiosToAvoid, researchStart,
  type BreakfastAdvice, type BreakfastInput, type BreakfastSample, type PastBreakfast,
} from '../engine/breakfastIcr'
import { ABSORPTION, absorbedFraction } from '../engine/carbs'
import { iobFraction, resolveCatalog } from '../engine/insulinCurve'
import { INSULINS } from '../engine/insulins'
import { isBreakfastTime } from '../engine/params'
import type { Params, Targets } from '../engine/types'
import { candidateKey } from './candidate'
import { mealSample, reviewedMeal, type MealSample } from './dailyTrends'
import { between, firstLow, MATCH_MS, type ReviewHistory, type ReviewRow } from './reviewEvidence'
import { periodFacts, reviewDates } from './reviewPeriod'

const MIN = 60_000
/** 回头核对最多看早餐后多久的实测 */
const LOOK_BACK_MS = 6 * 60 * MIN

export interface BreakfastReport {
  advice: BreakfastAdvice
  /** 窗口内现用系数、现用针型的早餐复盘次数 */
  total: number
  /** 其中能比较的次数，和它们有几个日期 */
  usable: number; days: number
  /** 能比较的早餐平均「实测 − 预测」，没扣掉三餐共有的部分 */
  meanError: number
  /** 没用上的主要原因，最多 2 条，按次数从多到少 */
  reasons: string[]
}

interface ReportInput {
  rows: ReviewRow[]; trials: TrialRecord[]; history: ReviewHistory; versions: ParamVersion[]
  profile: Profile; params: Params; targets: Targets; now: number
}

const isBolus = (id: TrialRecord['form']['insulinId']) => INSULINS[id]?.role === 'bolus'

/** 早餐时间吃的碳水，不含快糖（快糖不按早餐系数算） */
function isBreakfast({ createdAt, form }: TrialRecord): boolean {
  return isBolus(form.insulinId) && (form.carbs ?? 0) > 0 && form.absorptionMin > ABSORPTION.veryFast
    && isBreakfastTime(createdAt + form.mealOffsetMin * MIN)
}

/** 是不是近几个本地日（含今天）里的试算 */
function inLastDays(now: number, days: number) {
  const { start } = reviewDates(now, days)
  return (t: TrialRecord) => t.createdAt >= start && t.createdAt <= now
}

/** 打了短效的早餐，不管哪个系数版本、哪种短效、有没有复盘 */
function dosedBreakfasts({ trials, now }: ReportInput, days: number): TrialRecord[] {
  const recent = inLastDays(now, days)
  return trials.filter(t => recent(t) && isBreakfast(t) && t.form.units > 0)
}

function reviewedIn({ rows, now }: ReportInput, days: number): ReviewRow[] {
  const recent = inLastDays(now, days)
  return rows.filter(r => recent(r.trial))
}

type Compared = { trial: TrialRecord; sample: MealSample }

/** 能和预计比较的复盘，按试算 id 取，低血糖的除外。每次试算、每次实测各只用一次，和三餐复盘趋势一样 */
function comparable(rows: ReviewRow[], sampleOf: (row: ReviewRow) => MealSample | undefined): Map<string, Compared> {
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

const absorbedAt = ({ form }: TrialRecord, minutes: number) =>
  absorbedFraction(minutes - form.mealOffsetMin, form.absorptionMin)

/** 推算用的早餐样本。核对时还没吸收到九成的不能用 */
function breakfastSample({ trial, sample }: Compared): BreakfastSample | undefined {
  const absorbed = absorbedAt(trial, sample.minutes)
  if (absorbed < BREAKFAST_RULES.minAbsorbed) return
  return { date: sample.date, carbs: trial.form.carbs!, absorbed, error: sample.error }
}

/** 这次早餐复盘为什么没用上。记录本身有问题时，用复盘给出的原因 */
function unusedReasons({ trial, quality, reasons, low }: ReviewRow, profile: Profile): string[] {
  if (quality !== 'strong') return reasons
  const review = trial.review!
  const minutes = ((review.measuredAt ?? review.dueAt) - trial.createdAt) / MIN
  const out: string[] = []
  if (low) out.push('出现过低血糖')
  if (trial.context?.contextKey !== candidateKey(profile)) out.push('中间改过用药或目标设置')
  if (Math.abs(minutes - profile.reviewDelayMin) * MIN > MATCH_MS) out.push('核对时间和设置的不一样')
  else if (absorbedAt(trial, minutes) < BREAKFAST_RULES.minAbsorbed) out.push('核对得太早，吃的东西还没吸收完')
  return out
}

function mostFrequent(items: string[], limit: number): string[] {
  const count = new Map<string, number>()
  for (const item of items) count.set(item, (count.get(item) ?? 0) + 1)
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([item]) => item)
}

/**
 * 一次早餐之后、下一餐或下一针之前（含那一刻）的手记，和到那时短效已经起了多少作用。
 * 低于安全下限的不受下一餐影响：多半是先补了糖再测，只有又打了短效才不算这一餐的。
 */
function lookBack(t: TrialRecord, icr: number, a: ReportInput): BreakfastInput['replays'][number] {
  const { form, createdAt } = t
  const after = createdAt + 1, limit = Math.min(a.now, createdAt + LOOK_BACK_MS)
  const nextDose = between(a.history.doses, after, limit).find(d => d.id !== t.doseId && d.units > 0 && isBolus(d.insulinId))
  const nextMeal = between(a.history.meals, after, limit).find(m => m.id !== t.mealId && m.totalCarbs > 0)
  const { model } = resolveCatalog(t.context?.curveOverrides ?? a.profile.curveOverrides)[form.insulinId]
  return {
    icr, carbs: form.carbs!,
    readings: between(a.history.bg, after, nextDose?.time ?? limit)
      .filter(b => !nextMeal || b.time <= nextMeal.time || b.value < a.targets.safeLow)
      .map(b => ({ value: b.value, acted: 1 - iobFraction(model, (b.time - createdAt) / MIN) })),
  }
}

/** 现用系数、现用针型的早餐复盘：能比较的拿去推算，不能的记下原因 */
function sortBreakfasts(rows: ReviewRow[], compared: Map<string, Compared>, profile: Profile) {
  const reviewed = rows.filter(({ trial }) => isBreakfast(trial) && trial.review?.actualBg !== undefined
    && trial.paramVersionId === profile.currentParamVersionId && trial.form.insulinId === profile.bolusInsulinId)
  const usable: BreakfastSample[] = []
  const reasons: string[] = []
  // 同一次试算只算一次
  const once = new Map(reviewed.map(r => [r.trial.id, r]))
  for (const row of once.values()) {
    const found = compared.get(row.trial.id)
    const breakfast = found && breakfastSample(found)
    if (breakfast) usable.push(breakfast)
    else reasons.push(...unusedReasons(row, profile))
  }
  return { total: once.size, usable, reasons }
}

/** 试算当时的系数版本、针型、设置和核对时间，都用存下的值。mealSample 按这几样挑记录，要一致 */
const setupOf = ({ paramVersionId, form, context, review, createdAt }: TrialRecord): string =>
  JSON.stringify([paramVersionId, form.insulinId, context?.contextKey, review!.dueAt - createdAt])

/**
 * 近 60 天能比较的早餐。每次只和自己当时的预测比，不看现在的版本和设置，免得换个版本就忘了打多过。
 * compared 是现在的版本和设置下能比较的，用来标出推算用的那几次。
 */
function pastBreakfasts(a: ReportInput, compared: Map<string, Compared>, usedIcr: (t: TrialRecord) => number): PastBreakfast[] {
  const inWindow = inLastDays(a.now, BREAKFAST_RULES.days)
  const rows = reviewedIn(a, BREAKFAST_RULES.pastDays).filter(r => isBreakfast(r.trial))
  return [...comparable(rows, row => reviewedMeal(row, a.now)).values()].flatMap(found => {
    const breakfast = breakfastSample(found)
    if (!breakfast) return []
    const { trial } = found
    return [{
      ...breakfast, icr: usedIcr(trial), time: trial.createdAt, setup: setupOf(trial),
      recent: trial.paramVersionId === a.profile.currentParamVersionId && inWindow(trial), current: compared.has(trial.id),
    }]
  })
}

/** 这次早餐后，药效期间有没有低血糖。低血糖线取当时和现在较高的一条 */
function wentLow(t: TrialRecord, { history, targets, now }: ReportInput): boolean {
  const hypo = Math.max(t.targets.hypo, targets.hypo)
  return firstLow({ ...t, targets: { ...t.targets, hypo } }, history, now) !== undefined
}

/** 早餐系数的推荐，和它用了多少记录。动态血糖仪的读数不在 ReviewHistory 里，不会混进来 */
export function breakfastReport(a: ReportInput): BreakfastReport {
  const { profile, now } = a
  const rows = reviewedIn(a, BREAKFAST_RULES.days)
  const compared = comparable(rows, row => mealSample(row, profile, now))
  const { total, usable, reasons } = sortBreakfasts(rows, compared, profile)

  const versions = new Map(a.versions.map(v => [v.id, v]))
  /** 那次早餐真正用的系数；找不到那一版就按现在的算 */
  function usedIcr(t: TrialRecord) {
    const p = versions.get(t.paramVersionId) ?? a.params
    return p.icrBreakfast ?? p.icr
  }
  const dosed = dosedBreakfasts(a, BREAKFAST_RULES.days)
  const breakfastLows = dosed.filter(t => wentLow(t, a)).length
  const past = pastBreakfasts(a, compared, usedIcr)
  const facts = periodFacts(a.trials, a.history.bg, profile, a.targets.hypo, now, BREAKFAST_RULES.days)
  return {
    advice: adviseBreakfastIcr({
      params: a.params, safeLow: a.targets.safeLow, breakfasts: usable, recordedDays: distinctDays(past),
      peers: [...compared.values()].map(c => c.sample).filter(s => s.label !== '早餐'),
      replays: dosed.map(t => lookBack(t, usedIcr(t), a)),
      recentLow: breakfastLows > 0 || facts.lowCount > 0 || rows.some(r => r.low),
      breakfastLows,
      lowRatios: dosedBreakfasts(a, BREAKFAST_RULES.pastDays).filter(t => wentLow(t, a)).map(usedIcr),
      tooStrong: ratiosToAvoid(past, a.params.icrBreakfast ?? a.params.icr),
    }),
    total, usable: usable.length, days: distinctDays(usable),
    meanError: usable.length ? usable.reduce((sum, b) => sum + b.error, 0) / usable.length : 0,
    reasons: mostFrequent(reasons, 2),
  }
}

/** 照建议改完以后的系数，确认框显示的和保存的都是它。没有数、或者数超出能填的范围时没有。和全天一样就不单独设 */
export function breakfastChange(advice: BreakfastAdvice, p: Params): Params | undefined {
  if (!('value' in advice) || checkParams(p.icr, p.isf, advice.value)) return
  return { ...p, icrBreakfast: advice.value === p.icr ? undefined : advice.value }
}

const DAYS = `近 ${BREAKFAST_RULES.days} 天`

/** 四舍五入后是 0 时不写 */
function errorClause(meanError: number): string {
  const size = Math.abs(meanError).toFixed(1)
  return Number(size) > 0 ? `，实测平均比预计${meanError > 0 ? '高' : '低'}约 ${size}` : ''
}

const LIMITED = {
  step: '一次最多多打一成半，先改到这里，用几天再看。',
  total: '这是上限。还偏高请找医生，不要再改小。',
  safety: '看过去的早餐记录，再改小可能就打多了，先改到这里。',
} as const

const KEEP = {
  notHigh: '早餐实测没有高于预计，不用多打。',
  close: '早餐实测平均和预计接近。',
  unclear: '早餐平均偏高，但还看不准。先不改，再记几天。',
  shared: '午餐或晚餐平均也比预计高一些。去掉这部分，早餐多出来的不多，先不用单独改早餐。',
} as const

const WAIT = {
  recentLow: ['先不推荐多打', () => `${DAYS}出现过低血糖，请先和医生核对。`],
  few: ['记录还不够', days => `要有 ${BREAKFAST_RULES.minDays} 天能比较的早餐，现在有 ${days} 天。`],
  peers: ['还缺午餐或晚餐', () => `要有 ${BREAKFAST_RULES.minPeerDays} 天能比较的午餐或晚餐，才看得出是不是只有早餐偏高。`],
  risk: ['先不推荐多打', () => '看过去的早餐记录，再加量可能就打多了。请先和医生核对。'],
} as const satisfies Record<string, [title: string, line: (days: number) => string]>

/** 复盘时间太短、普通早餐到那时还不能比较时的提醒。这样每次早餐都用不上，要说明原因和怎么改 */
export function reviewTooEarly(reviewDelayMin: number): string | undefined {
  if (absorbedFraction(reviewDelayMin, ABSORPTION.medium) >= BREAKFAST_RULES.minAbsorbed) return
  return `复盘时间设的是 ${Math.round(reviewDelayMin / 6) / 10} 小时，早餐多半还没吸收完，没法比较。可以在设置里改成 2.5 小时或更久。`
}

export interface BreakfastText { title: string; lines: string[]; action?: string }

/** 范围两头一样时为空 */
const rangeClause = (low: number, high: number): string =>
  low < high ? `算下来约 ${low}–${high} 克/单位，取打得较少的一头。` : ''

/** 自己填的可能比推荐的上限还小，所以写实际多打了多少 */
function limitLine({ icr, icrBreakfast = icr }: Params): string {
  return `早餐比全天多打约 ${Math.round((icr / icrBreakfast - 1) * 100)}%，已经到推荐的上限。还偏高请找医生，不要再改小。`
}

/** 早餐系数卡片的文案。算出来的数超出能填的范围时没有，免得照着填却存不了 */
export function breakfastText({ advice, days, meanError }: BreakfastReport, p: Params): BreakfastText | undefined {
  if ('value' in advice && !breakfastChange(advice, p)) return
  const compared = `${DAYS}有 ${days} 天早餐能比较`
  switch (advice.kind) {
    case 'start': {
      const { value, low, high } = advice
      const lines = value > researchStart(p.icr)
        ? ['这是按研究推的，又按你已有的早餐记录少加了一点。先用这个数，用几天再看。']
        : [low < high ? `范围约 ${low}–${high} 克/单位，先从最保守的一头开始。` : '', '这是按研究推的，不是按你的记录算的。']
      return { title: `推荐先用 ${value}`, lines: lines.filter(Boolean), action: `设为 ${value}` }
    }
    case 'tighten': {
      const { value, low, high, limited } = advice
      return {
        title: `建议改成 ${value}`,
        lines: [
          `${compared}${errorClause(meanError)}。`,
          rangeClause(low, high),
          limited ? LIMITED[limited] : '',
        ].filter(Boolean),
        action: `改成 ${value}`,
      }
    }
    case 'loosen': {
      const { value, low, high } = advice, range = rangeClause(low, high)
      return {
        title: `建议改成 ${value}`,
        lines: [`${compared}${errorClause(meanError)}。`, range ? `早餐可能打多了，${range}` : '早餐可能打多了。'],
        action: `改成 ${value}`,
      }
    }
    case 'reset':
      return { title: '建议先改回和全天一样', lines: [`${DAYS}早餐后有 ${advice.lows} 次低血糖。`], action: '改回和全天一样' }
    case 'keep':
      if (advice.reason === 'atLimit') return { title: '已经到上限', lines: [limitLine(p)] }
      return { title: p.icrBreakfast === undefined ? '先不用设' : '先不用改', lines: [KEEP[advice.reason]] }
    case 'wait': {
      const [title, line] = WAIT[advice.reason]
      return { title, lines: [line(days)] }
    }
  }
}

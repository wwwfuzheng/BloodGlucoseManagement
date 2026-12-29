import type { DawnPoint, DawnRise, EpochMs, Trend } from './types'
import { TREND_RATE } from './momentum'

/**
 * 早上会升：合起来不到 minRise 不启用，最多按 maxRise 算。
 * arrowMin：趋势箭头管这么多分钟。箭头向上时这段不再加早上的升高；第一个时刻前这么多分钟起也算在会升的时段里。
 */
export const DAWN_RULES = { minRise: 1.1, maxRise: 4, arrowMin: 30 } as const

const MIN = 60000
const DAY = 86_400_000

/** 保留一位小数，往小取（加一点余量，免得浮点误差把 2.7 取成 2.6） */
export const floor1 = (x: number): number => Math.floor(x * 10 + 1e-9) / 10

export function minuteOfDay(t: EpochMs): number {
  const d = new Date(t)
  return d.getHours() * 60 + d.getMinutes()
}

/** 这个时刻起到测完为止还会升多少：第一个时刻前是全部，两个时刻之间按直线，最后一个时刻起是 0 */
export function dawnLeft(points: DawnPoint[], min: number): number {
  const i = points.findIndex(p => p.min > min)
  if (i === 0) return points[0]!.left
  if (i < 0) return 0
  const a = points[i - 1]!, b = points[i]!
  return a.left + (b.left - a.left) * (min - a.min) / (b.min - a.min)
}

/** a 在每个时刻还会升的都不比 b 少。两条都是折线，只看转折的时刻就够 */
export const dawnAtLeast = (a: DawnRise, b: DawnRise): boolean =>
  [...a.points, ...b.points].every(({ min }) => dawnLeft(a.points, min) >= dawnLeft(b.points, min) - 1e-9)

/** 本地日期的序号，用来数两个时刻隔了几天 */
export function localDay(t: EpochMs): number {
  const d = new Date(t)
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY
}

/** 返回「从 now 到 t 因为早上会升多升多少」。趋势向上时，前 30 分钟已经算在箭头里，不重复加 */
export function dawnRiseFn(dawn: DawnRise | undefined, now: EpochMs, trend: Trend): (t: EpochMs) => number {
  if (!dawn) return () => 0
  const total = dawn.points[0]!.left
  const day0 = localDay(now)
  // 从 now 那天 0 点起累计升了多少
  const risen = (t: EpochMs) => (localDay(t) - day0) * total + total - dawnLeft(dawn.points, minuteOfDay(t))
  const from = risen(TREND_RATE[trend] > 0 ? now + DAWN_RULES.arrowMin * MIN : now)
  return t => Math.max(0, risen(t) - from)
}

/** 是否在会升的时段里：第一个时刻前 30 分钟起，到最后一个时刻为止，而且那时还有得升 */
export function dawnActive(dawn: DawnRise, t: EpochMs): boolean {
  const min = minuteOfDay(t)
  return min >= dawn.points[0]!.min - DAWN_RULES.arrowMin && dawnLeft(dawn.points, min) > 0
}

/** 几点起就没得升了（从 0 点算的分钟） */
export const dawnEndMin = (points: DawnPoint[]): number => points.find(p => p.left === 0)!.min

/** 从 t 起，接下来到什么时候就没得升了（今天的已经过了就是明天的） */
export function dawnEnd(dawn: DawnRise, t: EpochMs): EpochMs {
  const min = dawnEndMin(dawn.points)
  const d = new Date(t)
  const on = (days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 0, min).getTime()
  return on(0) > t ? on(0) : on(1)
}

/** 整条按同一个比例缩放，往小取 */
export function scaleDawn(dawn: DawnRise, k: number): DawnRise {
  return { ...dawn, points: dawn.points.map(p => ({ min: p.min, left: floor1(p.left * k) })) }
}

/** 数据不合格时返回一句说明；合格返回 null */
export function checkDawn(dawn: DawnRise, icrBreakfast?: number): string | null {
  const { points } = dawn
  if (icrBreakfast !== undefined) return '「早上会升」和早餐碳水系数不能同时用'
  if (points.length < 2) return '「早上会升」至少要有两个时刻'
  for (let i = 0; i < points.length; i++) {
    const { min, left } = points[i]!
    const prev = points[i - 1]
    if (!Number.isInteger(min) || min < 0 || min > 1439 || (prev && min <= prev.min)) {
      return '「早上会升」的时刻要在一天之内，从早到晚'
    }
    if (!Number.isFinite(left) || (prev && left > prev.left)) return '「早上会升」的数值只能越来越小'
  }
  if (points[points.length - 1]!.left !== 0) return '「早上会升」最后一个数值应是 0'
  if (points[0]!.left > DAWN_RULES.maxRise) return `「早上会升」最多按 ${DAWN_RULES.maxRise.toFixed(1)} 算`
  return null
}

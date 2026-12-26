import type { Targets } from './types'

/** 设置里能填的合理范围（闭区间），超出就拒绝保存 */
export const BOUNDS = {
  hypo: [3.0, 4.5], safeLow: [3.9, 6.0], bandLow: [4.0, 12.0], bandHigh: [4.0, 12.0], high: [8.0, 15.0],
  icr: [2, 50], isf: [0.5, 10], maxBolus: [1, 50],
} as const

const within = (x: number, [lo, hi]: readonly [number, number]) => Number.isFinite(x) && x >= lo && x <= hi
const range1 = ([lo, hi]: readonly [number, number]) => `${lo.toFixed(1)}–${hi.toFixed(1)}`
const range = ([lo, hi]: readonly [number, number]) => `${lo}–${hi}`

/** ICR 2–50、ISF 0.5–10，早餐碳水系数可不填、范围同 ICR；合法返回 null，否则返回点名字段与范围的提示 */
export function checkParams(icr: number, isf: number, icrBreakfast?: number): string | null {
  if (!within(icr, BOUNDS.icr)) return `ICR 应在 ${range(BOUNDS.icr)} 之间`
  if (icrBreakfast !== undefined && !within(icrBreakfast, BOUNDS.icr)) return `早餐碳水系数应在 ${range(BOUNDS.icr)} 之间`
  if (!within(isf, BOUNDS.isf)) return `ISF 应在 ${range(BOUNDS.isf)} 之间`
  return null
}

export function checkMaxBolus(maxBolus: number): string | null {
  return within(maxBolus, BOUNDS.maxBolus) ? null : `单次短效上限应在 ${range(BOUNDS.maxBolus)} 之间`
}

/**
 * 目标值：先查各自的范围（低血糖线 3.0–4.5，安全下限 3.9–6.0 且不低于低血糖线，区间上下界 4.0–12.0，
 * 目标在区间内，高血糖线 8.0–15.0），再查原有的大小顺序。
 */
export function checkTargets(t: Targets): string | null {
  if (!within(t.hypo, BOUNDS.hypo)) return `低血糖线应在 ${range1(BOUNDS.hypo)} 之间`
  if (!within(t.safeLow, BOUNDS.safeLow)) return `安全下限应在 ${range1(BOUNDS.safeLow)} 之间`
  if (t.safeLow < t.hypo) return '安全下限不能低于低血糖线'
  if (!within(t.bandLow, BOUNDS.bandLow)) return `理想区间下界应在 ${range1(BOUNDS.bandLow)} 之间`
  if (!within(t.bandHigh, BOUNDS.bandHigh)) return `理想区间上界应在 ${range1(BOUNDS.bandHigh)} 之间`
  if (!(Number.isFinite(t.target) && t.target >= t.bandLow && t.target <= t.bandHigh)) {
    return `目标血糖应在理想区间内（${t.bandLow}–${t.bandHigh}）`
  }
  if (!within(t.high, BOUNDS.high)) return `高血糖线应在 ${range1(BOUNDS.high)} 之间`
  const ordered = t.hypo < t.safeLow && t.safeLow < t.bandLow && t.bandLow <= t.target
    && t.target <= t.bandHigh && t.bandHigh < t.high
  return ordered ? null : '目标值不合理'
}

/** 与按习惯估算的值相差超过 2 倍（任一方向）；没有估算值时为 false */
export function farFromEstimate(value: number, estimate: number | undefined): boolean {
  if (estimate === undefined || !(estimate > 0)) return false
  return value > 2 * estimate || value < estimate / 2
}

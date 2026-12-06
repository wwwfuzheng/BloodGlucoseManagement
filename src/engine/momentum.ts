import type { Trend } from './types'

/** CGM 趋势对应的每分钟变化率（mmol/L per min），spec §8.3 */
export const TREND_RATE: Record<Trend, number> = {
  upFast: 0.15,
  up: 0.08,
  flat: 0,
  down: -0.08,
  downFast: -0.15,
}

/**
 * 趋势动量在 m 分钟后的累计影响：
 * m≤0 为 0；0<m≤30 为 r·(m − m²/60)；m>30 恒为 r·15。
 */
export function momentumEffect(trend: Trend, minutesAhead: number): number {
  const r = TREND_RATE[trend]
  const m = minutesAhead
  if (m <= 0) return 0
  if (m > 30) return r * 15
  return r * (m - (m * m) / 60)
}

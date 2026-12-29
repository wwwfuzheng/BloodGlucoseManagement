import type { DawnRise, EpochMs } from './types'
import { distinctDays, groupBy } from './breakfastIcr'
import { DAWN_RULES, localDay, scaleDawn } from './dawn'

/**
 * 启用「早上会升」以后，从每天的早餐复盘看它是不是算多了。只会建议改小或停用，不会往上加
 * （docs/superpowers/specs/2026-12-27-dawn-rise-design.md 第 6 节）。
 * days：看近几天；minDays：要有几天能比较的早餐；minRise：预测里到核对那刻至少算了这么多，才看得出算多没有；
 * minChange：低的不到算进去的这个比例，就不改。
 */
export const DAWN_REVIEW = { days: 14, minDays: 3, minRise: 0.5, minChange: 0.05 } as const

const EPS = 1e-9

/** 一次能和预测比较的早餐。error：实测 − 预测；rise：预测里到核对那刻算了多少早上会升 */
export interface DawnSample { date: string; error: number; rise: number }
/** high = 偏高，不往上加；close = 和预计接近；wait 的 days = 现在有几天能比较的 */
export type DawnAdvice =
  | { kind: 'reduce'; dawn: DawnRise } | { kind: 'stop'; reason: 'low' | 'small' }
  | { kind: 'keep'; reason: 'high' | 'close' } | { kind: 'wait'; days: number }

type Compared = { date: string; error: number; rise?: number }
/** 误差合计，和它占算进去的多少。没启用时没有算进去的，低一点也是全部 */
function totals(rows: Compared[]): { error: number; share: number } {
  const error = rows.reduce((sum, r) => sum + r.error, 0), rise = rows.reduce((sum, r) => sum + (r.rise ?? 0), 0)
  return { error, share: rise > 0 ? error / rise : Math.sign(error) }
}

/** 打多了：满 3 天，误差合计比预计低，低的满 5%。建议改小、之前的测试还能不能用，都看这一个判断 */
function gaveTooMuch(rows: Compared[]): boolean {
  const { error, share } = totals(rows)
  return distinctDays(rows) >= DAWN_REVIEW.minDays && error < -EPS && share <= -DAWN_REVIEW.minChange + EPS
}

/**
 * 近 14 天的早餐说明该改小、停用还是不动。breakfastLows 是早餐后有过低血糖的次数，先于其他。
 * 低了多少全算在早上会升上，不分给碳水系数。
 */
export function adviseDawn({ dawn, samples, breakfastLows }: { dawn: DawnRise; samples: DawnSample[]; breakfastLows: number }): DawnAdvice {
  if (breakfastLows > 0) return { kind: 'stop', reason: 'low' }
  const days = distinctDays(samples)
  if (days < DAWN_REVIEW.minDays) return { kind: 'wait', days }
  const { share } = totals(samples)
  if (!gaveTooMuch(samples)) return { kind: 'keep', reason: share >= DAWN_REVIEW.minChange - EPS ? 'high' : 'close' }
  const less = scaleDawn(dawn, 1 + share)
  return less.points[0]!.left < DAWN_RULES.minRise - EPS ? { kind: 'stop', reason: 'small' } : { kind: 'reduce', dawn: less }
}

/**
 * 最近一次打多了是哪次早餐；那之前做的早上测试不能再用来启用或加大。
 * past 是能比较的早餐，rise 为 undefined = 那一版没启用；setup 一样的才放在一起看。
 * 每一次早餐都看到那天为止的 14 个本地日。之后没有新的早餐时，更早的偏高会先过期，卡片上才写打多了，
 * 所以还要看到下一次早餐那天，最后一次的看到 now；不传 now 就只看到那天。
 */
export function tooMuchAt(
  past: { date: string; time: EpochMs; error: number; rise?: number; setup: string }[], now?: EpochMs,
): EpochMs | undefined {
  let last: EpochMs | undefined
  for (const group of groupBy(past, b => b.setup).values()) {
    const rows = [...group].sort((a, b) => a.time - b.time)
    rows.forEach(({ time }, i) => {
      if (last !== undefined && time <= last) return
      const day = localDay(time), seenUntil = localDay(rows[i + 1]?.time ?? now ?? time)
      const until = Math.min(day, seenUntil - DAWN_REVIEW.days + 1)
      const upTo = rows.slice(0, i + 1)
      for (let from = day - DAWN_REVIEW.days + 1; from <= until; from++) {
        if (gaveTooMuch(upTo.filter(b => localDay(b.time) >= from))) last = time
      }
    })
  }
  return last
}

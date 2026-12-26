import type { Params } from './types'

/**
 * 早餐系数推荐规则的限制。
 * days：看近几天；minDays / minDaysLoosen：改小 / 改大要有几天早餐；minPeerDays：改小时要有几天午餐或晚餐作比较；
 * minChange：差别不到这么多就不改；start：没有记录时的起点，比全天多打的倍数（研究里最小的一档）；
 * maxStep：一次最多多打的倍数；maxTotal：总共最多比全天多打的倍数；minAbsorbed：核对时至少吸收了多少才能比较；
 * lowDays：早餐后出现过低血糖的系数，多少天内不再推荐。
 */
export const BREAKFAST_RULES = {
  days: 14, minDays: 5, minDaysLoosen: 3, minPeerDays: 3, minChange: 0.05,
  start: 1.15, maxStep: 1.15, maxTotal: 1.35, minAbsorbed: 0.9, lowDays: 60,
} as const

export interface BreakfastInput {
  params: Params
  safeLow: number
  /** 能比较的早餐。absorbed：核对时已吸收的比例；error：实测 − 预测 */
  breakfasts: { date: string; carbs: number; absorbed: number; error: number }[]
  /** 能比较的午餐、晚餐 */
  peers: { date: string; error: number }[]
  /** 回头核对用：窗口内的每次早餐，icr 是那次真正用的系数；acted：那条实测时短效已起作用的比例 */
  replays: { icr: number; carbs: number; readings: { value: number; acted: number }[] }[]
  recentLow: boolean
  /** 早餐后出现过低血糖的次数 */
  breakfastLows: number
  /** 近 60 天里早餐后出现过低血糖的那几次，当时真正用的系数（没单独设早餐系数时就是全天系数） */
  lowRatios: number[]
}

export type BreakfastAdvice =
  | { kind: 'start' | 'loosen'; value: number; low: number; high: number }
  | { kind: 'tighten'; value: number; low: number; high: number; limited?: 'step' | 'total' | 'safety' }
  | { kind: 'reset'; value: number; lows: number }
  | { kind: 'keep'; reason: 'notHigh' | 'close' | 'shared' | 'atLimit' }
  | { kind: 'wait'; reason: 'recentLow' | 'few' | 'peers' | 'risk' }

/** 只用来抵消浮点误差 */
const EPS = 1e-9
const round1 = (x: number): number => Math.round(x * 10) / 10
/** 保留一位小数时一律往大取（少打的方向） */
const up1 = (x: number): number => Math.ceil(x * 10 - EPS) / 10
const mean = (xs: number[]): number => xs.reduce((sum, x) => sum + x, 0) / xs.length
const distinctDays = (rows: { date: string }[]): number => new Set(rows.map(r => r.date)).size

/** 三餐都偏高的部分，不算早餐的。午晚餐不满 3 天时当作没有；偏低时不反过来加给早餐 */
function sharedError(peers: BreakfastInput['peers']): number {
  return distinctDays(peers) >= BREAKFAST_RULES.minPeerDays ? Math.max(0, mean(peers.map(p => p.error))) : 0
}

/** 差别到了 5%，值得改小 */
const worthCut = (v: number, cur: number): boolean => v <= cur * (1 - BREAKFAST_RULES.minChange) + EPS

interface Estimate {
  /** 每克碳水平均比预计多升了多少（多为正） */
  diff: number
  /** 平均值对应的系数 */
  mid: number
  /** 平均值减一个标准误差，是打得较少的一头；low 是另一头 */
  high: number; low: number
}

/** own 只看早餐自己，用来判断打没打多；net 先扣掉三餐都高的部分，用来判断要不要多打 */
interface Estimates { own: Estimate; net: Estimate }

/** 按实测折算早餐系数：每克多升的部分加到现用的「每克升多少」上，再换算回系数。shared 是要先扣掉的三餐共有误差 */
function estimate(a: BreakfastInput, cur: number, shared: number): Estimate {
  const { isf } = a.params
  const perGram = a.breakfasts.map(b => (b.error - shared) / (b.carbs * b.absorbed))
  const diff = mean(perGram)
  const variance = perGram.reduce((sum, x) => sum + (x - diff) ** 2, 0) / (perGram.length - 1)
  const error = Math.sqrt(variance / perGram.length)
  const icrWith = (extra: number) => {
    const rise = isf / cur + extra
    return rise > 0 ? isf / rise : Infinity
  }
  return { diff, mid: up1(icrWith(diff)), high: up1(icrWith(diff - error)), low: round1(icrWith(diff + error)) }
}

/**
 * 回头核对：换成系数 v 要多打的短效，套到过去每次早餐后的实测上，都不能低于安全下限。
 * 那次打得比 v 还多时按 0 算，不把实测往高里推；本来就低于安全下限的实测会直接挡住。
 */
function passesLookBack(a: BreakfastInput, v: number): boolean {
  return a.replays.every(r => {
    const extraUnits = r.carbs * Math.max(0, 1 / v - 1 / r.icr)
    return r.readings.every(b => b.value - a.params.isf * extraUnits * b.acted >= a.safeLow - EPS)
  })
}

/** 比全天小的建议都要通过：比出现过低血糖的系数大，也通过回头核对 */
const isSafe = (a: BreakfastInput, v: number): boolean => a.lowRatios.every(r => v > r + EPS) && passesLookBack(a, v)

/** 不值得改小时的说明。beforeShared 是没扣掉三餐共有误差时算出的系数：那时值得改，就说明是三餐都高 */
const keepClose = (beforeShared: number, cur: number): BreakfastAdvice =>
  ({ kind: 'keep', reason: worthCut(beforeShared, cur) ? 'shared' : 'close' })

function loosen(cur: number, icr: number, own: Estimate): BreakfastAdvice {
  const value = Math.min(icr, own.high)
  if (cur >= icr || value < cur * (1 + BREAKFAST_RULES.minChange) - EPS) return { kind: 'keep', reason: 'notHigh' }
  return { kind: 'loosen', value, low: Math.min(own.low, value), high: value }
}

/** 自己的记录还不够时，按研究里最小的一档给起点。满 3 天早餐时，起点不能比他自己的平均还小 */
function start(a: BreakfastInput, est?: Estimates): BreakfastAdvice {
  const { icr } = a.params
  const value = Math.max(up1(icr / BREAKFAST_RULES.start), est?.net.mid ?? 0)
  if (est && !worthCut(value, icr)) return keepClose(est.own.mid, icr)
  if (!isSafe(a, value)) return { kind: 'wait', reason: 'risk' }
  return { kind: 'start', value, low: round1(icr / BREAKFAST_RULES.maxTotal), high: value }
}

function tighten(a: BreakfastInput, cur: number, { own, net }: Estimates): BreakfastAdvice {
  if (!worthCut(net.high, cur)) return keepClose(own.high, cur)
  const step = up1(cur / BREAKFAST_RULES.maxStep), total = up1(a.params.icr / BREAKFAST_RULES.maxTotal)
  let value = Math.max(net.high, step, total)
  if (!worthCut(value, cur)) return { kind: 'keep', reason: 'atLimit' }
  let limited: 'step' | 'total' | 'safety' | undefined = value === net.high ? undefined : total >= step ? 'total' : 'step'
  while (!isSafe(a, value)) {
    value = round1(value + 0.1)
    limited = 'safety'
    if (!worthCut(value, cur)) return { kind: 'wait', reason: 'risk' }
  }
  return { kind: 'tighten', value, low: net.low, high: net.high, ...(limited && { limited }) }
}

/**
 * 按近期早餐的「实测 − 预测」推算早餐系数。多打要的证据多、每次改得少；少打要的证据少、一次改到位。
 * 判断顺序就是优先级：早餐后低血糖 → 偏低 → 近期低血糖 → 天数不够 → 偏高。
 */
export function adviseBreakfastIcr(a: BreakfastInput): BreakfastAdvice {
  const { icr, icrBreakfast } = a.params
  const cur = icrBreakfast ?? icr
  if (a.breakfastLows > 0 && cur < icr) return { kind: 'reset', value: icr, lows: a.breakfastLows }

  const days = distinctDays(a.breakfasts)
  const est: Estimates | undefined = days >= BREAKFAST_RULES.minDaysLoosen
    ? { own: estimate(a, cur, 0), net: estimate(a, cur, sharedError(a.peers)) } : undefined
  if (est && est.own.diff < 0) return loosen(cur, icr, est.own)
  if (a.recentLow) return { kind: 'wait', reason: 'recentLow' }

  const enoughPeers = distinctDays(a.peers) >= BREAKFAST_RULES.minPeerDays
  if (est && days >= BREAKFAST_RULES.minDays && enoughPeers) return tighten(a, cur, est)
  if (icrBreakfast === undefined) return start(a, est)
  return { kind: 'wait', reason: days < BREAKFAST_RULES.minDays ? 'few' : 'peers' }
}

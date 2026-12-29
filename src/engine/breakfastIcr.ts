import type { EpochMs, Params } from './types'

/**
 * 早餐系数推荐规则的限制。
 * days：看近几天；minDays / minDaysLoosen：改小 / 改大要有几天早餐；minPeerDays：改小时要有几天午餐或晚餐作比较；
 * minChange：差别不到这么多就不改；start：没有早餐记录时的起点，比全天多打的倍数（研究里最小的一档）；
 * maxStep：一次最多多打的倍数；maxTotal：总共最多比全天多打的倍数；minAbsorbed：核对时至少吸收了多少才能比较；
 * pastDays：早餐后出现过低血糖、或者打多了的系数，多少天内不再推荐；有没有早餐记录也看这么多天。
 */
export const BREAKFAST_RULES = {
  days: 14, minDays: 5, minDaysLoosen: 3, minPeerDays: 3, minChange: 0.05,
  start: 1.15, maxStep: 1.15, maxTotal: 1.35, minAbsorbed: 0.9, pastDays: 60,
} as const

/** 一次能和预测比较的早餐。absorbed：核对时已吸收的比例；error：实测 − 预测 */
export interface BreakfastSample { date: string; carbs: number; absorbed: number; error: number }

export interface BreakfastInput {
  params: Params
  safeLow: number
  /** 现用系数下能比较的早餐 */
  breakfasts: BreakfastSample[]
  /** 近 60 天里有几天早餐能比较，不分系数版本、设置和针型 */
  recordedDays: number
  /** 能比较的午餐、晚餐 */
  peers: { date: string; error: number }[]
  /** 回头核对用：窗口内的每次早餐，icr 是那次真正用的系数；acted：那条实测时短效已起作用的比例 */
  replays: { icr: number; carbs: number; readings: { value: number; acted: number }[] }[]
  recentLow: boolean
  /** 近 14 天测出过早上不吃不打也会升 */
  dawnRising: boolean
  /** 早餐后出现过低血糖的次数 */
  breakfastLows: number
  /** 近 60 天里早餐后出现过低血糖的那几次，当时真正用的系数（没单独设早餐系数时就是全天系数） */
  lowRatios: number[]
  /** 打多过、还要避开的系数，见 ratiosToAvoid */
  tooStrong: number[]
}

export type BreakfastAdvice =
  | { kind: 'start' | 'loosen'; value: number; low: number; high: number }
  | { kind: 'tighten'; value: number; low: number; high: number; limited?: 'step' | 'total' | 'safety' }
  | { kind: 'reset'; value: number; lows: number }
  | { kind: 'keep'; reason: 'notHigh' | 'close' | 'shared' | 'unclear' | 'atLimit' }
  | { kind: 'wait'; reason: 'recentLow' | 'dawn' | 'few' | 'peers' | 'risk' }

/** 只用来抵消浮点误差 */
const EPS = 1e-9
const round1 = (x: number): number => Math.round(x * 10) / 10
/** 保留一位小数时一律往大取（少打的方向） */
const up1 = (x: number): number => Math.ceil(x * 10 - EPS) / 10
const sum = (xs: number[]): number => xs.reduce((total, x) => total + x, 0)
const mean = (xs: number[]): number => sum(xs) / xs.length
export const distinctDays = (rows: { date: string }[]): number => new Set(rows.map(r => r.date)).size

/** 打多了：满 3 天，误差合计低于预计。建议少打和避开打多过的系数都用这一个判断，不然刚说打多了又会推荐多打 */
const gaveTooMuch = (rows: { date: string; error: number }[]): boolean =>
  distinctDays(rows) >= BREAKFAST_RULES.minDaysLoosen && sum(rows.map(r => r.error)) < 0

/**
 * 用过的早餐。icr 是那次真正用的系数，time 是试算的时刻，setup 是当时的设置（一样的才会放在一起推算）；
 * recent：现用版本近 14 天里的；current：现在推算用的就有这一次（recent 里设置也和现在一样的）。
 */
export interface PastBreakfast extends BreakfastSample {
  icr: number; time: EpochMs; setup: string; recent: boolean; current: boolean
}

export function groupBy<T, K>(rows: T[], keyOf: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>()
  for (const row of rows) {
    const key = keyOf(row), group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return groups
}

/** 最后一次为止的 14 个本地日（含），新的在前 */
function lastDaysOfUse(group: PastBreakfast[]): PastBreakfast[] {
  const sorted = [...group].sort((a, b) => b.time - a.time)
  const from = new Date(sorted[0]!.time)
  from.setHours(0, 0, 0, 0)
  from.setDate(from.getDate() - BREAKFAST_RULES.days + 1)
  return sorted.filter(b => b.time >= from.getTime())
}

/** 从最后一次往前，有没有哪一段是打多了 */
const endedTooStrong = (group: PastBreakfast[]): boolean =>
  lastDaysOfUse(group).some((_, i, rows) => gaveTooMuch(rows.slice(0, i + 1)))

/**
 * 最近一次用时打多了的系数。建议「少打」或「不用多打」时依据的，总是那个系数最近的一段记录，
 * 所以从最后一次往前的每一段都要看；不能用总平均，早先的偏高会把最近的偏低抵消掉。
 * 那些建议只用设置相同的记录，所以每种设置还要单独看一遍，免得夹在中间的其他记录把偏低抵消掉。
 */
export function tooStrongRatios(past: PastBreakfast[]): number[] {
  return [...groupBy(past, b => b.icr)]
    .filter(([, rows]) => [rows, ...groupBy(rows, b => b.setup).values()].some(endedTooStrong))
    .map(([icr]) => icr)
}

/** 现在推算用的早餐，有没有 3 天比其他记录都新 */
function currentIsNewest(past: PastBreakfast[]): boolean {
  const latestOther = past.reduce((latest, b) => b.current ? latest : Math.max(latest, b.time), -Infinity)
  return distinctDays(past.filter(b => b.time > latestOther)) >= BREAKFAST_RULES.minDaysLoosen
}

/**
 * 换成现用版本近 14 天里的另一组设置，会不会说打多了。
 * 3 小时偏高和 4 小时偏低可能都是真的，所以现在的记录再新也不能推翻它。旧版本切不回去，不用看。
 */
function lowInOtherSetup(past: PastBreakfast[]): boolean {
  return [...groupBy(past.filter(b => b.recent && !b.current), b => b.setup).values()].some(gaveTooMuch)
}

/**
 * 打多过、还要避开的系数。比现用系数 cur 小的一直算；现用的和更大的，要现在的记录更新、
 * 而且现用版本的另一组设置没说打多了，才能推翻。换了设置又换回来时，现在的记录可能比打多的那几次还旧。
 */
export function ratiosToAvoid(past: PastBreakfast[], cur: number): number[] {
  const overruled = currentIsNewest(past) && !lowInOtherSetup(past)
  return tooStrongRatios(past).filter(icr => icr < cur || !overruled)
}

/** 三餐都偏高的部分，不算早餐的。午晚餐不满 3 天时当作没有；偏低时不反过来加给早餐 */
function sharedError(peers: BreakfastInput['peers']): number {
  return distinctDays(peers) >= BREAKFAST_RULES.minPeerDays ? Math.max(0, mean(peers.map(p => p.error))) : 0
}

/** 差别到了 5%，值得改小 */
const worthCut = (v: number, cur: number): boolean => v <= cur * (1 - BREAKFAST_RULES.minChange) + EPS

interface Estimate {
  /** 平均值对应的系数 */
  mid: number
  /** 平均值减一个标准误差，是打得较少的一头；low 是另一头 */
  high: number; low: number
}

/** own 只看早餐自己，用来判断打没打多；net 先扣掉三餐都高的部分，用来判断要不要多打 */
interface Estimates { own: Estimate; net: Estimate }

/**
 * 按实测折算早餐系数：每克多升的部分加到现用的「每克升多少」上，再换算回系数。shared 是要先扣掉的三餐共有误差。
 * 每克多升多少是误差合计除以碳水合计。先折成每克再平均的话，吃得很少的一次会重好几倍，
 * 清晨本来就会升的血糖就被当成碳水的问题了。
 */
function estimate(a: BreakfastInput, cur: number, shared: number): Estimate {
  const { isf } = a.params, n = a.breakfasts.length
  const rows = a.breakfasts.map(b => ({ grams: b.carbs * b.absorbed, error: b.error - shared }))
  const grams = sum(rows.map(r => r.grams)), diff = sum(rows.map(r => r.error)) / grams
  const variance = sum(rows.map(r => (r.error - diff * r.grams) ** 2)) / (n - 1)
  const error = Math.sqrt(variance * n) / grams
  const icrWith = (extra: number) => {
    const rise = isf / cur + extra
    return rise > 0 ? isf / rise : Infinity
  }
  return { mid: up1(icrWith(diff)), high: up1(icrWith(diff - error)), low: round1(icrWith(diff + error)) }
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

const aboveAll = (v: number, ratios: number[]): boolean => ratios.every(r => v > r + EPS)

/** 比全天小的建议都要通过：比出现过低血糖的系数大，也通过回头核对 */
const isSafe = (a: BreakfastInput, v: number): boolean => aboveAll(v, a.lowRatios) && passesLookBack(a, v)

/** 显示范围的低端：从 value 往下每次 0.1，一路都能通过、又不小于 floor 的最小的数 */
function lowestFrom(value: number, floor: number, allowed: (v: number) => boolean): number {
  let low = value
  for (let v = round1(up1(value) - 0.1); v >= floor - EPS && allowed(v); v = round1(v - 0.1)) low = v
  return low
}

/**
 * 不值得改小时的说明，都看平均值，不看打得较少的一头：扣掉三餐共有的部分后平均仍然值得改，是还看不准；
 * 不扣时才值得改，是午晚餐也高；都不值得改，才是接近预计。
 */
function keepAsIs({ own, net }: Estimates, cur: number): BreakfastAdvice {
  return { kind: 'keep', reason: worthCut(net.mid, cur) ? 'unclear' : worthCut(own.mid, cur) ? 'shared' : 'close' }
}

function loosen(cur: number, icr: number, own: Estimate): BreakfastAdvice {
  const value = Math.min(icr, own.high)
  if (cur >= icr || value < cur * (1 + BREAKFAST_RULES.minChange) - EPS) return { kind: 'keep', reason: 'notHigh' }
  return { kind: 'loosen', value, low: Math.min(Math.max(own.low, up1(cur)), value), high: value }
}

/** 研究里最小的一档：没有早餐记录时先用这个数 */
export const researchStart = (icr: number): number => up1(icr / BREAKFAST_RULES.start)

/** 天数还不够给建议：先说早餐，再说午晚餐 */
const waitForDays = (a: BreakfastInput): BreakfastAdvice =>
  ({ kind: 'wait', reason: distinctDays(a.breakfasts) < BREAKFAST_RULES.minDays ? 'few' : 'peers' })

/**
 * 没有早餐记录时，按研究里最小的一档给起点。现在的设置下满 3 天早餐时，起点不能比他自己的平均还小；
 * 按平均给的不是研究的数，所以不显示研究的范围。打多过的、或者只是换了设置而以前有过记录的，都不给起点，
 * 要等他自己的新记录：不然刚说完「先不用设」，改一下体重又会按研究推荐多打。
 */
function start(a: BreakfastInput, est?: Estimates): BreakfastAdvice {
  const { icr } = a.params
  const research = researchStart(icr), value = Math.max(research, est?.net.mid ?? 0)
  if (est && !worthCut(value, icr)) return keepAsIs(est, icr)
  if (!isSafe(a, value)) return { kind: 'wait', reason: 'risk' }
  if (a.tooStrong.length || (!est && a.recordedDays >= BREAKFAST_RULES.minDaysLoosen)) return waitForDays(a)
  const low = value > research ? value : lowestFrom(value, icr / BREAKFAST_RULES.maxTotal, v => isSafe(a, v))
  return { kind: 'start', value, low, high: value }
}

function tighten(a: BreakfastInput, cur: number, est: Estimates): BreakfastAdvice {
  const { net } = est
  if (!worthCut(net.high, cur)) return keepAsIs(est, cur)
  const step = up1(cur / BREAKFAST_RULES.maxStep), total = up1(a.params.icr / BREAKFAST_RULES.maxTotal)
  let value = Math.max(net.high, step, total)
  if (!worthCut(value, cur)) return { kind: 'keep', reason: 'atLimit' }
  let limited: 'step' | 'total' | 'safety' | undefined = value === net.high ? undefined : total >= step ? 'total' : 'step'
  const allowed = (v: number) => isSafe(a, v) && aboveAll(v, a.tooStrong)
  while (!allowed(value)) {
    value = round1(value + 0.1)
    limited = 'safety'
    if (!worthCut(value, cur)) return { kind: 'wait', reason: 'risk' }
  }
  const low = lowestFrom(value, Math.max(net.low, step, total), allowed)
  return { kind: 'tighten', value, low, high: value, ...(limited && { limited }) }
}

/**
 * 按近期早餐的「实测 − 预测」推算早餐系数。多打要的证据多、每次改得少；少打要的证据少、一次改到位。
 * 判断顺序就是优先级：早餐后低血糖 → 偏低 → 近期低血糖 → 早上自己会升 → 天数不够 → 偏高。
 * 早上自己会升时，偏高不是碳水的问题，不推荐多打，起点也不给。
 */
export function adviseBreakfastIcr(a: BreakfastInput): BreakfastAdvice {
  const { icr, icrBreakfast } = a.params
  const cur = icrBreakfast ?? icr
  if (a.breakfastLows > 0 && cur < icr) return { kind: 'reset', value: icr, lows: a.breakfastLows }

  if (gaveTooMuch(a.breakfasts)) return loosen(cur, icr, estimate(a, cur, 0))
  if (a.recentLow) return { kind: 'wait', reason: 'recentLow' }
  if (a.dawnRising) return { kind: 'wait', reason: 'dawn' }

  const days = distinctDays(a.breakfasts)
  const est: Estimates | undefined = days >= BREAKFAST_RULES.minDaysLoosen
    ? { own: estimate(a, cur, 0), net: estimate(a, cur, sharedError(a.peers)) } : undefined
  const enoughPeers = distinctDays(a.peers) >= BREAKFAST_RULES.minPeerDays
  if (est && days >= BREAKFAST_RULES.minDays && enoughPeers) return tighten(a, cur, est)
  if (icrBreakfast === undefined) return start(a, est)
  return waitForDays(a)
}

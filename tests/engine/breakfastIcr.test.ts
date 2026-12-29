import { describe, expect, it } from 'vitest'
import { localDateKey } from '../../src/engine/time'
import {
  adviseBreakfastIcr, ratiosToAvoid, tooStrongRatios, type BreakfastAdvice, type BreakfastInput,
} from '../../src/engine/breakfastIcr'

const ICR = 12.5, ISF = 2.5, SAFE_LOW = 5
type Replay = BreakfastInput['replays'][number]

/** 每个误差一天；每次 45 克，已全部吸收 */
const breakfasts = (errs: number[], carbs = 45) =>
  errs.map((error, i) => ({ date: `2026-12-${10 + i}`, carbs, absorbed: 1, error }))
/** 每个 [碳水, 误差] 一天，已全部吸收 */
const uneven = (rows: [carbs: number, error: number][]) =>
  rows.map(([carbs, error], i) => ({ date: `2026-12-${10 + i}`, carbs, absorbed: 1, error }))
const peers = (days: number, error = 0) =>
  Array.from({ length: days }, (_, i) => ({ date: `2026-12-${10 + i}`, error }))
const replay = (value: number, icr: number, acted = 1): Replay => ({ icr, carbs: 45, readings: [{ value, acted }] })

const daysOf = (rows: { date: string }[]) => new Set(rows.map(r => r.date)).size

/** 没写 recordedDays 时，近 60 天里就只有这几次早餐 */
function advise(icrBreakfast: number | undefined, errs: number[], more: Partial<BreakfastInput> = {}): BreakfastAdvice {
  const rows = more.breakfasts ?? breakfasts(errs)
  return adviseBreakfastIcr({
    params: { icr: ICR, isf: ISF, icrBreakfast }, safeLow: SAFE_LOW, breakfasts: rows, recordedDays: daysOf(rows),
    peers: peers(3), replays: [], recentLow: false, dawnRising: false, breakfastLows: 0, lowRatios: [], tooStrong: [], ...more,
  })
}

const HIGH = [0.6, 1.4, 1, 1.2, 0.8], VERY_HIGH = [3, 3.4, 2.6, 3, 3], LOW = [-1, -0.6, -0.8]

describe('没设早餐系数', () => {
  it('没有记录时先给研究里最小的一档', () => {
    expect(advise(undefined, [], { peers: [] })).toEqual({ kind: 'start', value: 10.9, low: 9.3, high: 10.9 })
  })
  it('刚有过低血糖，起点也不给', () => {
    expect(advise(undefined, [], { peers: [], recentLow: true })).toEqual({ kind: 'wait', reason: 'recentLow' })
  })
  it('有 3 天早餐而且不高于预计，就不用设', () => {
    expect(advise(undefined, [-0.2, -0.4, 0])).toEqual({ kind: 'keep', reason: 'notHigh' })
  })
  it('起点要通过回头核对，通不过不给数，也不自己往上凑', () => {
    expect(advise(undefined, [], { replays: [replay(6, ICR)] })).toEqual({ kind: 'wait', reason: 'risk' })
  })
  it('有 3 天早餐但还不够 5 天时，起点不超过他自己的平均；按平均给的不显示研究的范围', () => {
    // 平均高 0.7：2.5 ÷ (2.5/12.5 + 0.7/45) = 11.6
    expect(advise(undefined, [0.5, 0.9, 0.6, 0.8])).toEqual({ kind: 'start', value: 11.6, low: 11.6, high: 11.6 })
    expect(advise(undefined, [0.5, 0.9, 0.7])).toMatchObject({ kind: 'start', value: 11.6 })
    expect(advise(undefined, [3, 2.8, 3.2, 3])).toEqual({ kind: 'start', value: 10.9, low: 9.3, high: 10.9 })
    expect(advise(undefined, [0.5, 0.9])).toMatchObject({ kind: 'start', value: 10.9 }) // 2 天还看不出平均
  })
  it('有 3 天早餐而且和预计接近，也不用设', () => {
    expect(advise(undefined, [0.1, 0, 0.1, 0])).toEqual({ kind: 'keep', reason: 'close' })
    expect(advise(undefined, [0.1, 0, 0.1, 0, 0], { peers: peers(2) })).toEqual({ kind: 'keep', reason: 'close' })
  })
  it('起点也先扣掉三餐都高的部分，扣完才变接近的写明是三餐都高', () => {
    expect(advise(undefined, [1.5, 1.7, 1.6, 1.6], { peers: peers(3, 0.9) })).toMatchObject({ kind: 'start', value: 11.6 })
    expect(advise(undefined, [1.5, 1.7, 1.6, 1.6], { peers: peers(3, 1.5) })).toEqual({ kind: 'keep', reason: 'shared' })
    expect(advise(undefined, [0.1, 0, 0.1, 0], { peers: peers(3, 1.5) })).toEqual({ kind: 'keep', reason: 'close' })
  })
  it('按自己的平均给的起点也要通过回头核对', () => {
    expect(advise(undefined, [0.5, 0.9, 0.6, 0.8], { replays: [replay(5.5, ICR)] })).toEqual({ kind: 'wait', reason: 'risk' })
  })
  it('记录够了就按自己的记录算，不再用研究的起点', () => {
    expect(advise(undefined, [0.6, 1, 1.4, 1, 1])).toEqual({ kind: 'tighten', value: 11.4, low: 11.1, high: 11.4 })
  })
})

describe('测出过早上会升', () => {
  const DAWN = { kind: 'wait', reason: 'dawn' }
  it('不再推荐多打，研究的起点也不给', () => {
    expect(advise(10.9, HIGH, { dawnRising: true })).toEqual(DAWN)
    expect(advise(undefined, HIGH, { dawnRising: true })).toEqual(DAWN)
    expect(advise(undefined, [], { peers: [], dawnRising: true })).toEqual(DAWN)
    expect(advise(undefined, [3, 3, 3], { dawnRising: true })).toEqual(DAWN)
  })
  it('少打和改回全天的建议照给，近期低血糖仍然先说', () => {
    for (const more of [{ breakfastLows: 1, recentLow: true }, { recentLow: true }]) {
      expect(advise(10.9, HIGH, { ...more, dawnRising: true })).toEqual(advise(10.9, HIGH, more))
    }
    expect(advise(10.9, LOW, { dawnRising: true })).toEqual(advise(10.9, LOW))
    expect(advise(10.9, LOW, { dawnRising: true }).kind).toBe('loosen')
    expect(advise(undefined, LOW, { dawnRising: true })).toEqual({ kind: 'keep', reason: 'notHigh' })
  })
})

describe('研究的起点只给没有早餐记录的人', () => {
  const FEW = { kind: 'wait', reason: 'few' }, STARTS = { kind: 'start', value: 10.9, low: 9.3, high: 10.9 }
  it('近 60 天有 3 天能比较的早餐，现在的设置下不满 3 天：等他自己的新记录', () => {
    for (const errs of [[], [1], [3, 3]]) {
      expect(advise(undefined, errs, { recordedDays: 3 })).toEqual(FEW)
      expect(advise(undefined, errs, { recordedDays: 40, peers: [] })).toEqual(FEW)
      expect(advise(undefined, errs, { recordedDays: 2 })).toEqual(STARTS)
    }
  })
  it('现在的设置下满 3 天：和以前一样按他自己的记录，以前有多少天都不影响', () => {
    for (const recordedDays of [3, 40]) {
      expect(advise(undefined, [0.5, 0.9, 0.6], { recordedDays })).toEqual({ kind: 'start', value: 11.7, low: 11.7, high: 11.7 })
      expect(advise(undefined, [3, 2.8, 3.2], { recordedDays })).toEqual(STARTS)
      expect(advise(undefined, [0.1, 0, 0.1], { recordedDays })).toEqual({ kind: 'keep', reason: 'close' })
    }
  })
  it('先说低血糖和风险', () => {
    expect(advise(undefined, [], { recordedDays: 3, recentLow: true })).toEqual({ kind: 'wait', reason: 'recentLow' })
    expect(advise(undefined, [], { recordedDays: 3, lowRatios: [10.9] })).toEqual({ kind: 'wait', reason: 'risk' })
  })
  it('设了早餐系数的不受影响', () => {
    expect(advise(10.9, HIGH, { recordedDays: 40 })).toEqual({ kind: 'tighten', value: 10.1, low: 9.8, high: 10.1 })
  })
})

describe('早餐偏高时改小', () => {
  it('取打得较少的一头', () => {
    expect(advise(10.9, HIGH)).toEqual({ kind: 'tighten', value: 10.1, low: 9.8, high: 10.1 })
  })
  it('没吸收完的部分不算，按已吸收的碳水折算', () => {
    const partly = breakfasts(HIGH).map(b => ({ ...b, absorbed: 0.9 }))
    expect(advise(10.9, [], { breakfasts: partly })).toEqual({ kind: 'tighten', value: 10, low: 9.7, high: 10 })
  })
  it('一次最多多打 15%', () => {
    expect(advise(10.9, VERY_HIGH)).toEqual({ kind: 'tighten', value: 9.5, low: 9.5, high: 9.5, limited: 'step' })
  })
  it('总共最多比全天多打 35%，到了就不再给', () => {
    expect(advise(9.9, VERY_HIGH)).toEqual({ kind: 'tighten', value: 9.3, low: 9.3, high: 9.3, limited: 'total' })
    expect(advise(9.3, VERY_HIGH)).toEqual({ kind: 'keep', reason: 'atLimit' })
  })
  it('要 5 个不同日期的早餐，同一天两次只算一天', () => {
    expect(advise(10.9, VERY_HIGH.slice(0, 4))).toEqual({ kind: 'wait', reason: 'few' })
    const sameDay = breakfasts(VERY_HIGH)
    sameDay[4]!.date = sameDay[3]!.date
    expect(advise(10.9, [], { breakfasts: sameDay })).toEqual({ kind: 'wait', reason: 'few' })
  })
  it('要 3 个不同日期的午餐或晚餐作比较，天数不够先说早餐', () => {
    expect(advise(10.9, VERY_HIGH, { peers: peers(2) })).toEqual({ kind: 'wait', reason: 'peers' })
    expect(advise(10.9, VERY_HIGH, { peers: [...peers(2), ...peers(2)] })).toEqual({ kind: 'wait', reason: 'peers' })
    expect(advise(10.9, VERY_HIGH.slice(0, 4), { peers: peers(2) })).toEqual({ kind: 'wait', reason: 'few' })
  })
  it('近期有低血糖不给', () => {
    expect(advise(10.9, VERY_HIGH, { recentLow: true })).toEqual({ kind: 'wait', reason: 'recentLow' })
  })
  it('三餐都高的部分不算早餐的，写明是三餐都高', () => {
    expect(advise(10.9, [1.2, 1, 1.4, 1.2, 1.2], { peers: peers(3, 1.2) })).toEqual({ kind: 'keep', reason: 'shared' })
  })
  it('早餐自己本来就接近预计时，不说成三餐都高', () => {
    expect(advise(10.9, [0.2, 0, 0.1, 0.2, 0], { peers: peers(3, 1.2) })).toEqual({ kind: 'keep', reason: 'close' })
  })
  it('平均到了 5%，扣掉午晚餐高的部分就不到：午晚餐只高一点也是这个原因', () => {
    expect(advise(undefined, [0.6, 0.6, 0.6, 0.6, 0.6], { peers: peers(3, 0.1) })).toEqual({ kind: 'keep', reason: 'shared' })
    expect(advise(10.9, [4, -3, 3.5, -2, 1], { peers: peers(3, 0.5) })).toEqual({ kind: 'keep', reason: 'shared' })
  })
  it('平均明显偏高、但每天差别大，取打得较少的一头不到 5%：说看不准，不说接近', () => {
    const UNCLEAR = { kind: 'keep', reason: 'unclear' }
    expect(advise(undefined, [5, 4, 0, 0, -1.5])).toEqual(UNCLEAR)
    expect(advise(10.9, [4, -3, 3.5, -2, 1])).toEqual(UNCLEAR)
    expect(advise(undefined, [5, 4, 0, 0, -1.5], { peers: peers(3, 0.5) })).toEqual(UNCLEAR) // 扣掉以后平均仍然偏高
  })
  it('午晚餐偏低时不反过来加到早餐上', () => {
    expect(advise(10.9, HIGH, { peers: peers(3, -2) })).toMatchObject({ kind: 'tighten', value: 10.1 })
  })
  it('忽高忽低、平均不到 5% 时不改', () => {
    expect(advise(10.9, [4, -3, 3, -2, 1])).toEqual({ kind: 'keep', reason: 'close' })
  })
})

describe('每次碳水多少不同', () => {
  const KEEP = (reason: string) => ({ kind: 'keep', reason })
  it('按碳水加权：吃得很少的几次偏高，盖不过平常吃的偏低', () => {
    // −8 + 3 = −5，共 256 克：2.5 ÷ (2.5/10.9 − 5/256) = 11.9
    expect(advise(10.9, [], { breakfasts: uneven([[60, -2], [60, -2], [60, -2], [60, -2], [8, 1.5], [8, 1.5]]) }))
      .toEqual({ kind: 'loosen', value: 12.5, low: 11.3, high: 12.5 })
    expect(advise(undefined, [], { breakfasts: uneven([[50, -0.3], [50, -0.3], [50, -0.3], [50, -0.3], [10, 1.5], [10, 1.5]]) }))
      .toEqual(KEEP('close'))
    expect(advise(10.9, [], { breakfasts: uneven([[45, 0.2], [45, 0.2], [45, 0.2], [15, 1.1], [15, 1.1]]) })).toEqual(KEEP('unclear'))
  })
  it('误差合计是高的，就不会说没有高于预计', () => {
    // 合计 2.5，共 140 克：2.5 ÷ (2.5/12.5 + 2.5/140) = 11.5
    expect(advise(undefined, [], { breakfasts: uneven([[20, -1.5], [60, 2], [60, 2]]) }))
      .toEqual({ kind: 'start', value: 11.5, low: 11.5, high: 11.5 })
  })
  it('标准误差也按碳水加权', () => {
    // 6.8 ÷ 210 克，标准误差 0.00226：2.5 ÷ (2.5/10.9 + 0.0283 ∓ 0.0023) = 9.79 和 9.62
    expect(advise(10.9, [], { breakfasts: uneven([[60, 2], [60, 1.6], [60, 1.8], [30, 0.5], [30, 0.9]]) }))
      .toEqual({ kind: 'tighten', value: 9.8, low: 9.6, high: 9.8 })
  })
})

describe('改小之前回头核对过去的早餐', () => {
  it('会低于安全下限时少改一点', () => {
    expect(advise(10.9, VERY_HIGH, { replays: [replay(6.2, 10.9)] }))
      .toEqual({ kind: 'tighten', value: 9.8, low: 9.8, high: 9.8, limited: 'safety' })
  })
  it('少改也不行就不给数', () => {
    expect(advise(10.9, VERY_HIGH, { replays: [replay(5.2, 10.9)] })).toEqual({ kind: 'wait', reason: 'risk' })
  })
  it('只算那时已经起作用的部分', () => {
    expect(advise(10.9, VERY_HIGH, { replays: [replay(6.2, 10.9, 0.5)] })).toMatchObject({ value: 9.5, limited: 'step' })
  })
  it('每次早餐都要核对，每条实测也都要核对', () => {
    const fine = replay(9, 10.9)
    expect(advise(10.9, VERY_HIGH, { replays: [fine, replay(6.2, 10.9)] })).toMatchObject({ value: 9.8 })
    const late: Replay = { ...fine, readings: [...fine.readings, { value: 6.2, acted: 1 }] }
    expect(advise(10.9, VERY_HIGH, { replays: [late] })).toMatchObject({ value: 9.8 })
  })
  it('和那次真正用的系数比：以前按全天系数打的，要加上更多', () => {
    // 10.9 → 10.3 只多约 0.6，但那次按 12.5 打的，换成 10.3 会多降约 1.9
    expect(advise(10.9, VERY_HIGH, { replays: [replay(6.8, 10.9)] })).toMatchObject({ value: 9.5 })
    expect(advise(10.9, VERY_HIGH, { replays: [replay(6.8, 12.5)] })).toEqual({ kind: 'wait', reason: 'risk' })
  })
  it('那次打得比建议的还多时，不能把实测往高里算', () => {
    expect(advise(10.9, VERY_HIGH, { replays: [replay(5, 8)] })).toMatchObject({ value: 9.5, limited: 'step' })
    expect(advise(10.9, VERY_HIGH, { replays: [replay(4.9, 8)] })).toEqual({ kind: 'wait', reason: 'risk' })
  })
  it('正好等于安全下限可以，浮点误差不算越界', () => {
    // 87 克按 10 打 8.7 单位，按 8.7 打 10 单位，多降 1.3；6.3 − 1.3 在浮点里比 5 略小
    const at = (value: number) => advise(undefined, [], {
      params: { icr: 10, isf: 1, icrBreakfast: undefined }, replays: [{ icr: 10, carbs: 87, readings: [{ value, acted: 1 }] }],
    })
    expect(at(6.3)).toMatchObject({ kind: 'start', value: 8.7 })
    expect(at(6.29)).toEqual({ kind: 'wait', reason: 'risk' })
  })
})

describe('早餐后出现过低血糖的系数，60 天内不再推荐', () => {
  const RISK = { kind: 'wait', reason: 'risk' }
  it('起点等于或小于它就不给', () => {
    expect(advise(undefined, [], { peers: [], lowRatios: [10.9] })).toEqual(RISK)
    expect(advise(undefined, [], { peers: [], lowRatios: [10, 11.2] })).toEqual(RISK)
    expect(advise(undefined, [], { peers: [], lowRatios: [10.8] })).toMatchObject({ kind: 'start', value: 10.9 })
  })
  it('改小时要比它大，比不过就不给', () => {
    expect(advise(10.9, VERY_HIGH, { lowRatios: [9, 10] }))
      .toEqual({ kind: 'tighten', value: 10.1, low: 10.1, high: 10.1, limited: 'safety' })
    expect(advise(10.9, VERY_HIGH, { lowRatios: [10.3] })).toEqual(RISK)
    expect(advise(10.9, VERY_HIGH, { lowRatios: [12.5] })).toEqual(RISK)
  })
  it('不影响改大和改回全天', () => {
    expect(advise(10.9, LOW, { lowRatios: [12.5] })).toEqual({ kind: 'loosen', value: 12, low: 11.7, high: 12 })
    expect(advise(10.9, [], { lowRatios: [10.9], breakfastLows: 1 })).toEqual({ kind: 'reset', value: 12.5, lows: 1 })
  })
})

describe('打多过的系数', () => {
  const FEW = { kind: 'wait', reason: 'few' }, RISK = { kind: 'wait', reason: 'risk' }
  it('只要有一个就不给起点，不管它多大，等他自己的新记录', () => {
    for (const tooStrong of [[10.9], [12.5], [10.5], [8], [8, 12.5]]) {
      expect(advise(undefined, [], { peers: [], tooStrong })).toEqual(FEW)
      expect(advise(undefined, [3, 2.8, 3.2, 3], { tooStrong })).toEqual(FEW)
      expect(advise(undefined, [0.5, 0.9, 0.6, 0.8], { tooStrong })).toEqual(FEW)
      expect(advise(undefined, [3, 2.8, 3.2, 3, 3], { tooStrong, peers: peers(2) })).toEqual({ kind: 'wait', reason: 'peers' })
    }
  })
  it('起点又通不过安全核对时，先说风险', () => {
    expect(advise(undefined, [], { tooStrong: [12.5], lowRatios: [10.9] })).toEqual(RISK)
    expect(advise(undefined, [], { tooStrong: [9], replays: [replay(6, ICR)] })).toEqual(RISK)
  })
  it('改小时要比它大，比不过就不给', () => {
    expect(advise(12, VERY_HIGH, { tooStrong: [10.9] }))
      .toEqual({ kind: 'tighten', value: 11, low: 11, high: 11, limited: 'safety' })
    for (const tooStrong of [[10.3], [10.9], [12.5]]) expect(advise(10.9, VERY_HIGH, { tooStrong })).toEqual(RISK)
  })
  it('不影响改大和改回全天', () => {
    expect(advise(10.9, LOW, { tooStrong: [12.5] })).toEqual({ kind: 'loosen', value: 12, low: 11.7, high: 12 })
    expect(advise(10.9, [], { tooStrong: [12.5], breakfastLows: 1 })).toEqual({ kind: 'reset', value: 12.5, lows: 1 })
  })
})

/** 12 月 day 日 8:00 的早餐 */
const on = (day: number, error: number, icr = 10.9, carbs = 45, hour = 8) => {
  const time = new Date(2026, 11, day, hour).getTime()
  return { icr, time, date: localDateKey(time), carbs, absorbed: 1, error, setup: 'a', recent: false, current: false }
}
const run = (from: number, errs: number[], icr = 10.9) => errs.map((e, i) => on(from + i, e, icr))
const inSetup = (setup: string, rows: ReturnType<typeof on>[]) => rows.map(b => ({ ...b, setup }))

describe('哪些系数最近一次用的时候打多了', () => {
  it('最近满 3 天的平均低于当时的预计', () => {
    expect(tooStrongRatios([])).toEqual([])
    expect(tooStrongRatios(run(1, [-2, 0.5, -0.3]))).toEqual([10.9])
    expect(tooStrongRatios(run(1, [-2, -2]))).toEqual([])
    expect(tooStrongRatios(run(1, [0, 0, 0]))).toEqual([])
    expect(tooStrongRatios(run(1, [2, -0.5, -0.3]))).toEqual([])
  })
  it('只要最近的一段偏低就算，不被更早的偏高抵消', () => {
    expect(tooStrongRatios(run(1, [3, 3, 3, 3, -0.5, -0.4, -0.6]))).toEqual([10.9])
    expect(tooStrongRatios(run(1, [3, 3, 3, 3, -0.5, -0.4]))).toEqual([]) // 偏低的才 2 天
  })
  it('从更早的一段算到最近是偏低的，也算', () => {
    expect(tooStrongRatios(run(1, [-3, -3, 0.5, 0.5, 0.5]))).toEqual([10.9])
  })
  it('后来又偏高了就不算：中间那段不能单独拿出来', () => {
    expect(tooStrongRatios(run(1, [1, -0.5, -0.5, -0.5, 2, 2, 2]))).toEqual([])
  })
  it('只看最后一次用它为止的 14 个本地日', () => {
    const later = [on(14, 1), on(15, 1)]
    expect(tooStrongRatios([on(2, -3), ...later])).toEqual([10.9])
    expect(tooStrongRatios([on(2, -3, 10.9, 45, 5), ...later])).toEqual([10.9]) // 按日期算，不是满 13 个 24 小时
    expect(tooStrongRatios([on(1, -3), on(1, -3, 10.9, 45, 10), ...later])).toEqual([])
    expect(tooStrongRatios([on(1, -3), on(2, 0.1), ...later])).toEqual([])
  })
  it('给的顺序不影响', () => {
    expect(tooStrongRatios(run(1, [3, 3, 3, 3, -0.5, -0.4, -0.6]).reverse())).toEqual([10.9])
    expect(tooStrongRatios(run(1, [-0.5, -0.4, -0.6, 3, 3, 3]).reverse())).toEqual([])
  })
  it('同一天两次只算一天', () => {
    expect(tooStrongRatios([on(1, -2), on(2, -2), on(2, -2, 10.9, 45, 10)])).toEqual([])
  })
  it('各个系数分开看，不互相抵消', () => {
    expect(tooStrongRatios([...run(1, [-1, -1, -1]), ...run(4, [3, 3, 3], 12.5), ...run(7, [-1, -1], 9)])).toEqual([10.9])
  })
  it('同一个系数，设置不同的几次夹在中间，不会把偏低抵消掉', () => {
    const lows = [18, 20, 24].map(day => on(day, -1.5)), highs = [19, 21, 22, 23, 25].map(day => on(day, 3))
    expect(tooStrongRatios([...lows, ...highs])).toEqual([])
    expect(tooStrongRatios([...lows, ...inSetup('b', highs)])).toEqual([10.9])
  })
  it('每种设置各看自己最后一次为止的 14 天', () => {
    const later = inSetup('b', run(20, [3, 3, 3]))
    expect(tooStrongRatios([...run(1, [-1, -1, -1]), ...later])).toEqual([10.9])
    expect(tooStrongRatios([on(1, -3), on(14, 1), on(15, 1), ...later])).toEqual([])
  })
  it('单独一种设置不满 3 天，合起来满了也算；不同系数的不合在一起', () => {
    expect(tooStrongRatios([...run(1, [-1, -1]), ...inSetup('b', [on(3, -1)])])).toEqual([10.9])
    expect(tooStrongRatios([...run(1, [-1, -1]), ...inSetup('b', [on(3, 3)])])).toEqual([])
    expect(tooStrongRatios([...run(1, [-1, -1]), ...run(3, [-1, -1], 12.5)])).toEqual([])
  })
  it('看误差合计，不按每克折算：吃得很少的那次不会算得更重', () => {
    expect(tooStrongRatios([on(1, -1.5, 10.9, 20), on(2, 0.8, 10.9, 60), on(3, 0.8, 10.9, 60)])).toEqual([])
    expect(tooStrongRatios([on(1, 1.5, 10.9, 8), on(2, -0.8, 10.9, 60), on(3, -0.8, 10.9, 60)])).toEqual([10.9])
  })
})

describe('打多过的系数，什么时候可以不再避开', () => {
  /** 现在拿来推算的那几次 */
  const now = (from: number, errs: number[], icr = 10.9) => run(from, errs, icr).map(b => ({ ...b, recent: true, current: true }))
  const HIGH3 = [1, 1, 1]
  it('比现用系数小的一直要避开', () => {
    expect(ratiosToAvoid([...run(1, [-1, -1, -1], 10), ...now(10, HIGH3, 12.5)], 12.5)).toEqual([10])
  })
  it('现用的和更大的：现在的记录有 3 天比其他记录都新，就以现在的为准', () => {
    const lows = inSetup('b', run(1, [-1, -1, -1]))
    expect(ratiosToAvoid([...lows, ...now(10, HIGH3)], 10.9)).toEqual([])
    expect(ratiosToAvoid([...lows, ...now(10, HIGH3, 10)], 10)).toEqual([])
    expect(ratiosToAvoid([...lows, ...now(10, [1, 1])], 10.9)).toEqual([10.9])
    expect(ratiosToAvoid([...lows, ...now(10, [1, 1]), { ...on(11, 1, 10.9, 45, 10), recent: true, current: true }], 10.9)).toEqual([10.9]) // 才 2 个日期
    expect(ratiosToAvoid(lows, 10.9)).toEqual([10.9])
  })
  it('换了设置又换回来，旧记录不会变成最新的', () => {
    const lows = inSetup('b', run(10, [-1, -1, -1]))
    expect(ratiosToAvoid([...now(1, [1, 1, 1, 1, 1]), ...lows], 10.9)).toEqual([10.9])
  })
  it('只数比其他记录都晚的那几天，其他记录不管是哪个系数、偏高还是偏低', () => {
    const lows = inSetup('b', run(1, [-1, -1, -1])), other = on(12, 2, 12.5)
    expect(ratiosToAvoid([...lows, other, ...now(10, [1, 1, 1, 1])], 10.9)).toEqual([10.9]) // 12 日之后只有 13 日
    expect(ratiosToAvoid([...lows, other, ...now(10, [1, 1, 1, 1, 1, 1])], 10.9)).toEqual([]) // 13–15 日
  })
  describe('现用版本近 14 天里，另一组设置下偏低', () => {
    /** 只是设置和现在不同的 */
    const other = (setup: string, rows: ReturnType<typeof on>[]) => inSetup(setup, rows).map(b => ({ ...b, recent: true }))
    const newer = now(10, [1, 1, 1, 1, 1])
    /** 旧版本里打多过，本来已经被更新的记录推翻 */
    const old = inSetup('old', run(-9, [-1, -1, -1]))
    it('现在的记录再新也不能推翻：3 小时偏高和 4 小时偏低可能都是真的', () => {
      const lows = run(1, [-1, 0.5, -1])
      expect(ratiosToAvoid([...other('b', lows), ...newer], 10.9)).toEqual([10.9])
      expect(ratiosToAvoid([...inSetup('b', lows), ...newer], 10.9)).toEqual([]) // 旧版本的，或者过了 14 天
    })
    it('要满 3 个日期，各组设置不合在一起', () => {
      const twice = [on(1, -1), on(2, -1), on(2, -1, 10.9, 45, 10)]
      expect(ratiosToAvoid([...old, ...other('b', twice), ...newer], 10.9)).toEqual([])
      expect(ratiosToAvoid([...old, ...other('b', run(1, [-1, -1])), ...other('c', [on(3, -1)]), ...newer], 10.9)).toEqual([])
    })
    it('看这一组的误差合计，不低于预计就不算', () => {
      expect(ratiosToAvoid([...old, ...other('b', run(1, [3, 3, -1, -1, -1])), ...newer], 10.9)).toEqual([])
      expect(ratiosToAvoid([...old, ...other('b', run(1, [0, 0, 0])), ...newer], 10.9)).toEqual([])
      expect(ratiosToAvoid([...other('b', [on(1, 1.5, 10.9, 8), on(2, -0.8, 10.9, 60), on(3, -0.8, 10.9, 60)]), ...newer], 10.9)).toEqual([10.9])
      expect(ratiosToAvoid([...old, ...other('b', [on(1, -1.5, 10.9, 20), on(2, 0.8, 10.9, 60), on(3, 0.8, 10.9, 60)]), ...newer], 10.9)).toEqual([])
    })
  })
  it('没有其他记录时，现在的就是最新的', () => {
    expect(ratiosToAvoid(now(1, [3, 3, -0.5, -0.5, -0.5]), 10.9)).toEqual([])
    expect(ratiosToAvoid(now(1, [-1, -1, -1]), 10.9)).toEqual([]) // 自己偏低不算另一组，前面已经会说少打
  })
})

describe('显示的范围只包含能通过核对的数', () => {
  it('起点的范围', () => {
    expect(advise(undefined, [], { replays: [replay(6.4, ICR)] })).toEqual({ kind: 'start', value: 10.9, low: 10.9, high: 10.9 })
    expect(advise(undefined, [], { lowRatios: [10.2] })).toEqual({ kind: 'start', value: 10.9, low: 10.3, high: 10.9 })
  })
  it('改小的范围不含低血糖过、打多了的系数，也不超过上限', () => {
    expect(advise(10.9, HIGH, { lowRatios: [10] })).toEqual({ kind: 'tighten', value: 10.1, low: 10.1, high: 10.1 })
    expect(advise(10.9, HIGH, { tooStrong: [9.8] })).toEqual({ kind: 'tighten', value: 10.1, low: 9.9, high: 10.1 })
    expect(advise(10.9, [0.5, 3.5, 2, 1, 3])).toEqual({ kind: 'tighten', value: 9.6, low: 9.5, high: 9.6 })
  })
  it('改大的范围不低于现在的系数', () => {
    expect(advise(10.9, [-2, 1, -0.5])).toEqual({ kind: 'loosen', value: 12.5, low: 10.9, high: 12.5 })
  })
})

describe('早餐偏低时改大', () => {
  it('3 天就给，近期有低血糖也照给，不用午晚餐', () => {
    const expected = { kind: 'loosen', value: 12, low: 11.7, high: 12 }
    expect(advise(10.9, LOW)).toEqual(expected)
    expect(advise(10.9, LOW, { recentLow: true, peers: [] })).toEqual(expected)
    expect(advise(10.9, LOW.slice(0, 2))).toEqual({ kind: 'wait', reason: 'few' })
  })
  it('打没打多只看早餐自己，三餐都高不能把它变成偏低', () => {
    expect(advise(10.9, LOW, { peers: peers(3, 1.5) })).toEqual({ kind: 'loosen', value: 12, low: 11.7, high: 12 })
    expect(advise(10.9, [0.5, 0.4, 0.6, 0.5, 0.5], { peers: peers(3, 1.5) })).toEqual({ kind: 'keep', reason: 'close' })
    expect(advise(10.9, [0.5, 0.4, 0.6], { peers: peers(3, 1.5) })).toEqual({ kind: 'wait', reason: 'few' })
  })
  it('最多回到全天系数，算出来的范围也不超过它', () => {
    expect(advise(10.9, [-4, -4.2, -3.8])).toEqual({ kind: 'loosen', value: 12.5, low: 12.5, high: 12.5 })
    expect(advise(10.9, [-13, -13, -13])).toEqual({ kind: 'loosen', value: 12.5, low: 12.5, high: 12.5 })
  })
  it('只差一点不用改', () => {
    expect(advise(12.3, LOW)).toEqual({ kind: 'keep', reason: 'notHigh' })
  })
  it('正好差 5% 就给，浮点误差不能让它停在多打的一头', () => {
    // 12 × 1.05 在浮点里比 12.6 略大
    expect(adviseBreakfastIcr({
      params: { icr: 12.6, isf: ISF, icrBreakfast: 12 }, safeLow: SAFE_LOW, breakfasts: breakfasts([-4, -4, -4]),
      recordedDays: 3, peers: [], replays: [], recentLow: false, dawnRising: false, breakfastLows: 0, lowRatios: [], tooStrong: [],
    })).toMatchObject({ kind: 'loosen', value: 12.6 })
  })
})

describe('早餐后出现过低血糖', () => {
  it.each([[[]], [HIGH], [VERY_HIGH], [LOW]])('不管误差怎样，只建议改回和全天一样 %j', errs => {
    expect(advise(10.9, errs, { breakfastLows: 1, recentLow: true })).toEqual({ kind: 'reset', value: 12.5, lows: 1 })
  })
  it('早餐系数本来就不比全天小时没有可退的', () => {
    expect(advise(14, LOW, { breakfastLows: 1 })).toEqual({ kind: 'keep', reason: 'notHigh' })
    expect(advise(undefined, [], { breakfastLows: 1, recentLow: true })).toEqual({ kind: 'wait', reason: 'recentLow' })
  })
})

describe('随机记录', () => {
  /** 固定种子（mulberry32），每次跑的都是同一批 */
  function seeded(seed: number) {
    return () => {
      seed = (seed + 0x6D2B79F5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  it('3000 组：多打的建议和范围都不超过上限，都通过核对，有低血糖时不出现', () => {
    const next = seeded(20261226)
    const between = (from: number, to: number) => from + (to - from) * next()
    const upTo = (n: number) => Math.floor(next() * (n + 1))
    const count: Record<string, number> = {}
    let ranged = 0 // 核对过多少个比推荐值小的数
    for (let i = 0; i < 3000; i++) {
      const icr = Math.round(between(60, 200)) / 10
      const icrBreakfast = next() < 0.4 ? undefined : Math.round(icr * between(0.72, 1.1) * 10) / 10
      const cur = icrBreakfast ?? icr
      const bias = between(-1, 4)
      const breakfasts = Array.from({ length: upTo(9) }, () => ({
        date: `d${upTo(9)}`, carbs: between(10, 90), absorbed: between(0.9, 1), error: bias + between(-1.5, 1.5),
      }))
      const days = daysOf(breakfasts)
      const input: BreakfastInput = {
        params: { icr, isf: between(1, 5), icrBreakfast }, safeLow: between(4.4, 5.5),
        breakfasts, recordedDays: days + (next() < 0.7 ? 0 : upTo(6)),
        peers: Array.from({ length: upTo(8) }, () => ({ date: `d${upTo(9)}`, error: between(-1, 1.5) })),
        replays: Array.from({ length: upTo(4) }, () => ({
          icr: next() < 0.6 ? cur : icr, carbs: between(10, 90),
          readings: Array.from({ length: upTo(3) }, () => ({ value: between(5, 14), acted: next() })),
        })),
        recentLow: next() < 0.1, dawnRising: false, breakfastLows: next() < 0.1 ? 1 : 0,
        lowRatios: next() < 0.8 ? [] : [Math.round(icr * between(0.7, 1) * 10) / 10],
        tooStrong: next() < 0.8 ? [] : [Math.round(icr * between(0.7, next() < 0.8 ? 0.9 : 1.1) * 10) / 10],
      }
      const advice = adviseBreakfastIcr(input)
      const kind = advice.kind === 'tighten' ? 'tighten ' + (advice.limited ?? 'free')
        : advice.kind === 'keep' || advice.kind === 'wait' ? advice.kind + ' ' + advice.reason : advice.kind
      count[kind] = (count[kind] ?? 0) + 1
      const total = (xs: number[]) => xs.reduce((sum, x) => sum + x, 0)
      const errors = total(breakfasts.map(b => b.error)), below = errors < 0
      const peerDays = daysOf(input.peers)
      const shared = peerDays >= 3 ? Math.max(0, total(input.peers.map(p => p.error)) / input.peers.length) : 0
      /** 按平均值（先扣掉 taken）算出的系数 */
      const average = (taken: number) => {
        const extra = (errors - taken * breakfasts.length) / total(breakfasts.map(b => b.carbs * b.absorbed))
        return input.params.isf / (input.params.isf / cur + extra)
      }
      // 少打、多打的方向，总是和误差合计一致
      if (advice.kind === 'loosen' || (advice.kind === 'keep' && advice.reason === 'notHigh')) expect(below).toBe(true)
      if (advice.kind === 'tighten' || (advice.kind === 'keep' && advice.reason !== 'notHigh')) expect(below).toBe(false)
      if (advice.kind === 'keep' && advice.reason !== 'notHigh' && advice.reason !== 'atLimit') {
        /** 比现用的小到 5% */
        const worth = (taken: number) => Math.ceil(average(taken) * 10 - 1e-9) / 10 <= cur * 0.95 + 1e-9
        expect(advice.reason).toBe(worth(shared) ? 'unclear' : worth(0) ? 'shared' : 'close')
      }
      if (advice.kind === 'loosen') {
        expect(advice.value).toBeGreaterThan(cur)
        expect(advice.value).toBeLessThanOrEqual(icr)
        expect(input.breakfasts.some(b => b.error < 0)).toBe(true)
        expect(advice.low).toBeGreaterThanOrEqual(cur)
      }
      if ('high' in advice) {
        expect(advice.high).toBe(advice.value)
        expect(advice.low).toBeLessThanOrEqual(advice.value)
      }
      if (advice.kind !== 'tighten' && advice.kind !== 'start') continue
      expect(advice.value).toBeLessThan(cur)
      expect(input.recentLow).toBe(false)
      expect(input.breakfastLows > 0 && cur < icr).toBe(false)
      const barred = [...input.lowRatios, ...input.tooStrong]
      if (advice.kind === 'start') {
        expect(input.tooStrong).toEqual([])
        // 研究的起点只给没有记录的人；有 3 天自己的记录，起点就不会比他自己的平均还小
        if (days < 3) expect(input.recordedDays).toBeLessThan(3)
        else expect(advice.value).toBeGreaterThanOrEqual(average(shared) - 1e-9)
        if (advice.value > icr / 1.15 + 0.1) expect(advice.low).toBe(advice.value)
      }
      // 范围里每一个数都要通过，不只是推荐的那个
      for (let tenths = Math.round(advice.low * 10); tenths <= Math.round(advice.high * 10); tenths++) {
        const v = tenths / 10
        ranged += v < advice.value ? 1 : 0
        expect(v).toBeGreaterThanOrEqual(icr / 1.35 - 1e-9)
        if (advice.kind === 'tighten') expect(v).toBeGreaterThanOrEqual(cur / 1.15 - 1e-9)
        for (const ratio of barred) expect(v).toBeGreaterThan(ratio)
        for (const r of input.replays) for (const b of r.readings) {
          const extra = Math.max(0, r.carbs / v - r.carbs / r.icr) * b.acted
          expect(b.value - input.params.isf * extra).toBeGreaterThanOrEqual(input.safeLow - 1e-6)
        }
      }
    }
    expect(ranged).toBeGreaterThan(500)
    // 每种结果都真的出现过，免得上面的检查落空
    for (const kind of [
      'start', 'tighten free', 'tighten step', 'tighten total', 'tighten safety', 'loosen', 'reset',
      'keep notHigh', 'keep close', 'keep shared', 'keep unclear', 'keep atLimit', 'wait recentLow', 'wait few', 'wait peers', 'wait risk',
    ]) {
      expect(count[kind], kind).toBeGreaterThan(5)
    }
  })
})

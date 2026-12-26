import { describe, expect, it } from 'vitest'
import { adviseBreakfastIcr, type BreakfastAdvice, type BreakfastInput } from '../../src/engine/breakfastIcr'

const ICR = 12.5, ISF = 2.5, SAFE_LOW = 5
type Replay = BreakfastInput['replays'][number]

/** 每个误差一天；每次 45 克，已全部吸收 */
const breakfasts = (errs: number[], carbs = 45) =>
  errs.map((error, i) => ({ date: `2026-12-${10 + i}`, carbs, absorbed: 1, error }))
const peers = (days: number, error = 0) =>
  Array.from({ length: days }, (_, i) => ({ date: `2026-12-${10 + i}`, error }))
const replay = (value: number, icr: number, acted = 1): Replay => ({ icr, carbs: 45, readings: [{ value, acted }] })

function advise(icrBreakfast: number | undefined, errs: number[], more: Partial<BreakfastInput> = {}): BreakfastAdvice {
  return adviseBreakfastIcr({
    params: { icr: ICR, isf: ISF, icrBreakfast }, safeLow: SAFE_LOW,
    breakfasts: breakfasts(errs), peers: peers(3), replays: [], recentLow: false, breakfastLows: 0, lowRatios: [], ...more,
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
  it('有 3 天早餐但还不够 5 天时，起点不超过他自己的平均', () => {
    // 平均高 0.7：2.5 ÷ (2.5/12.5 + 0.7/45) = 11.6
    expect(advise(undefined, [0.5, 0.9, 0.6, 0.8])).toEqual({ kind: 'start', value: 11.6, low: 9.3, high: 11.6 })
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

describe('早餐偏高时改小', () => {
  it('取打得较少的一头', () => {
    expect(advise(10.9, HIGH)).toEqual({ kind: 'tighten', value: 10.1, low: 9.8, high: 10.1 })
  })
  it('没吸收完的部分不算，按已吸收的碳水折算', () => {
    const partly = breakfasts(HIGH).map(b => ({ ...b, absorbed: 0.9 }))
    expect(advise(10.9, [], { breakfasts: partly })).toEqual({ kind: 'tighten', value: 10, low: 9.7, high: 10 })
  })
  it('一次最多多打 15%', () => {
    expect(advise(10.9, VERY_HIGH)).toEqual({ kind: 'tighten', value: 9.5, low: 8.4, high: 8.6, limited: 'step' })
  })
  it('总共最多比全天多打 35%，到了就不再给', () => {
    expect(advise(9.9, VERY_HIGH)).toEqual({ kind: 'tighten', value: 9.3, low: 7.8, high: 8, limited: 'total' })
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
    // 忽高忽低：平均值虽然到了 5%，取打得较少的一头就不到
    expect(advise(10.9, [4, -3, 3.5, -2, 1], { peers: peers(3, 0.5) })).toEqual({ kind: 'keep', reason: 'close' })
  })
  it('午晚餐偏低时不反过来加到早餐上', () => {
    expect(advise(10.9, HIGH, { peers: peers(3, -2) })).toMatchObject({ kind: 'tighten', value: 10.1 })
  })
  it('忽高忽低时不改', () => {
    expect(advise(10.9, [4, -3, 3, -2, 1])).toEqual({ kind: 'keep', reason: 'close' })
  })
})

describe('改小之前回头核对过去的早餐', () => {
  it('会低于安全下限时少改一点', () => {
    expect(advise(10.9, VERY_HIGH, { replays: [replay(6.2, 10.9)] }))
      .toEqual({ kind: 'tighten', value: 9.8, low: 8.4, high: 8.6, limited: 'safety' })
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
      .toEqual({ kind: 'tighten', value: 10.1, low: 8.4, high: 8.6, limited: 'safety' })
    expect(advise(10.9, VERY_HIGH, { lowRatios: [10.3] })).toEqual(RISK)
    expect(advise(10.9, VERY_HIGH, { lowRatios: [12.5] })).toEqual(RISK)
  })
  it('不影响改大和改回全天', () => {
    expect(advise(10.9, LOW, { lowRatios: [12.5] })).toEqual({ kind: 'loosen', value: 12, low: 11.7, high: 12 })
    expect(advise(10.9, [], { lowRatios: [10.9], breakfastLows: 1 })).toEqual({ kind: 'reset', value: 12.5, lows: 1 })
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
      peers: [], replays: [], recentLow: false, breakfastLows: 0, lowRatios: [],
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
  it('2000 组：多打的建议都不超过两个上限，都通过回头核对，有低血糖时不出现', () => {
    const next = seeded(20261226)
    const between = (from: number, to: number) => from + (to - from) * next()
    const upTo = (n: number) => Math.floor(next() * (n + 1))
    const count: Record<string, number> = {}
    for (let i = 0; i < 2000; i++) {
      const icr = Math.round(between(60, 200)) / 10
      const icrBreakfast = next() < 0.4 ? undefined : Math.round(icr * between(0.65, 1.15) * 10) / 10
      const cur = icrBreakfast ?? icr
      const bias = between(-1, 4)
      const input: BreakfastInput = {
        params: { icr, isf: between(1, 5), icrBreakfast }, safeLow: between(4.4, 5.5),
        breakfasts: Array.from({ length: upTo(9) }, () => ({
          date: `d${upTo(9)}`, carbs: between(10, 90), absorbed: between(0.9, 1), error: bias + between(-1.5, 1.5),
        })),
        peers: Array.from({ length: upTo(8) }, () => ({ date: `d${upTo(9)}`, error: between(-1, 1.5) })),
        replays: Array.from({ length: upTo(4) }, () => ({
          icr: next() < 0.6 ? cur : icr, carbs: between(10, 90),
          readings: Array.from({ length: upTo(3) }, () => ({ value: between(5, 14), acted: next() })),
        })),
        recentLow: next() < 0.1, breakfastLows: next() < 0.1 ? 1 : 0,
        lowRatios: next() < 0.8 ? [] : [Math.round(icr * between(0.7, 1) * 10) / 10],
      }
      const advice = adviseBreakfastIcr(input)
      const kind = advice.kind === 'tighten' ? 'tighten ' + (advice.limited ?? 'free')
        : advice.kind === 'keep' || advice.kind === 'wait' ? advice.kind + ' ' + advice.reason : advice.kind
      count[kind] = (count[kind] ?? 0) + 1
      if (advice.kind === 'loosen') {
        expect(advice.value).toBeGreaterThan(cur)
        expect(advice.value).toBeLessThanOrEqual(icr)
        expect(input.breakfasts.some(b => b.error < 0)).toBe(true)
      }
      if (advice.kind !== 'tighten' && advice.kind !== 'start') continue
      const v = advice.value
      expect(v).toBeLessThan(cur)
      expect(v).toBeGreaterThanOrEqual(icr / 1.35 - 1e-9)
      expect(v).toBeGreaterThanOrEqual(cur / 1.15 - 1e-9)
      for (const ratio of input.lowRatios) expect(v).toBeGreaterThan(ratio)
      expect(input.recentLow).toBe(false)
      expect(input.breakfastLows > 0 && cur < icr).toBe(false)
      for (const r of input.replays) for (const b of r.readings) {
        const extra = Math.max(0, r.carbs / v - r.carbs / r.icr) * b.acted
        expect(b.value - input.params.isf * extra).toBeGreaterThanOrEqual(input.safeLow - 1e-6)
      }
    }
    // 每种结果都真的出现过，免得上面的检查落空
    for (const kind of [
      'start', 'tighten free', 'tighten step', 'tighten total', 'tighten safety', 'loosen', 'reset',
      'keep notHigh', 'keep close', 'keep shared', 'keep atLimit', 'wait recentLow', 'wait few', 'wait peers', 'wait risk',
    ]) {
      expect(count[kind], kind).toBeGreaterThan(5)
    }
  })
})

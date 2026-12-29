import { describe, expect, it } from 'vitest'
import { checkDawn } from '../../src/engine/dawn'
import { adviseDawn, DAWN_REVIEW, tooMuchAt, type DawnAdvice, type DawnSample } from '../../src/engine/dawnReview'
import { localDateKey } from '../../src/engine/time'
import { DAWN } from '../helpers'

/** 12 月几号早上 8 点；超过 31 就是 1 月 */
const at = (day: number, h = 8, m = 0) => new Date(2026, 11, day, h, m).getTime()
/** 每个误差一天，预测里都算了 3.3 */
const samples = (errors: number[], rise = 3.3): DawnSample[] => errors.map((error, i) => ({ date: `2026-12-${10 + i}`, error, rise }))
const advise = (errors: number[], breakfastLows = 0) => adviseDawn({ dawn: DAWN, samples: samples(errors), breakfastLows })
/** 改小以后每个时刻还剩多少 */
const left = (a: DawnAdvice) => (a.kind === 'reduce' ? a.dawn.points.map(p => p.left) : a)

describe('adviseDawn', () => {
  it('限制值', () => {
    expect(DAWN_REVIEW).toEqual({ days: 14, minDays: 3, minRise: 0.5, minChange: 0.05 })
  })
  it('实测平均低于预计：整条按同一个比例改小，往小取，时刻和长效习惯不变', () => {
    const advice = advise([-1, -0.5, -0.5])
    expect(left(advice)).toEqual([2.9, 2.4, 2.1, 0.3, 0]) // 1 − 2 ÷ 9.9
    expect(advice).toMatchObject({ dawn: { basal: DAWN.basal, points: DAWN.points.map(p => ({ min: p.min })) } })
  })
  it('改完不到 1.1 就停用；低得比算进去的还多也一样', () => {
    const SMALL = { kind: 'stop', reason: 'small' }
    expect(advise([-2.5, -2.5, -2])).toEqual(SMALL)
    expect(advise([-5, -5, -5])).toEqual(SMALL)
    expect(left(advise([-2.4, -2.3, -2.2]))).toEqual([1.1, 0.9, 0.8, 0.1, 0]) // 刚好 1.1 还可以用
  })
  it('低得不到会升部分的 5%，不改；正好 5% 就改', () => {
    expect(advise([-0.2, -0.1, -0.1])).toEqual({ kind: 'keep', reason: 'close' })
    expect(left(advise([-0.165, -0.165, -0.165]))).toEqual([3.5, 2.9, 2.5, 0.3, 0])
  })
  it('偏高时不往上加，只差一点点的算接近', () => {
    expect(advise([1, 1, 1])).toEqual({ kind: 'keep', reason: 'high' })
    expect(advise([0.2, 0.1, 0.1])).toEqual({ kind: 'keep', reason: 'close' })
    expect(advise([0, 0, 0])).toEqual({ kind: 'keep', reason: 'close' })
  })
  it('不满 3 个不同日期先等着，写现在有几天', () => {
    expect(advise([-1, -1])).toEqual({ kind: 'wait', days: 2 })
    expect(advise([])).toEqual({ kind: 'wait', days: 0 })
    const [first] = samples([-1])
    expect(adviseDawn({ dawn: DAWN, samples: [first!, first!, ...samples([-1, -1])], breakfastLows: 0 })).toEqual({ kind: 'wait', days: 2 })
  })
  it('早餐后有过低血糖：先停用，别的都不用看', () => {
    for (const errors of [[], [-1, -0.5, -0.5], [1, 1, 1]]) expect(advise(errors, 1)).toEqual({ kind: 'stop', reason: 'low' })
  })
})

describe('tooMuchAt', () => {
  type Past = Parameters<typeof tooMuchAt>[0]
  /** [几号, 误差] 一次早餐；rise 传 undefined 就是那一版没启用 */
  const past = (rows: [day: number, error: number][], rise: number | undefined = 3.3, setup = 'v'): Past =>
    rows.map(([day, error]) => ({ date: localDateKey(at(day)), time: at(day), error, rise, setup }))
  const off = (rows: [day: number, error: number][]): Past => past(rows).map(({ rise: _, ...b }) => b)

  it('启用的版本，3 天合计低 5% 以上：从第 3 次算起，先后顺序不影响', () => {
    const rows = past([[1, -1], [2, -0.5], [3, -0.5]])
    expect(tooMuchAt(rows)).toBe(at(3))
    expect(tooMuchAt([...rows].reverse())).toBe(at(3))
    expect(tooMuchAt(past([[1, -0.2], [2, -0.1], [3, -0.1]]))).toBeUndefined()
    expect(tooMuchAt(past([[1, -1], [2, -1]]))).toBeUndefined()
    expect(tooMuchAt([])).toBeUndefined()
  })
  it('之后又偏高，仍然是那一次；又低了，就往后移', () => {
    const rows: [number, number][] = [[1, -1], [2, -0.5], [3, -0.5], [4, 3], [5, 3], [6, 3]]
    expect(tooMuchAt(past(rows))).toBe(at(3))
    expect(tooMuchAt(past([...rows, [7, -9]]))).toBe(at(7))
  })
  it('没启用的版本：合计低于预计就算，偏高不算', () => {
    expect(tooMuchAt(off([[1, -0.1], [2, -0.1], [3, 0.1]]))).toBe(at(3))
    expect(tooMuchAt(off([[1, 1], [2, 1], [3, 1]]))).toBeUndefined()
    expect(tooMuchAt(off([[1, 0.1], [2, 0.2], [3, -0.3]]))).toBeUndefined() // 正好是 0，浮点误差不算
  })
  it('不同的版本和设置分开看，取最晚的那一次', () => {
    const two = (setup: string, first: number) => past([[first, -1], [first + 1, -1]], 3.3, setup)
    expect(tooMuchAt([...two('a', 1), ...two('b', 3)])).toBeUndefined()
    const three = (setup: string, first: number) => past([[first, -1], [first + 1, -1], [first + 2, -1]], 3.3, setup)
    expect(tooMuchAt([...three('b', 5), ...three('a', 1)])).toBe(at(7))
  })
  it('到那天为止看 14 个本地日，按日期数，同一天两次只算一天', () => {
    expect(tooMuchAt(past([[1, -1], [2, -1], [14, -1]]))).toBe(at(14))
    expect(tooMuchAt(past([[1, -1], [2, -1], [15, -1]]))).toBeUndefined()
    const twice = past([[1, -1], [2, -1]])
    expect(tooMuchAt([...twice, { ...twice[1]!, time: at(2, 10) }])).toBeUndefined()
  })
  it('更早的偏高过期以后，卡片会说打多了：那之后没有新的早餐也算', () => {
    const rows: [number, number][] = [[1, 3], [2, 3], [3, 3], [10, -1], [11, -1], [12, -1]]
    expect(tooMuchAt(past(rows))).toBeUndefined()
    expect(tooMuchAt(past(rows), at(15, 21))).toBeUndefined() // 还看得到 2、3 号
    expect(tooMuchAt(past(rows), at(17, 21))).toBe(at(12))
    // 之后又偏高也不抹掉
    expect(tooMuchAt(past([...rows, [17, 9]]), at(17, 21))).toBe(at(12))
    expect(tooMuchAt(past([...rows, [15, 9]]), at(17, 21))).toBeUndefined()
  })
  it('说了改小或停用的，之前的测试一定不能再用', () => {
    let seed = 7
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const seen = { reduce: 0, small: 0, other: 0 }
    for (let i = 0; i < 400; i++) {
      const now = at(28, 21), level = 4 * next() - 3
      const rows = past(Array.from({ length: 28 }, (_, d): [number, number] => [d + 1, level + 4 * next() - 2]).filter(() => next() < 0.35))
      const recent = rows.filter(b => b.time >= at(15, 0))
      const advice = adviseDawn({ dawn: DAWN, samples: recent as DawnSample[], breakfastLows: 0 })
      if (advice.kind === 'reduce') {
        expect(checkDawn(advice.dawn)).toBeNull()
        expect(advice.dawn.points[0]!.left).toBeLessThan(DAWN.points[0]!.left)
        seen.reduce++
      } else if (advice.kind === 'stop') seen.small++
      else { seen.other++; continue }
      expect(tooMuchAt(rows, now), `第 ${i} 组`).toBe(recent.at(-1)!.time)
    }
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(20)
  })
})

import { describe, it, expect } from 'vitest'
import {
  DAWN_RULES, checkDawn, dawnActive, dawnAtLeast, dawnEnd, dawnLeft, dawnRiseFn, floor1, minuteOfDay, scaleDawn,
} from '../../src/engine/dawn'
import type { DawnPoint } from '../../src/engine/types'
import { DAWN } from '../helpers'

const at = (h: number, m = 0, day = 28) => new Date(2026, 11, day, h, m).getTime()
const withPoints = (points: DawnPoint[]) => ({ ...DAWN, points })
const p = (min: number, left: number): DawnPoint => ({ min, left })

describe('dawn', () => {
  it('限制值', () => {
    expect(DAWN_RULES).toEqual({ minRise: 1.1, maxRise: 4, arrowMin: 30 })
  })
  it('floor1 往小取一位小数，不受浮点误差影响', () => {
    expect(floor1(2.7)).toBe(2.7)
    expect(floor1(0.1 * 3)).toBe(0.3)
    expect(floor1(3.7 - 1)).toBe(2.7)
    expect(floor1(2.79)).toBe(2.7)
  })
  it('dawnAtLeast：每个时刻都不比另一条少，两条的转折都要看', () => {
    const line = withPoints([p(480, 3), p(720, 0)])
    expect(dawnAtLeast(line, line)).toBe(true)
    expect(dawnAtLeast(DAWN, scaleDawn(DAWN, 0.9))).toBe(true)
    expect(dawnAtLeast(scaleDawn(DAWN, 0.9), DAWN)).toBe(false)
    // 只在自己的转折处少：10:00 剩 1.2，另一条是 1.5
    expect(dawnAtLeast(withPoints([p(480, 3.2), p(600, 1.2), p(660, 1.2), p(720, 0)]), line)).toBe(false)
    // 只在另一条的转折处少
    expect(dawnAtLeast(line, withPoints([p(480, 3), p(600, 1.6), p(720, 0)]))).toBe(false)
    // 升完得更晚、开始得更晚
    expect(dawnAtLeast(line, withPoints([p(480, 2), p(700, 0.2), p(740, 0)]))).toBe(false)
    expect(dawnAtLeast(line, withPoints([p(500, 2.7), p(700, 0.2), p(720, 0)]))).toBe(true)
    expect(dawnAtLeast(line, withPoints([p(500, 2.8), p(720, 0)]))).toBe(false)
  })
  it('minuteOfDay 是本地时刻的整分钟', () => {
    expect(minuteOfDay(at(0))).toBe(0)
    expect(minuteOfDay(at(8, 5) + 30_000)).toBe(485)
  })
  it('dawnLeft：第一个时刻前是全部，之间按直线，最后是 0', () => {
    expect(dawnLeft(DAWN.points, 0)).toBe(3.7)
    expect(dawnLeft(DAWN.points, 480)).toBe(3.7)
    expect(dawnLeft(DAWN.points, 630)).toBeCloseTo(1.55, 9)
    expect(dawnLeft(DAWN.points, 720)).toBe(0)
    expect(dawnLeft(DAWN.points, 1439)).toBe(0)
  })
  it('dawnRiseFn：没启用时是 0，隔几天就加几次', () => {
    expect(dawnRiseFn(undefined, at(8), 'flat')(at(12))).toBe(0)
    expect(dawnRiseFn(DAWN, at(8), 'flat')(at(8))).toBe(0)
    expect(dawnRiseFn(DAWN, at(8), 'flat')(at(12, 0, 30))).toBeCloseTo(11.1, 9)
  })
  it('dawnActive：第一个时刻前 30 分钟起，到最后一个时刻前', () => {
    expect(dawnActive(DAWN, at(7, 29))).toBe(false)
    expect(dawnActive(DAWN, at(7, 30))).toBe(true)
    expect(dawnActive(DAWN, at(11, 59))).toBe(true)
    expect(dawnActive(DAWN, at(12))).toBe(false)
  })
  it('dawnActive：已经没得升就不算', () => {
    const done = withPoints([p(480, 2), p(540, 0), p(600, 0)])
    expect(dawnActive(done, at(9, 30))).toBe(false)
  })
  it('dawnEnd：接下来到什么时候没得升，过了就是第二天的', () => {
    expect(dawnEnd(DAWN, at(3))).toBe(at(12))
    expect(dawnEnd(DAWN, at(11, 59))).toBe(at(12))
    expect(dawnEnd(DAWN, at(12))).toBe(at(12, 0, 29))
    expect(dawnEnd(withPoints([p(480, 2), p(540, 0), p(600, 0)]), at(8))).toBe(at(9))
  })
  it('scaleDawn 按比例缩小，往小取', () => {
    const s = scaleDawn(DAWN, 0.798)
    expect(s.points.map(x => x.left)).toEqual([2.9, 2.4, 2.1, 0.3, 0])
    expect(s.points.map(x => x.min)).toEqual(DAWN.points.map(x => x.min))
    expect(s.basal).toEqual(DAWN.basal)
    expect(DAWN.points[0]!.left).toBe(3.7)
  })
  it('checkDawn 通过正常的数据', () => {
    expect(checkDawn(DAWN)).toBeNull()
    expect(checkDawn(withPoints([p(0, 4), p(1439, 0)]))).toBeNull()
  })
  it.each([
    ['只有 1 个时刻', [p(480, 0)]],
    ['时刻倒序', [p(540, 2), p(480, 0)]],
    ['时刻相同', [p(480, 2), p(480, 0)]],
    ['时刻小于 0', [p(-1, 2), p(480, 0)]],
    ['时刻超过 1439', [p(480, 2), p(1440, 0)]],
    ['时刻不是整数', [p(480.5, 2), p(540, 0)]],
    ['后面比前面大', [p(480, 2), p(540, 3), p(600, 0)]],
    ['数值不是数', [p(480, NaN), p(540, 0)]],
    ['最后不是 0', [p(480, 2), p(540, 1)]],
    ['超过 4.0', [p(480, 4.1), p(540, 0)]],
  ])('checkDawn：%s', (_, points) => {
    expect(checkDawn(withPoints(points))).toEqual(expect.any(String))
  })
  it('checkDawn：不能同时有早餐系数', () => {
    expect(checkDawn(DAWN, 9)).toBe('「早上会升」和早餐碳水系数不能同时用')
  })
})

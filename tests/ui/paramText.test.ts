import { describe, expect, it } from 'vitest'
import { breakfastDose, breakfastKept, breakfastLine, paramSummary } from '../../src/ui/paramText'

const none = { icr: 12, isf: 2.5, icrBreakfast: undefined }, nine = { ...none, icrBreakfast: 9 }

describe('系数的文字', () => {
  it('摘要只在设了早餐系数时写早餐', () => {
    expect(paramSummary(none)).toBe('碳水系数 12 · 敏感系数 2.5')
    expect(paramSummary(nine)).toBe('碳水系数 12 · 早餐 9 · 敏感系数 2.5')
  })
  it('早餐系数的变化：没设的一边写它自己的全天系数', () => {
    expect(breakfastLine(none, nine)).toBe('早餐碳水系数 12（和全天一样）→ 9')
    expect(breakfastLine(nine, none)).toBe('早餐碳水系数 9 → 12（和全天一样）')
    expect(breakfastLine(nine, { ...nine, icrBreakfast: 8 })).toBe('早餐碳水系数 9 → 8')
    expect(breakfastLine({ ...nine, icr: 10 }, none)).toBe('早餐碳水系数 9 → 12（和全天一样）')
  })
  it('两边一样时不写', () => {
    expect(breakfastLine(none, none)).toBe('')
    expect(breakfastLine(none, { ...none, icr: 11 })).toBe('')
    expect(breakfastLine(nine, { ...nine, icr: 11 })).toBe('')
  })
  it('用 45 克碳水举剂量的例子，一位小数、去掉 .0', () => {
    expect(breakfastDose(none, nine)).toBe('同样吃 45 克碳水，早餐短效从约 3.8 单位变成约 5 单位。')
    expect(breakfastDose(nine, { ...none, icr: 12.5 })).toBe('同样吃 45 克碳水，早餐短效从约 5 单位变成约 3.6 单位。')
  })
  it('不变时写仍是多少，没设不写', () => {
    expect(breakfastKept(nine)).toBe('早餐碳水系数不变，仍是 9')
    expect(breakfastKept(none)).toBe('')
  })
})

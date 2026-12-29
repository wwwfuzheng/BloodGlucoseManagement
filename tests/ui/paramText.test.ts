import { describe, expect, it } from 'vitest'
import { breakfastDose, breakfastLine, keptText, paramSummary } from '../../src/ui/paramText'
import { DAWN } from '../helpers'

const none = { icr: 12, isf: 2.5, icrBreakfast: undefined, dawn: undefined }, nine = { ...none, icrBreakfast: 9 }
const rising = { ...none, dawn: DAWN }

describe('系数的文字', () => {
  it('摘要只在设了早餐系数时写早餐', () => {
    expect(paramSummary(none)).toBe('碳水系数 12 · 敏感系数 2.5')
    expect(paramSummary(nine)).toBe('碳水系数 12 · 早餐 9 · 敏感系数 2.5')
  })
  it('启用了早上会升时，摘要写从几点到几点、多少', () => {
    expect(paramSummary(rising)).toBe('碳水系数 12 · 早上会升 8:00–12:00 约 3.7 · 敏感系数 2.5')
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
    expect(keptText(nine)).toEqual(['早餐碳水系数不变，仍是 9'])
    expect(keptText(rising)).toEqual(['早上会升不变，仍是 8:00–12:00 约 3.7'])
    expect(keptText(none)).toEqual([])
  })
})

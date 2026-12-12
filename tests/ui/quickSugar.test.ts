import { describe, expect, it } from 'vitest'
import { quickEquivalents } from '../../src/ui/quickSugar'
import { BUILTIN_FOODS } from '../../src/data/foods'

describe('quickEquivalents', () => {
  it('15 g', () => {
    const s = quickEquivalents(15, BUILTIN_FOODS)
    expect(s).toBe('葡萄糖 3½ 份、可乐 ½ 罐、蜂蜜 1 汤匙')
    expect(s.indexOf('葡萄糖')).toBeLessThan(s.indexOf('可乐'))
    expect(s.indexOf('可乐')).toBeLessThan(s.indexOf('蜂蜜'))
  })
  it('missing foods are skipped', () => {
    expect(quickEquivalents(15, BUILTIN_FOODS.filter(f => f.id !== 'cola'))).toBe('葡萄糖 3½ 份、蜂蜜 1 汤匙')
    expect(quickEquivalents(15, [])).toBe('')
  })
  it('skips zero portions and writes 1½', () => {
    expect(quickEquivalents(2, BUILTIN_FOODS)).toBe('葡萄糖 ½ 份')
    expect(quickEquivalents(23, BUILTIN_FOODS)).toContain('蜂蜜 1½ 汤匙')
  })
})

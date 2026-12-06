import { describe, it, expect } from 'vitest'
import { BUILTIN_FOODS, mealFromItems } from '../../src/data/foods'

describe('foods', () => {
  it('builtin food library is sane', () => {
    expect(BUILTIN_FOODS.length).toBeGreaterThanOrEqual(30)
    expect(new Set(BUILTIN_FOODS.map(f => f.id)).size).toBe(BUILTIN_FOODS.length)
    for (const f of BUILTIN_FOODS) {
      expect(f.carbsPerPortion).toBeGreaterThan(0); expect([120, 180, 270]).toContain(f.absorptionMin)
      expect(f.source).toMatch(/中国食物成分表/)
    }
    const rice = BUILTIN_FOODS.find(f => f.id === 'rice')!; expect(rice.carbsPerPortion).toBeGreaterThan(30); expect(rice.carbsPerPortion).toBeLessThan(50)
    expect(BUILTIN_FOODS.find(f => f.id === 'mantou')).toBeDefined()
  })
  it('mealFromItems', () => {
    const a = { id: 'a', name: 'A', unit: '碗', portionDesc: '', carbsPerPortion: 40, absorptionMin: 180, builtin: false } as const
    const b = { ...a, id: 'b', name: 'B', carbsPerPortion: 20, absorptionMin: 120 } as const
    expect(mealFromItems([{ food: a, portions: 1 }, { food: b, portions: 1 }])).toEqual({
      items: [{ foodId: 'a', name: 'A', portions: 1, carbs: 40 }, { foodId: 'b', name: 'B', portions: 1, carbs: 20 }],
      totalCarbs: 60, absorptionMin: 160 })
  })
})

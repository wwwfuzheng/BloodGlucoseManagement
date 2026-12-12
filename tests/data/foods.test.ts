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
  it('every builtin food has the full shape', () => {
    for (const f of BUILTIN_FOODS) {
      for (const k of ['id', 'name', 'unit', 'portionDesc', 'source'] as const) {
        expect(typeof f[k], `${f.id}.${k}`).toBe('string'); expect(f[k]!.length).toBeGreaterThan(0)
      }
      expect(typeof f.carbsPerPortion).toBe('number'); expect(Number.isFinite(f.carbsPerPortion)).toBe(true)
      expect(f.builtin).toBe(true)
      expect(f.portionDesc).toContain('克')
    }
  })
  it('regression values for rice and mantou', () => {
    expect(BUILTIN_FOODS.find(f => f.id === 'rice')!.carbsPerPortion).toBe(38.9)
    expect(BUILTIN_FOODS.find(f => f.id === 'mantou')!.carbsPerPortion).toBe(47.0)
  })
  it('mealFromItems rounds half portions to 1 decimal', () => {
    const f = { id: 'f', name: 'F', unit: '个', portionDesc: '', carbsPerPortion: 20.3, absorptionMin: 180, builtin: false } as const
    const r = mealFromItems([{ food: f, portions: 0.5 }])
    expect(r.items[0].carbs).toBe(10.2)
    expect(r.totalCarbs).toBe(10.2)
  })
  it('absorption tiers follow the rule', () => {
    const tier = (id: string) => BUILTIN_FOODS.find(f => f.id === id)!.absorptionMin
    for (const id of ['rice-congee', 'millet-congee', 'cola', 'cake']) expect(tier(id)).toBe(120)
    for (const id of ['rice', 'mantou', 'bread', 'apple', 'milk', 'yogurt', 'noodles']) expect(tier(id)).toBe(180)
    for (const id of ['jiaozi-pork-cabbage', 'baozi-pork', 'youtiao', 'oatmeal']) expect(tier(id)).toBe(270)
  })
  it('a rich dish makes the whole meal slow', () => {
    const rice = { id: 'r', name: 'R', unit: '碗', portionDesc: '', carbsPerPortion: 40, absorptionMin: 180, builtin: false } as const
    const dish = { id: 'd', name: 'D', unit: '份', portionDesc: '', carbsPerPortion: 2, absorptionMin: 180, builtin: false, rich: true } as const
    expect(mealFromItems([{ food: rice, portions: 1 }, { food: dish, portions: 1 }]).absorptionMin).toBe(270)
    expect(mealFromItems([{ food: rice, portions: 1 }]).absorptionMin).toBe(180)
  })
  it('without rich items the weighted rule is unchanged', () => {
    const a = { id: 'a', name: 'A', unit: '碗', portionDesc: '', carbsPerPortion: 40, absorptionMin: 180, builtin: false } as const
    const b = { ...a, id: 'b', carbsPerPortion: 20, absorptionMin: 120 } as const
    expect(mealFromItems([{ food: a, portions: 1 }, { food: b, portions: 1 }]).absorptionMin).toBe(160)
  })
  it('every builtin food has a category', () => {
    for (const f of BUILTIN_FOODS) expect(['主食', '菜', '水果', '奶', '零食', '调料'], f.id).toContain(f.category)
  })
  it('builtin rich flags are pinned', () => {
    const rich = BUILTIN_FOODS.filter(f => f.rich).map(f => f.id).sort()
    expect(rich).toEqual(['baozi-pork', 'baozi-sanxian', 'croissant', 'instant-noodles', 'jiaozi-pork-cabbage', 'potato-chips', 'spring-roll', 'youbing', 'youtiao'])
    expect(BUILTIN_FOODS.find(f => f.id === 'rice')!.rich).toBeUndefined()
  })
})

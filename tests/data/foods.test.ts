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
  it('dishes and condiments are present and well-formed', () => {
    const dishes = BUILTIN_FOODS.filter(f => f.category === '菜')
    const condiments = BUILTIN_FOODS.filter(f => f.category === '调料')
    expect(dishes.length).toBeGreaterThanOrEqual(25)
    expect(condiments.length).toBeGreaterThanOrEqual(6)
    expect(new Set(BUILTIN_FOODS.map(f => f.id)).size).toBe(BUILTIN_FOODS.length)
    for (const f of [...dishes, ...condiments]) {
      expect(f.id, f.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(f.portionDesc, f.id).toContain('克')
      expect(f.source, f.id).toMatch(/nlc\.chinanutri\.cn\/fq\/foodinfo\/\d+\.html/)
      expect(Math.round(f.carbsPerPortion * 10) / 10, f.id).toBe(f.carbsPerPortion)
    }
    for (const d of dishes) {
      expect(d.source, d.id).toContain('按常见做法估算')
      expect(d.portionDesc, d.id).toMatch(/^1 人份，约 \d+ 克/)
      expect(d.absorptionMin, d.id).toBe(180)
    }
    const sugarTsp = BUILTIN_FOODS.find(f => f.id === 'sugar-tsp')!
    expect(sugarTsp.category).toBe('调料')
    expect(sugarTsp.carbsPerPortion).toBeGreaterThanOrEqual(4.5)
    expect(sugarTsp.carbsPerPortion).toBeLessThanOrEqual(5.1)
    expect(sugarTsp.absorptionMin).toBe(120)
    const sugarTbsp = BUILTIN_FOODS.find(f => f.id === 'sugar-tbsp')!
    expect(sugarTbsp.carbsPerPortion).toBeGreaterThanOrEqual(13.5)
    expect(sugarTbsp.carbsPerPortion).toBeLessThanOrEqual(15.1)
    // 蚝油 is not on the nlc.chinanutri.cn platform, so it is deliberately absent
    for (const id of ['rock-sugar', 'starch-tbsp', 'tomato-paste', 'ketchup', 'sweet-bean-sauce', 'dark-soy-sauce'])
      expect(BUILTIN_FOODS.find(f => f.id === id)?.category, id).toBe('调料')
  })
  it('sweet dishes carry the sugar hint', () => {
    for (const id of ['sweet-sour-ribs', 'yuxiang-pork', 'braised-pork-belly', 'cola-chicken-wings', 'braised-fish']) {
      const d = BUILTIN_FOODS.find(f => f.id === id)
      expect(d?.category, id).toBe('菜')
      expect(d?.hint, id).toContain('白糖')
    }
    expect(BUILTIN_FOODS.find(f => f.id === 'stir-fried-greens')?.hint).toBeUndefined()
  })
  it('every dish cooked with white or rock sugar carries the sugar hint', () => {
    const sugared = BUILTIN_FOODS.filter(f => f.category === '菜' && /foodinfo\/(1448|1450)\.html/.test(f.source!))
    expect(sugared.map(f => f.id)).toEqual(expect.arrayContaining(['beef-potato-stew', 'tomato-beef-brisket']))
    for (const d of sugared) expect(d.hint, d.id).toContain('白糖')
  })
  it('the two tomato sauces are both found as 番茄酱 and told apart', () => {
    const paste = BUILTIN_FOODS.find(f => f.id === 'tomato-paste')!
    const ketchup = BUILTIN_FOODS.find(f => f.id === 'ketchup')!
    expect(paste.name).toBe('番茄酱（浓缩罐装，不加糖）')
    expect(ketchup.name).toBe('番茄酱（瓶装挤的，番茄沙司）')
    expect(paste.hint).toBe('家里挤的瓶装番茄酱请选"番茄酱（瓶装挤的，番茄沙司）"')
    expect(paste.hint).toContain(ketchup.name)
    expect(ketchup.hint).toBeUndefined()
  })
  it('bone-in dishes state the raw bone-in grams the recipe is based on', () => {
    for (const id of ['sweet-sour-ribs', 'cola-chicken-wings', 'ribs-potato-stew', 'corn-ribs-soup']) {
      const d = BUILTIN_FOODS.find(f => f.id === id)!
      const m = d.portionDesc.match(/^1 人份，约 (\d+) 克生(排骨|鸡翅)（带骨/)
      expect(m, `${id}: ${d.portionDesc}`).not.toBeNull()
      expect(d.source, id).toContain(`${m![2]} ${m![1]} g（带骨`)
    }
  })
  it('builtin rich flags are pinned', () => {
    const rich = BUILTIN_FOODS.filter(f => f.rich).map(f => f.id).sort()
    expect(rich).toEqual([
      'baozi-pork', 'baozi-sanxian', 'beef-potato-stew', 'braised-eggplant', 'braised-fish', 'braised-pork-belly',
      'cola-chicken-wings', 'croissant', 'di-san-xian', 'dry-fried-green-beans', 'instant-noodles', 'jiaozi-pork-cabbage',
      'chive-egg', 'corn-ribs-soup',
      'kung-pao-chicken', 'mapo-tofu', 'minced-pork-eggplant', 'muxu-pork', 'pork-vermicelli-stew', 'potato-chips',
      'ribs-potato-stew', 'spring-roll', 'steamed-fish', 'sweet-sour-ribs', 'tomato-beef-brisket', 'twice-cooked-pork',
      'youbing', 'youtiao', 'yuxiang-pork'].sort())
    for (const id of ['tomato-egg', 'green-pepper-pork', 'stir-fried-greens', 'cucumber-salad', 'steamed-egg-custard'])
      expect(BUILTIN_FOODS.find(f => f.id === id)!.rich, id).toBeUndefined()
    expect(BUILTIN_FOODS.find(f => f.id === 'rice')!.rich).toBeUndefined()
  })
})

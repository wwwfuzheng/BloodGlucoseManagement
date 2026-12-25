import { describe, it, expect } from 'vitest'
import {
  addPortion, BUILTIN_FOODS, byGrams, byPortions, mealFromItems, mealItemText, pickedFromMeal,
} from '../../src/data/foods'
import type { Food } from '../../src/data/schema'

describe('foods', () => {
  it('builtin food library is sane', () => {
    expect(BUILTIN_FOODS.length).toBeGreaterThanOrEqual(30)
    expect(new Set(BUILTIN_FOODS.map(f => f.id)).size).toBe(BUILTIN_FOODS.length)
    for (const f of BUILTIN_FOODS) {
      expect(f.carbsPerPortion).toBeGreaterThan(0); expect([60, 120, 180, 270]).toContain(f.absorptionMin)
      expect(f.source).toMatch(/中国食物成分表|包装标签/)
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
    for (const id of ['glucose', 'sugar-water', 'sugar-cube', 'hard-candy', 'cola', 'sprite', 'sports-drink']) expect(tier(id)).toBe(60)
    for (const id of ['rice-congee', 'millet-congee', 'cake']) expect(tier(id)).toBe(120)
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
    for (const f of BUILTIN_FOODS) expect(['快速升糖', '主食', '菜', '水果', '奶', '零食', '调料'], f.id).toContain(f.category)
  })
  it('quick sugars', () => {
    const get = (id: string) => BUILTIN_FOODS.find(f => f.id === id)
    const ids = ['glucose', 'sugar-water', 'sugar-cube', 'hard-candy', 'cola', 'sprite', 'sports-drink',
      'honey', 'orange-juice', 'biscuit', 'soda-cracker']
    for (const id of ids) expect(get(id)?.category, id).toBe('快速升糖')
    expect(BUILTIN_FOODS.filter(f => f.category === '快速升糖').map(f => f.id).sort()).toEqual([...ids].sort())
    for (const id of ['honey', 'orange-juice']) {
      expect(get(id)!.absorptionMin, id).toBe(120)
      expect(get(id)!.hint, id).toBe('含果糖多，比葡萄糖升得慢一些')
    }
    for (const id of ['biscuit', 'soda-cracker']) {
      expect(get(id)!.absorptionMin, id).toBe(180)
      expect(get(id)!.hint, id).toBe('比糖水升得慢，低得厉害时先喝糖水或吃葡萄糖')
    }
    expect(get('glucose')!.hint).toBe('看包装上每片 / 每袋几克')
    expect(get('glucose')!.portionDesc).toMatch(/每份 \d+ 克/)
    for (const id of ids) {
      const f = get(id)!
      expect(Math.round(f.carbsPerPortion * 10) / 10, id).toBe(f.carbsPerPortion)
      // 出处：成分表详情页，或写明的包装标签
      expect(f.source, id).toMatch(/nlc\.chinanutri\.cn\/fq\/foodinfo\/\d+\.html|^包装标签：/)
    }
    // 调料里的白糖、冰糖不动
    for (const id of ['sugar-tsp', 'sugar-tbsp', 'rock-sugar']) {
      expect(get(id)!.category, id).toBe('调料')
      expect(get(id)!.absorptionMin, id).toBe(120)
    }
  })
  it('sugary drinks warn that zero-sugar versions do not raise glucose', () => {
    const hint = (id: string) => BUILTIN_FOODS.find(f => f.id === id)!.hint
    for (const id of ['cola', 'sprite', 'sports-drink']) expect(hint(id), id).toContain('无糖')
    expect(hint('cola')).toBe('要喝含糖的，零度、无糖的不能升血糖')
    expect(hint('sprite')).toBe('要喝含糖的，零度、无糖的不能升血糖')
    expect(hint('sports-drink')).toBe('电解质水多数无糖，要选含糖的')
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
  it('boiled and fried eggs are there and found by 鸡蛋', () => {
    for (const [id, name] of [['boiled-egg', '煮鸡蛋'], ['fried-egg', '煎鸡蛋']] as const) {
      const f = BUILTIN_FOODS.find(x => x.id === id)!
      expect(f.name).toBe(name)
      expect(f.carbsPerPortion).toBe(1.4)
      expect(f.aliases).toContain('鸡蛋')
      expect(f.rich).toBeUndefined()
    }
  })
  it('sweet dishes carry the sugar hint', () => {
    for (const id of ['sweet-sour-ribs', 'yuxiang-pork', 'braised-pork-belly', 'cola-chicken-wings', 'braised-fish']) {
      const d = BUILTIN_FOODS.find(f => f.id === id)
      expect(d?.category, id).toBe('菜')
      expect(d?.hint, id).toContain('白糖')
    }
    const sweet = BUILTIN_FOODS.filter(f => f.category === '菜' && f.hint?.includes('白糖'))
    expect(sweet.length).toBe(23)
    for (const d of sweet) expect(d.hint, d.id).toBe('做得偏甜，可以另外加"白糖（小勺）"')
    expect(BUILTIN_FOODS.some(f => f.name === '白糖（小勺）')).toBe(true)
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
  it('there are at least 70 dishes, each with a short, clean alias list', () => {
    const dishes = BUILTIN_FOODS.filter(f => f.category === '菜')
    expect(dishes.length).toBeGreaterThanOrEqual(70)
    for (const d of dishes) {
      expect(Array.isArray(d.aliases), d.id).toBe(true)
      expect(d.aliases!.length, d.id).toBeGreaterThanOrEqual(1)
      expect(d.aliases!.length, d.id).toBeLessThanOrEqual(6)
      expect(new Set(d.aliases).size, d.id).toBe(d.aliases!.length)
      for (const a of d.aliases!) {
        expect(a.length, d.id).toBeGreaterThan(0)
        expect(a.trim(), d.id).toBe(a)
        expect(a, d.id).not.toBe(d.name)
      }
    }
  })
  it('every everyday vegetable finds at least one dish by name or alias', () => {
    const dishes = BUILTIN_FOODS.filter(f => f.category === '菜')
    const hits = (q: string) => dishes.filter(d => d.name.includes(q) || (d.aliases ?? []).some(a => a.includes(q)))
    const brief = ('菠菜 生菜 油麦菜 空心菜 娃娃菜 小白菜 菜心 茼蒿 芹菜 包菜 西兰花 菜花 莴笋 蒜薹 西葫芦 冬瓜 南瓜 苦瓜 丝瓜 ' +
      '黄瓜 茄子 番茄 西红柿 土豆 胡萝卜 白萝卜 莲藕 芋头 洋葱 青椒 豆角 四季豆 荷兰豆 毛豆 豇豆 豆芽 香菇 金针菇 木耳 ' +
      '海带 秋葵 芦笋 竹笋 韭菜 山药 豆腐').split(' ')
    // the brief's other targets, and common other names for them
    const more = '苋菜 芥蓝 卷心菜 圆白菜 紫甘蓝 花菜 平菇 杏鲍菇 尖椒 千张 豆皮 腐竹 油菜 马铃薯 板栗南瓜'.split(' ')
    for (const v of [...brief, ...more]) expect(hits(v).length, v).toBeGreaterThan(0)
  })
  it('staples carry their common other names', () => {
    const al = (id: string) => BUILTIN_FOODS.find(f => f.id === id)!.aliases ?? []
    expect(al('potato')).toContain('马铃薯')
    expect(al('sweet-potato')).toEqual(expect.arrayContaining(['地瓜', '番薯']))
    expect(al('corn')).toContain('苞米')
    expect(al('yam').length).toBeGreaterThan(0)
  })
  it('dishes state their cooking oil, and 15 g of oil alone makes a dish rich', () => {
    // written before the oil rule; their sources are left unchanged
    const legacy = ['tomato-egg', 'hot-sour-potato-shreds', 'green-pepper-pork', 'kung-pao-chicken', 'sweet-sour-ribs',
      'braised-pork-belly', 'twice-cooked-pork', 'cola-chicken-wings', 'stir-fried-greens', 'vinegar-cabbage',
      'pork-vermicelli-stew', 'beef-potato-stew', 'tomato-beef-brisket', 'steamed-fish', 'braised-fish', 'chive-egg',
      'cucumber-salad', 'ribs-potato-stew', 'garlic-broccoli', 'stir-fried-bean-sprouts', 'muxu-pork',
      'steamed-egg-custard', 'cabbage-tofu-stew', 'stir-fried-yam', 'corn-ribs-soup']
    const dishes = BUILTIN_FOODS.filter(f => f.category === '菜')
    for (const d of dishes) {
      const m = d.source!.match(/食用油约? ?(\d+(?:\.\d+)?) g/)
      if (!legacy.includes(d.id)) expect(m, d.id).not.toBeNull()
      if (m && Number(m[1]) >= 15) expect(d.rich, d.id).toBe(true)
    }
  })
  it('starchy vegetable dishes name the vegetable in the portion', () => {
    const cases = [['steamed-pumpkin', '南瓜'], ['steamed-chestnut-pumpkin', '南瓜'], ['stir-fried-lotus-root', '藕'],
      ['taro-pork', '芋头'], ['carrot-shreds', '胡萝卜'], ['edamame-pork', '毛豆'], ['garlic-scape-pork', '蒜薹']]
    for (const [id, veg] of cases) {
      const d = BUILTIN_FOODS.find(f => f.id === id)
      expect(d?.category, id).toBe('菜')
      expect(d!.portionDesc, id).toMatch(new RegExp(`${veg}[^，]*\\d+ 克|\\d+ 克[^，]*${veg}`))
    }
  })
  it('plain pumpkin points to the floury chestnut pumpkin, which has more carbs', () => {
    const plain = BUILTIN_FOODS.find(f => f.id === 'steamed-pumpkin')!
    const chestnut = BUILTIN_FOODS.find(f => f.id === 'steamed-chestnut-pumpkin')!
    expect(plain.hint).toContain(chestnut.name)
    expect(chestnut.carbsPerPortion).toBeGreaterThan(plain.carbsPerPortion)
    expect(plain.source).toContain('foodinfo/426.html')
    expect(chestnut.source).toContain('foodinfo/435.html')
  })
  it('okra uses the midpoint of its two platform records and says so', () => {
    const okra = BUILTIN_FOODS.find(f => f.id === 'blanched-okra')!
    expect(okra.carbsPerPortion).toBe(14.7)
    expect(okra.hint).toBe('成分表里秋葵有两组数据，这里取中间值，仅供参考')
    expect(okra.source).toContain('foodinfo/416.html')
    expect(okra.source).toContain('foodinfo/412.html')
    expect(okra.source).toContain('416（6.2 g/100 g）与 412（11.0 g/100 g）取中间值 8.6 g/100 g')
  })
  it('aliases avoid misleading matches', () => {
    const dishes = BUILTIN_FOODS.filter(f => f.category === '菜')
    const hits = (q: string) => dishes.filter(d => d.name.includes(q) || (d.aliases ?? []).some(a => a.includes(q))).map(d => d.id)
    expect(BUILTIN_FOODS.find(f => f.id === 'steamed-pumpkin')!.aliases).not.toContain('老南瓜')
    expect(hits('南瓜')).toEqual(expect.arrayContaining(['steamed-pumpkin', 'steamed-chestnut-pumpkin']))
    expect(hits('笋')).not.toContain('carrot-shreds')
    expect(hits('红萝卜')).toContain('carrot-shreds')
    expect(hits('干豆腐')).toContain('tofu-skin-salad')
  })
  it('dumplings are searchable as 饺子/水饺 and the chestnut pumpkin warns about sweetness', () => {
    expect(BUILTIN_FOODS.find(f => f.id === 'jiaozi-pork-cabbage')!.aliases).toEqual(['饺子', '水饺'])
    expect(BUILTIN_FOODS.find(f => f.id === 'steamed-chestnut-pumpkin')!.hint)
      .toBe('板栗南瓜、贝贝南瓜往往更面更甜，实际碳水可能更高，仅供参考')
  })
  it('builtin rich flags are pinned', () => {
    const rich = BUILTIN_FOODS.filter(f => f.rich).map(f => f.id).sort()
    expect(rich).toEqual([
      'beef-potato-stew', 'braised-eggplant', 'braised-fish', 'braised-pork-belly',
      'cola-chicken-wings', 'di-san-xian', 'dry-fried-green-beans', 'instant-noodles', 'jiaozi-pork-cabbage',
      'chive-egg', 'corn-ribs-soup',
      'kung-pao-chicken', 'mapo-tofu', 'minced-pork-eggplant', 'muxu-pork', 'pork-vermicelli-stew', 
      'ribs-potato-stew', 'spring-roll', 'steamed-fish', 'sweet-sour-ribs', 'tomato-beef-brisket', 'twice-cooked-pork',
      'youbing', 'yuxiang-pork',
      'dry-pot-cauliflower', 'taro-pork', 'edamame-pork', 'cowpea-pork', 'braised-bamboo-shoots', 'tiger-skin-peppers',
      'tofu-skin-salad'].sort())
    for (const id of ['tomato-egg', 'green-pepper-pork', 'stir-fried-greens', 'cucumber-salad', 'steamed-egg-custard',
      'steamed-pumpkin', 'stir-fried-lotus-root', 'garlic-scape-pork', 'radish-beef-brisket', 'yuba-salad'])
      expect(BUILTIN_FOODS.find(f => f.id === id)!.rich, id).toBeUndefined()
    expect(BUILTIN_FOODS.find(f => f.id === 'rice')!.rich).toBeUndefined()
    // O9: fat per portion < 15 g and meat share < 40 %, so these are slow by their own tier only
    for (const id of ['baozi-pork', 'baozi-sanxian', 'youtiao', 'croissant', 'potato-chips']) {
      const f = BUILTIN_FOODS.find(x => x.id === id)!
      expect(f.rich, id).toBeUndefined()
      expect(f.absorptionMin, id).toBe(270)
    }
  })
})

describe('按克重填写', () => {
  const get = (id: string) => BUILTIN_FOODS.find(f => f.id === id)!
  const plain: Food = { id: 'p', name: '自己加的', unit: '个', portionDesc: '每个', carbsPerPortion: 20, absorptionMin: 180, builtin: false }

  it('200 克米饭按每份 150 克换算，克数跟着记进这一餐', () => {
    const m = mealFromItems([byGrams(get('rice'), 200)])
    expect(m.totalCarbs).toBe(51.9)
    expect(m.items[0]).toMatchObject({ foodId: 'rice', name: '米饭', grams: 200, carbs: 51.9 })
    expect(mealFromItems([{ food: get('rice'), portions: 1 }]).items[0]).not.toHaveProperty('grams')
  })
  it('克重和份数可以混在一餐里', () => {
    expect(mealFromItems([byGrams(get('rice'), 150), { food: get('mantou'), portions: 1 }]).totalCarbs).toBe(85.9)
  })
  it('0 克等于没吃', () => {
    expect(byGrams(get('rice'), 0)).toMatchObject({ portions: 0, grams: 0 })
  })
  it('切回按份时保留一位小数并去掉克数', () => {
    expect(byPortions(get('rice'), 200 / 150)).toEqual({ food: get('rice'), portions: 1.3 })
  })
  it('再加一份：按份的加 1，按克的加一份的克数', () => {
    expect(addPortion({ food: get('rice'), portions: 1 })).toEqual({ food: get('rice'), portions: 2 })
    expect(addPortion(byGrams(get('rice'), 100))).toMatchObject({ grams: 250, portions: 250 / 150 })
  })
  it('记录再打开时还是按克；食物没有每份克数时退回份数', () => {
    const items = mealFromItems([byGrams(get('rice'), 200), { food: get('mantou'), portions: 1 }]).items
    expect(pickedFromMeal(items, BUILTIN_FOODS)).toEqual([byGrams(get('rice'), 200), { food: get('mantou'), portions: 1 }])
    const weighed = mealFromItems([byGrams({ ...plain, gramsPerPortion: 80 }, 120)]).items
    expect(pickedFromMeal(weighed, [plain])).toEqual([{ food: plain, portions: 1.5 }])
  })
  it('有找不到的食物，或没选过食物时，不能按食物打开', () => {
    expect(pickedFromMeal([{ foodId: 'gone', name: '旧食物', portions: 1, carbs: 10 }], BUILTIN_FOODS)).toBeUndefined()
    expect(pickedFromMeal([{ name: '手动记录', portions: 1, carbs: 10 }], BUILTIN_FOODS)).toBeUndefined()
    expect(pickedFromMeal([], BUILTIN_FOODS)).toBeUndefined()
  })
  it('记录里写出克重', () => {
    expect(mealItemText({ name: '米饭', portions: 1.33, carbs: 51.9, grams: 200 })).toBe('米饭 200 克')
    expect(mealItemText({ name: '米饭', portions: 1, carbs: 38.9 })).toBe('米饭')
  })
  it('内置食物都有每份克数，和份量说明、出处一致', () => {
    for (const f of BUILTIN_FOODS) {
      expect(f.gramsPerPortion, f.id).toBeGreaterThan(0)
      expect(f.portionDesc, f.id).toMatch(new RegExp(`(^|\\D)${f.gramsPerPortion} 克`))
      const cited = f.source!.match(/份量按 ([\d.]+) (?:g|mL)/)
      if (cited) expect(f.gramsPerPortion, f.id).toBe(Number(cited[1]))
      // 碳水不可能比食物本身还重
      expect(f.carbsPerPortion, f.id).toBeLessThanOrEqual(f.gramsPerPortion!)
    }
  })
  it('生熟、带骨、带皮会填错的食物都写明称的是什么', () => {
    for (const id of ['noodles', 'dried-noodles']) {
      expect(get(id).weighNote, id).toContain('没煮的')
      expect(get(id).weighNote, id).toContain('别直接填')
    }
    expect(get('oatmeal').weighNote).toContain('干')
    expect(get('instant-noodles').weighNote).toContain('没泡')
    expect(get('rice').weighNote).toContain('煮熟')
    expect(get('corn').weighNote).toContain('不算棒子')
    expect(get('corn-ribs-soup').weighNote).toContain('不算玉米棒子') // 出处只算了玉米粒
    expect(get('jiaozi-pork-cabbage').weighNote).toContain('没写明是煮前还是煮后')
    expect(get('strawberry').weighNote).toBe('填去蒂后的重量')
    expect(get('sugar-water').weighNote).toContain('不算水')
    for (const f of BUILTIN_FOODS) {
      if (/可食部|去皮|去壳/.test(f.portionDesc)) expect(f.weighNote, f.id).toMatch(/去皮|去核|去壳|去蒂|能吃的|不算棒子/)
      if (/带骨/.test(f.portionDesc)) expect(f.weighNote, f.id).toContain('连骨头')
      if (/鱼骨/.test(f.portionDesc)) expect(f.weighNote, f.id).toContain('不算骨头')
      if (/汤/.test(f.portionDesc) && f.category === '菜') expect(f.weighNote, f.id).toContain('连汤')
      if (f.category === '菜') expect(f.weighNote, f.id).toMatch(/做好|去皮|去壳/)
    }
  })
  it('生重和做好后都写了的菜，用做好后的重量', () => {
    expect(['sweet-sour-ribs', 'cola-chicken-wings', 'ribs-potato-stew', 'corn-ribs-soup'].map(id => get(id).gramsPerPortion))
      .toEqual([130, 130, 240, 300])
  })
})

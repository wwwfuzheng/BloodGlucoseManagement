// Absorption tier rule (applied to every item in src/assets/foods.json; spec 8.2):
//   60 very fast: 快速升糖 that is mostly glucose/sucrose and fat-free - 葡萄糖, 白糖水, 方糖, 硬糖, 可乐, 雪碧, 运动饮料
//  120 fast:   liquids, sugars and porridge - 粥, 含糖饮料, 糖果/甜点 (cake, chocolate, ice cream, mooncake);
//              also 蜂蜜 and 橙汁 in 快速升糖 (much of their sugar is fructose, slower than glucose)
//  180 medium: ordinary staples, whole fruit, plain dairy - 米饭, 馒头, 白面包, 面条, 饼/烙饼, 年糕, 整个水果,
//              纯牛奶, 酸奶 (incl. sweetened), 豆浆, 薯类, 饼干 (饼干/苏打饼干 sit in 快速升糖 but stay 180)
//  270 slow:   high-fat / high-protein / high-fibre or meat-filled - 油条, 肉馅包子/饺子, 油酥烧饼, 春卷,
//              油炸方便面, 牛角面包, 燕麦片, 薯片
import foodsJson from '../assets/foods.json'
import type { Food, MealItem } from './schema'
import { mealAbsorptionMin } from '../engine/carbs'

export const BUILTIN_FOODS: Food[] = foodsJson as Food[]

/** 选好的一种食物。碳水只按 portions 算；grams 只记住用户按克填的数 */
export interface PickedFood { food: Food; portions: number; grams?: number }

/** 按克重填：换算成份数。食物必须有每份克数 */
export function byGrams(food: Food, grams: number): PickedFood {
  return { food, portions: grams / food.gramsPerPortion!, grams }
}
/** 改回按份：保留一位小数（和步进器显示的一样） */
export function byPortions(food: Food, portions: number): PickedFood {
  return { food, portions: Math.round(portions * 10) / 10 }
}
export function addPortion(item: PickedFood): PickedFood {
  return item.grams !== undefined
    ? byGrams(item.food, item.grams + item.food.gramsPerPortion!)
    : { ...item, portions: item.portions + 1 }
}
/** 把记录里的明细还原成可编辑的食物；没选过食物，或有食物已经找不到时返回 undefined */
export function pickedFromMeal(items: MealItem[], foods: Food[]): PickedFood[] | undefined {
  const out: PickedFood[] = []
  for (const i of items) {
    const food = foods.find(f => f.id === i.foodId)
    if (!food) return undefined
    out.push(i.grams !== undefined && food.gramsPerPortion ? byGrams(food, i.grams) : { food, portions: i.portions })
  }
  return out.length ? out : undefined
}
export function mealItemText(i: MealItem): string {
  return i.grams !== undefined ? `${i.name} ${i.grams} 克` : i.name
}

export function mealFromItems(items: PickedFood[]): { items: MealItem[]; totalCarbs: number; absorptionMin: number } {
  const mealItems: MealItem[] = items.map(({ food, portions, grams }) => ({
    foodId: food.id, name: food.name, portions, carbs: Math.round(food.carbsPerPortion * portions * 10) / 10,
    ...(grams !== undefined ? { grams } : {}),
  }))
  const totalCarbs = Math.round(mealItems.reduce((s, it) => s + it.carbs, 0) * 10) / 10
  const weighted = mealAbsorptionMin(items.map(({ food }, i) => ({ carbs: mealItems[i].carbs, absorptionMin: food.absorptionMin })))
  // 高油/高蛋白的菜会拖慢整餐吸收，即使它自己几乎没有碳水
  const absorptionMin = items.some(i => i.food.rich) ? Math.max(weighted, 270) : weighted
  return { items: mealItems, totalCarbs, absorptionMin }
}

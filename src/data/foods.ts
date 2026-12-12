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

export function mealFromItems(items: { food: Food; portions: number }[]): { items: MealItem[]; totalCarbs: number; absorptionMin: number } {
  const mealItems: MealItem[] = items.map(({ food, portions }) => ({
    foodId: food.id, name: food.name, portions, carbs: Math.round(food.carbsPerPortion * portions * 10) / 10,
  }))
  const totalCarbs = Math.round(mealItems.reduce((s, it) => s + it.carbs, 0) * 10) / 10
  const weighted = mealAbsorptionMin(items.map(({ food }, i) => ({ carbs: mealItems[i].carbs, absorptionMin: food.absorptionMin })))
  // 高油/高蛋白的菜会拖慢整餐吸收，即使它自己几乎没有碳水
  const absorptionMin = items.some(i => i.food.rich) ? Math.max(weighted, 270) : weighted
  return { items: mealItems, totalCarbs, absorptionMin }
}

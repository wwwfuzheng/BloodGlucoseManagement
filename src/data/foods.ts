// Absorption tier rule (applied to every item in src/assets/foods.json; spec 8.2):
//  120 fast:   liquids, sugars and porridge - 粥, 含糖饮料, 糖果/甜点 (cake, chocolate, ice cream, mooncake)
//  180 medium: ordinary staples, whole fruit, plain dairy - 米饭, 馒头, 白面包, 面条, 饼/烙饼, 年糕, 整个水果,
//              纯牛奶, 酸奶 (incl. sweetened), 豆浆, 薯类, 饼干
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
  const absorptionMin = mealAbsorptionMin(items.map(({ food }, i) => ({ carbs: mealItems[i].carbs, absorptionMin: food.absorptionMin })))
  return { items: mealItems, totalCarbs, absorptionMin }
}

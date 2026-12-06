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

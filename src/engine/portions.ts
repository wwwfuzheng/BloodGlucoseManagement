import type { FoodPortion } from './types'

/** 把碳水克数换算成主食份量文案，如 "≈ 1.5 碗米饭 / 1 个馒头"；全部为 0 时返回 '' */
export function portionText(carbs: number, staples: FoodPortion[]): string {
  const items: string[] = []
  for (const s of staples) {
    const n = Math.round(carbs / s.carbsPerPortion * 2) / 2
    if (n === 0) continue
    items.push(`${n} ${s.unit}${s.name}`)
  }
  return items.length ? `≈ ${items.join(' / ')}` : ''
}

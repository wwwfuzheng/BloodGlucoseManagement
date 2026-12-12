/** 碳水吸收时长预设（分钟），spec §8.2 */
export const ABSORPTION = { veryFast: 60, fast: 120, medium: 180, slow: 270 } as const

/**
 * 碳水累计吸收比例 F(t)，三角速率 S 曲线。
 * t 为餐后分钟数，T 为总吸收时长。
 */
export function absorbedFraction(tMin: number, T: number): number {
  if (tMin <= 0) return 0
  if (tMin >= T) return 1
  if (tMin < T / 2) return 2 * (tMin / T) ** 2
  return 1 - 2 * (1 - tMin / T) ** 2
}

/** 一餐的吸收时长：按碳水加权平均；碳水总和为 0 时返回 180 */
export function mealAbsorptionMin(items: { carbs: number; absorptionMin: number }[]): number {
  const total = items.reduce((s, it) => s + it.carbs, 0)
  if (total === 0) return 180
  return items.reduce((s, it) => s + it.carbs * it.absorptionMin, 0) / total
}

import type { Food } from '../data/schema'

const IDS = ['glucose', 'cola', 'honey']
/** 内置葡萄糖每份是 5 克产品（片或粉）：葡萄糖按克数说，不说份 */
const GLUCOSE_PRODUCT_GRAMS_PER_PORTION = 5

function fmtPortions(n: number): string {
  const whole = Math.floor(n)
  const half = n - whole >= 0.5
  if (whole === 0) return '½'
  return half ? `${whole}½` : String(whole)
}

/**
 * 约等于多少克快糖：依次取 葡萄糖、可乐、蜂蜜（缺的跳过），为 0 的跳过。
 * 葡萄糖写成产品克数（"葡萄糖约 16 克"），其余按份数、0.5 取整（"可乐 ½ 罐"）。
 */
export function quickEquivalents(grams: number, foods: Food[]): string {
  const parts: string[] = []
  for (const id of IDS) {
    const f = foods.find(x => x.id === id)
    if (!f || !(f.carbsPerPortion > 0)) continue
    const name = f.name.replace(/（.*）/, '')
    if (id === 'glucose') {
      const g = Math.round(grams / f.carbsPerPortion * GLUCOSE_PRODUCT_GRAMS_PER_PORTION)
      if (g > 0) parts.push(`${name}约 ${g} 克`)
      continue
    }
    const n = Math.round(grams / f.carbsPerPortion * 2) / 2
    if (n <= 0) continue
    parts.push(`${name} ${fmtPortions(n)} ${f.unit}`)
  }
  return parts.join('、')
}

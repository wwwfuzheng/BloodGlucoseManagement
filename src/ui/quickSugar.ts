import type { Food } from '../data/schema'

const IDS = ['glucose', 'cola', 'honey']

function fmtPortions(n: number): string {
  const whole = Math.floor(n)
  const half = n - whole >= 0.5
  if (whole === 0) return '½'
  return half ? `${whole}½` : String(whole)
}

/** 约等于多少克快糖：依次取 葡萄糖、可乐、蜂蜜（缺的跳过），份数按 0.5 取整，为 0 的跳过 */
export function quickEquivalents(grams: number, foods: Food[]): string {
  const parts: string[] = []
  for (const id of IDS) {
    const f = foods.find(x => x.id === id)
    if (!f || !(f.carbsPerPortion > 0)) continue
    const n = Math.round(grams / f.carbsPerPortion * 2) / 2
    if (n <= 0) continue
    parts.push(`${f.name.replace(/（.*）/, '')} ${fmtPortions(n)} ${f.unit}`)
  }
  return parts.join('、')
}

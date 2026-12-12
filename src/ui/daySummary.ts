export type SummaryItem = { kind: 'dose'; units: number } | { kind: 'meal'; carbs: number } | { kind: 'exercise'; minutes: number } | { kind: 'bg' }

const fmt = (n: number): string => String(Math.round(n * 10) / 10)

/** 每天标题右侧的一句话汇总；值为 0 的部分省略 */
export function daySummary(items: SummaryItem[]): string {
  let units = 0, carbs = 0, bg = 0, minutes = 0
  for (const i of items) {
    if (i.kind === 'dose') units += i.units
    else if (i.kind === 'meal') carbs += i.carbs
    else if (i.kind === 'exercise') minutes += i.minutes
    else bg += 1
  }
  const parts: string[] = []
  if (units > 0) parts.push(`打针 ${fmt(units)} 单位`)
  if (carbs > 0) parts.push(`吃 ${fmt(carbs)} 克`)
  if (minutes > 0) parts.push(`运动 ${fmt(minutes)} 分钟`)
  if (bg > 0) parts.push(`血糖 ${bg} 次`)
  return parts.join(' · ')
}

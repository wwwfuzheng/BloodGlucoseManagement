import { showConfirmDialog } from 'vant'
import { farFromEstimate } from '../engine/bounds'

/** 碳水系数 / 敏感系数 与按习惯估算的值相差超过 2 倍时逐个确认；任何一个取消就返回 false */
export async function confirmNearEstimate(
  icr: number, isf: number, estimate: { icr: number; isf: number } | null | undefined,
): Promise<boolean> {
  const checks: [string, number, number | undefined][] = [['碳水系数', icr, estimate?.icr], ['敏感系数', isf, estimate?.isf]]
  for (const [name, value, est] of checks) {
    if (!farFromEstimate(value, est)) continue
    try {
      await showConfirmDialog({ message: `${name} 与按习惯估算的 ${est} 相差较大，确定吗？` })
    } catch {
      return false
    }
  }
  return true
}

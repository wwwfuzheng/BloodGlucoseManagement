import type { EpochMs, InsulinCatalog, InsulinId } from '../engine/types'
import { shortInsulinName } from './insulinLabel'

export interface CurveMarker { t: EpochMs; text: string }

/** 一位小数的误差：'+0.4' | '−1.3'（U+2212）| '0.0' */
export function fmtError(e: number): string {
  const s = Math.abs(e).toFixed(1)
  if (s === '0.0') return '0.0'
  return `${e > 0 ? '+' : '−'}${s}`
}

// 打针和吃饭常一起确认（吃饭时间可选现在 / 15 / 30 分钟后）：30 分钟内的标记合成一个，免得标签叠在一起被藏掉
const MERGE_MS = 30 * 60_000

/** 曲线底部的事件标记：速效打针与吃饭；长效、未知胰岛素不标。30 分钟内的合成一个，放在最早那个的时间上 */
export function curveMarkers(
  doses: { time: EpochMs; insulinId: InsulinId; units: number }[], meals: { time: EpochMs; totalCarbs: number }[],
  catalog: InsulinCatalog, from: EpochMs, to: EpochMs,
): CurveMarker[] {
  const out: CurveMarker[] = []
  for (const d of doses) {
    const def = catalog[d.insulinId]
    if (!def || def.role !== 'bolus' || d.time < from || d.time > to) continue
    out.push({ t: d.time, text: `${shortInsulinName(def)} ${d.units}` })
  }
  for (const m of meals) {
    if (m.time < from || m.time > to) continue
    out.push({ t: m.time, text: `吃 ${Math.round(m.totalCarbs)} 克` })
  }
  out.sort((a, b) => a.t - b.t)
  const merged: CurveMarker[] = []
  for (const m of out) {
    const g = merged[merged.length - 1]
    if (g && m.t - g.t <= MERGE_MS) g.text += ` · ${m.text}`
    else merged.push({ ...m })
  }
  return merged
}

/** 距上次读数多久：向下取整，'35 分钟' | '1 小时' | '2 小时 10 分' */
export function fmtSince(min: number): string {
  const m = Math.max(0, Math.floor(min))
  const h = Math.floor(m / 60)
  if (h === 0) return `${m} 分钟`
  return m % 60 === 0 ? `${h} 小时` : `${h} 小时 ${m % 60} 分`
}

/** 推算与动态血糖仪的对比摘要 */
export function statsLine(s: { count: number; meanError: number; mae: number }): string {
  const x = Math.abs(s.meanError).toFixed(1)
  const head = Math.abs(s.meanError) < 0.3 ? '预测和实际差不多'
    : s.meanError > 0 ? `预测平均比实际低 ${x}` : `预测平均比实际高 ${x}`
  return `最近 24 小时对比 ${s.count} 次：${head}，平均相差 ${s.mae.toFixed(1)}`
}

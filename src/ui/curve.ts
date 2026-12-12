import type { EpochMs, InsulinCatalog, InsulinId } from '../engine/types'
import { shortInsulinName } from './insulinLabel'

export interface CurveMarker { t: EpochMs; text: string }

/** 一位小数的误差：'+0.4' | '−1.3'（U+2212）| '0.0' */
export function fmtError(e: number): string {
  const s = Math.abs(e).toFixed(1)
  if (s === '0.0') return '0.0'
  return `${e > 0 ? '+' : '−'}${s}`
}

/** 曲线底部的事件标记：速效打针与吃饭；长效、未知胰岛素不标 */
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
  return out.sort((a, b) => a.t - b.t)
}

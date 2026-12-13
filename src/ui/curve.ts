import type { EpochMs, InsulinCatalog, InsulinId, Trend } from '../engine/types'
import { formatHHmm } from '../engine/time'
import type { CgmHorizonStat } from '../engine/timeline'
import type { CgmImportResult } from '../stores/cgm'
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

export const TREND_WORD: Record<Trend, string> = {
  upFast: '快升', up: '上升', flat: '平稳', down: '下降', downFast: '快降',
}

/** 对比摘要的前半句：误差 = 实际 − 预测，正数说明预测偏低 */
function errorHead(meanError: number): string {
  const x = Math.abs(meanError).toFixed(1)
  return Math.abs(meanError) < 0.3 ? '预测和实际差不多'
    : meanError > 0 ? `预测平均比实际低 ${x}` : `预测平均比实际高 ${x}`
}

/** 推算与动态血糖仪的对比摘要 */
export function statsLine(s: { count: number; meanError: number; mae: number }): string {
  return `最近 24 小时对比 ${s.count} 次：${errorHead(s.meanError)}，平均相差 ${s.mae.toFixed(1)}`
}

/** 和血糖仪读数的 1/2/3 小时对比，每个时间点一行 */
export function cgmStatsLines(stats: CgmHorizonStat[]): string[] {
  return stats.map(s => `${s.horizonMin / 60} 小时后（${s.count} 次）：${errorHead(s.meanError)}，平均相差 ${s.mae.toFixed(1)}`)
}

const pad2 = (n: number) => String(n).padStart(2, '0')
const fmtMdHm = (t: EpochMs) => {
  const d = new Date(t)
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${formatHHmm(t)}`
}

/** 导入血糖仪读数后的一行结果 */
export function cgmImportText(r: CgmImportResult): string {
  if (r.count > 0 && r.from !== undefined && r.to !== undefined) {
    let s = `已导入 ${r.count} 条，${fmtMdHm(r.from)} 到 ${fmtMdHm(r.to)}，其中新的 ${r.added} 条`
    if (r.skipped > 0) s += `，另有 ${r.skipped} 行没读懂`
    if (r.mgdl) s += '，已按 mg/dL 换算'
    return s
  }
  if (r.future > 0) return '时间都在未来，看一下手机时间或快捷指令里的日期格式'
  return '没读到血糖。先运行快捷指令「导出血糖」，再粘贴'
}

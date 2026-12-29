import { dawnEndMin } from '../engine/dawn'
import type { DawnPoint, DawnRise, Params } from '../engine/types'
import { clock } from './calibrate'

/** 早上会升：从几点升到几点、一共升多少；升完就不再往后写 */
export function dawnParts(points: DawnPoint[]): { from: string; to: string; total: string } {
  return { from: clock(points[0]!.min / 60), to: clock(dawnEndMin(points) / 60), total: points[0]!.left.toFixed(1) }
}
export function dawnSpan(d: DawnRise): string {
  const { from, to, total } = dawnParts(d.points)
  return `${from}–${to} 约 ${total}`
}

export function paramSummary(p: Params): string {
  const breakfast = p.icrBreakfast === undefined ? '' : ` · 早餐 ${p.icrBreakfast}`
  const dawn = p.dawn ? ` · 早上会升 ${dawnSpan(p.dawn)}` : ''
  return `碳水系数 ${p.icr}${breakfast}${dawn} · 敏感系数 ${p.isf}`
}

/** 早餐系数的变化；两边一样时为空。没设的一边按它自己的全天系数写 */
export function breakfastLine(from: Params, to: Params): string {
  if (from.icrBreakfast === to.icrBreakfast) return ''
  const before = from.icrBreakfast === undefined ? `${from.icr}（和全天一样）` : `${from.icrBreakfast} `
  const after = to.icrBreakfast === undefined ? `${to.icr}（和全天一样）` : `${to.icrBreakfast}`
  return `早餐碳水系数 ${before}→ ${after}`
}

/** 用 45 克碳水说明早餐系数改了以后剂量差多少 */
export function breakfastDose(from: Params, to: Params): string {
  const units = (p: Params) => Math.round(45 / (p.icrBreakfast ?? p.icr) * 10) / 10
  return `同样吃 45 克碳水，早餐短效从约 ${units(from)} 单位变成约 ${units(to)} 单位。`
}

/** 改全天系数或敏感系数时，不变的那一项；都没有时为空 */
export function keptText(p: Params): string[] {
  return [
    ...(p.icrBreakfast === undefined ? [] : [`早餐碳水系数不变，仍是 ${p.icrBreakfast}`]),
    ...(p.dawn ? [`早上会升不变，仍是 ${dawnSpan(p.dawn)}`] : []),
  ]
}

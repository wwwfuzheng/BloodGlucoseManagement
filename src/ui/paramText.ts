import type { Params } from '../engine/types'

export function paramSummary(p: Params): string {
  const breakfast = p.icrBreakfast === undefined ? '' : ` · 早餐 ${p.icrBreakfast}`
  return `碳水系数 ${p.icr}${breakfast} · 敏感系数 ${p.isf}`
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

export function breakfastKept(p: Params): string {
  return p.icrBreakfast === undefined ? '' : `早餐碳水系数不变，仍是 ${p.icrBreakfast}`
}

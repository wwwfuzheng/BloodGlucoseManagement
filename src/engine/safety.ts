import type { Prediction, Targets, Trend } from './types'
import { formatHHmm } from './time'

export type WarningCode = 'LOW_NOW' | 'LOW_FALLING' | 'PRED_HYPO' | 'PRED_LOW' | 'STACKING' | 'OVER_MAX'
export interface Warning { code: WarningCode; level: 'block' | 'red' | 'yellow' | 'confirm'; message: string }

const provided = (x: number | undefined): x is number => x !== undefined && !Number.isNaN(x)

/** 输入校验：只检查已提供（非 undefined、非 NaN）的字段；范围闭区间；返回顺序为 血糖、碳水、剂量 */
export function validateInputs(i: { bg?: number; carbs?: number; units?: number }): string[] {
  const errors: string[] = []
  if (provided(i.bg) && (i.bg < 1.1 || i.bg > 33.3)) errors.push('血糖应在 1.1–33.3 之间')
  if (provided(i.carbs) && (i.carbs < 0 || i.carbs > 300)) errors.push('碳水应在 0–300 克之间')
  if (provided(i.units) && (i.units < 0 || i.units > 50)) errors.push('剂量应在 0–50 单位之间')
  return errors
}

/** 预测中"现在之后"第一个低于 threshold 的时间点（下标 ≥ 1）；找不到时退回最低点时间 */
function firstBelow(p: Prediction, threshold: number): number {
  for (let i = 1; i < p.points.length; i++) if (p.points[i]!.bg < threshold) return p.points[i]!.t
  return p.min.t
}

/**
 * 安全提示。顺序：LOW_FALLING、PRED_HYPO 或 PRED_LOW、STACKING、OVER_MAX。
 * 当前血糖低于低血糖线时只返回 LOW_NOW 一条。
 * 低血糖提示里的时间是首次跌破阈值的时间；模型值低于 2.0 时不再显示具体最低值。
 * bolusWithoutFood：计划打短效但没填食物，PRED_HYPO 加前缀"如果不吃东西，"。
 */
export function assessSafety(a: {
  bg: number; trend: Trend; prediction?: Prediction; iob: number;
  plannedUnits: number; maxBolus: number; targets: Targets; bolusWithoutFood?: boolean
}): Warning[] {
  const { bg, trend, prediction, iob, plannedUnits, maxBolus, targets } = a
  if (bg < targets.hypo) {
    return [{ code: 'LOW_NOW', level: 'block', message: '当前低血糖：先吃 15 克快糖，15 分钟后复测' }]
  }
  const out: Warning[] = []
  if (bg < targets.safeLow && (trend === 'down' || trend === 'downFast')) {
    out.push({ code: 'LOW_FALLING', level: 'red', message: '血糖偏低且在下降，请优先补糖' })
  }
  if (prediction) {
    const minBg = prediction.min.bg
    const hypo = targets.hypo.toFixed(1)
    const safeLow = targets.safeLow.toFixed(1)
    if (minBg < targets.hypo) {
      const at = formatHHmm(firstBelow(prediction, targets.hypo))
      const tail = minBg >= 2 ? `，最低约 ${minBg.toFixed(1)}` : '，之后会更低'
      const prefix = a.bolusWithoutFood ? '如果不吃东西，' : ''
      out.push({ code: 'PRED_HYPO', level: 'red', message: `${prefix}预计 ${at} 起低于 ${hypo}${tail}` })
    } else if (minBg < targets.safeLow) {
      const message = bg < targets.safeLow
        ? `血糖已低于 ${safeLow}，预计最低约 ${minBg.toFixed(1)}`
        : `预计 ${formatHHmm(firstBelow(prediction, targets.safeLow))} 起低于 ${safeLow}，接近低血糖`
      out.push({ code: 'PRED_LOW', level: 'yellow', message })
    }
  }
  if (iob > 1) {
    out.push({ code: 'STACKING', level: 'yellow', message: `上一针还有 ${iob.toFixed(1)} 单位没起完作用` })
  }
  if (plannedUnits > maxBolus) {
    out.push({ code: 'OVER_MAX', level: 'confirm', message: `剂量超过单次上限 ${maxBolus} 单位，请再确认` })
  }
  return out
}

import type { Prediction, Targets, Trend } from './types'
import { lowestPoint } from './predict'
import { formatHHmm } from './time'

export type WarningCode = 'LOW_NOW' | 'LOW_FALLING' | 'PRED_HYPO' | 'PRED_LOW' | 'STACKING' | 'OVER_MAX'
  | 'EX_LOW_START' | 'EX_SNACK' | 'EX_KETONES'
export interface Warning { code: WarningCode; level: 'block' | 'red' | 'yellow' | 'confirm'; message: string }

const provided = (x: number | undefined): x is number => x !== undefined && !Number.isNaN(x)
export const EXERCISE_DURATION_ERROR = '运动时长应在 5–180 分钟之间'

/** 输入校验：只检查已提供（非 undefined、非 NaN）的字段；范围闭区间；返回顺序为 血糖、碳水、剂量、运动时长 */
export function validateInputs(i: { bg?: number; carbs?: number; units?: number; exerciseMin?: number }): string[] {
  const errors: string[] = []
  if (provided(i.bg) && (i.bg < 1.1 || i.bg > 33.3)) errors.push('血糖应在 1.1–33.3 之间')
  if (provided(i.carbs) && (i.carbs < 0 || i.carbs > 300)) errors.push('碳水应在 0–300 克之间')
  if (provided(i.units) && (i.units < 0 || i.units > 50)) errors.push('剂量应在 0–50 单位之间')
  if (provided(i.exerciseMin) && (i.exerciseMin < 5 || i.exerciseMin > 180)) errors.push(EXERCISE_DURATION_ERROR)
  return errors
}

/** 预测中"现在之后"第一个低于 threshold 的时间点（下标 ≥ 1）；找不到时退回最低点时间 */
function firstBelow(p: Pick<Prediction, 'points' | 'min'>, threshold: number): number {
  for (let i = 1; i < p.points.length; i++) if (p.points[i]!.bg < threshold) return p.points[i]!.t
  return p.min.t
}

/**
 * 安全提示。顺序：LOW_FALLING、PRED_HYPO 或 PRED_LOW、STACKING、OVER_MAX。
 * 当前血糖低于低血糖线时只返回 LOW_NOW 一条。
 * 低血糖提示里的时间是首次跌破阈值的时间；模型值低于 2.0 时不再显示具体最低值。
 * bolusWithoutFood：计划打短效但没填食物，PRED_HYPO 加前缀"如果不吃东西，"。
 * 级别按「今早没升」的最低点定。显示的曲线也低于同一条线时，时间和最低值按显示的曲线写，
 * 没升会更早低的，后面补一句"；如果今早没升，HH:mm 起就会低"。只有没升才低时，按没升的写，加前缀"如果今早没升，"。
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
    const lowest = lowestPoint(prediction).bg
    /** 低于这条线时怎么写：时间和最低值，是不是没升才低，没升会更早低时补的那一句 */
    const wording = (threshold: number) => {
      const flat = prediction.withoutDawn
      const flatAt = flat ? firstBelow(flat, threshold) : Infinity
      if (flat && prediction.min.bg >= threshold) {
        return { at: formatHHmm(flatAt), minBg: lowest, onlyWithoutDawn: true, earlier: '' }
      }
      const at = firstBelow(prediction, threshold)
      return {
        at: formatHHmm(at), minBg: prediction.min.bg, onlyWithoutDawn: false,
        earlier: flatAt < at ? `；如果今早没升，${formatHHmm(flatAt)} 起就会低` : '',
      }
    }
    const hypo = targets.hypo.toFixed(1)
    const safeLow = targets.safeLow.toFixed(1)
    if (lowest < targets.hypo) {
      const { at, minBg, onlyWithoutDawn, earlier } = wording(targets.hypo)
      const tail = minBg >= 2 ? `，最低约 ${minBg.toFixed(1)}` : '，之后会更低'
      const prefix = a.bolusWithoutFood
        ? onlyWithoutDawn ? '如果不吃东西，今早又没升，' : '如果不吃东西，'
        : onlyWithoutDawn ? '如果今早没升，' : ''
      out.push({ code: 'PRED_HYPO', level: 'red', message: `${prefix}预计 ${at} 起低于 ${hypo}${tail}${earlier}` })
    } else if (lowest < targets.safeLow) {
      let message: string
      if (bg < targets.safeLow) {
        // 现在就低于安全下限，两条曲线都在线下：没升会更低时写没升的最低值
        const shown = prediction.min.bg.toFixed(1), flat = lowest.toFixed(1)
        message = `血糖已低于 ${safeLow}，${Number(flat) < Number(shown) ? `如果今早没升，预计最低约 ${flat}` : `预计最低约 ${shown}`}`
      } else {
        const { at, onlyWithoutDawn, earlier } = wording(targets.safeLow)
        message = `${onlyWithoutDawn ? '如果今早没升，' : ''}预计 ${at} 起低于 ${safeLow}，接近低血糖${earlier}`
      }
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

/**
 * 运动前提示：有运动、没吃东西时按血糖给补糖提示；血糖高于 15 时提示查酮体（与是否吃无关）。
 * snackAdvised：试算已经针对这次运动给了吃多少（或"吃多少都难免低血糖"），不再给另一个克数的补糖提示。
 */
export function exerciseWarnings(a: {
  bg: number; targets: Targets; exercisePlanned: boolean; mealPlanned: boolean; snackAdvised?: boolean
}): Warning[] {
  if (!a.exercisePlanned) return []
  const out: Warning[] = []
  const tips = !a.mealPlanned && !a.snackAdvised
  if (tips && a.bg >= a.targets.hypo && a.bg < 5.0) {
    out.push({ code: 'EX_LOW_START', level: 'yellow', message: '运动前血糖偏低：先吃 10–20 克，升到 5.0 以上再去' })
  } else if (tips && a.bg >= 5.0 && a.bg < 7.0) {
    out.push({ code: 'EX_SNACK', level: 'yellow', message: '运动前先吃约 10 克再去' })
  }
  if (a.bg > 15) {
    out.push({ code: 'EX_KETONES', level: 'yellow', message: '血糖高于 15：先查血酮或尿酮，有酮体先别运动' })
  }
  return out
}

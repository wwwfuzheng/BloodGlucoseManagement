import type { BasalHabit, BolusHabit, EpochMs, Targets } from './types'

/** 估算结果：TDD、胰岛素敏感系数 ISF、碳水系数 ICR，以及 CSF = ISF / ICR */
export interface ParamEstimate { tdd: number; icr: number; isf: number; csf: number; rule: '500/100' | '450/83' }

/** 引擎通用默认目标值（应用首次设置用 APP_DEFAULT_TARGETS） */
export const DEFAULT_TARGETS: Targets = {
  target: 6.5, bandLow: 5.5, bandHigh: 7.8, hypo: 3.9, safeLow: 4.4, high: 10.0,
}

/** 应用首次设置的目标值：容易低血糖，目标定在 8.0，理想区间 7.0–9.0，安全下限 5.0 */
export const APP_DEFAULT_TARGETS: Targets = {
  ...DEFAULT_TARGETS, target: 8.0, bandLow: 7.0, bandHigh: 9.0, safeLow: 5.0,
}

const round1 = (x: number): number => Math.round(x * 10) / 10

/**
 * 估算 ICR / ISF。
 * TDD = 长效每日总量（unitsPerDose × 次数）+ 三餐短效之和；为 0 时用 0.55 × 体重；都没有则返回 null。
 * 速效用 500/100 规则，常规胰岛素用 450/83 规则。
 */
export function estimateParams(input: {
  bolusHabit: BolusHabit; basalHabit: BasalHabit; weightKg?: number; bolusFamily: 'rapid' | 'regular'
}): ParamEstimate | null {
  const { bolusHabit, basalHabit, weightKg, bolusFamily } = input
  let tdd = basalHabit.unitsPerDose * basalHabit.times.length
    + bolusHabit.breakfast + bolusHabit.lunch + bolusHabit.dinner
  if (!(tdd > 0)) {
    if (weightKg === undefined || !(weightKg > 0)) return null
    tdd = 0.55 * weightKg
  }
  const [icrNum, isfNum, rule] = bolusFamily === 'rapid'
    ? [500, 100, '500/100' as const]
    : [450, 83, '450/83' as const]
  const icr = round1(icrNum / tdd)
  const isf = round1(isfNum / tdd)
  return { tdd: round1(tdd), icr, isf, csf: isf / icr, rule }
}

/** 目标值；校准期时目标 +0.5、区间下界 +0.5、区间上界 +0.7（结果保留 1 位小数）；返回新对象 */
export function effectiveTargets(t: Targets, calibrationMode: boolean): Targets {
  if (!calibrationMode) return { ...t }
  return {
    ...t,
    target: round1(t.target + 0.5),
    bandLow: round1(t.bandLow + 0.5),
    bandHigh: round1(t.bandHigh + 0.7),
  }
}

/** 按设备本地时间返回该时段的习惯剂量：04–10 点早餐，11–15 点午餐，16–21 点晚餐，其他 0 */
export function habitDoseFor(now: EpochMs, habit: BolusHabit): number {
  const h = new Date(now).getHours()
  if (h >= 4 && h <= 10) return habit.breakfast
  if (h >= 11 && h <= 15) return habit.lunch
  if (h >= 16 && h <= 21) return habit.dinner
  return 0
}

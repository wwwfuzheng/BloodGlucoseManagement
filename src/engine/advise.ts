import type { DoseEvent, EpochMs, InsulinId, MealEvent, Targets } from './types'
import { lowestPoint, predict, type PredictInput } from './predict'
import { mealIcr } from './params'

export type CarbFlag = 'safetyRaisedLow' | 'safetyOverBand' | 'peakHigh' | 'noCarbsNeeded' | 'doseLarge'
export type CarbAdvice =
  | { kind: 'range'; low: number; high: number; flags: CarbFlag[] }
  | { kind: 'none'; reason: 'timingMismatch' | 'cannotAvoidHypo' }
export type DoseAdvice =
  | { kind: 'range'; low: number; high: number; flags: ('safetyLowered' | 'overMax')[] }
  | { kind: 'none'; reason: 'hypoEvenAtZero' }

const ceil5 = (x: number): number => Math.ceil(x / 5 - 1e-9) * 5
const floor5 = (x: number): number => Math.floor(x / 5 + 1e-9) * 5

// 低血糖校验一律用 lowestPoint（按今早没升算）；会不会偏高、终点落在哪，看算上会升的曲线

/**
 * 给定计划中的这一针，建议这一餐吃多少克碳水（base 不含计划剂量与这一餐）。
 * allowHighEventual：为避免低血糖必须多吃、结果会高出目标区间时，仍给出最少的安全克数（标 safetyOverBand），
 * 不返回 timingMismatch。运动前补糖用：先防低，偏高一些可以接受。
 */
export function adviseCarbs(
  base: PredictInput, plannedDose: DoseEvent,
  meal: { time: EpochMs; absorptionMin: number }, targets: Targets,
  opts: { allowHighEventual?: boolean } = {},
): CarbAdvice {
  const run = (carbs: number) => predict({
    ...base,
    doses: [...base.doses, plannedDose],
    meals: [...base.meals, { time: meal.time, absorptionMin: meal.absorptionMin, carbs }],
  })
  const csf = base.params.isf / mealIcr(meal, base.params)
  const floor = Math.min(targets.safeLow, base.bg)
  const p0 = run(0)
  let low = Math.max(0, ceil5((targets.bandLow - p0.eventual) / csf))
  let high = floor5((targets.bandHigh - p0.eventual) / csf)
  if (high <= 0 && lowestPoint(p0).bg >= floor) return { kind: 'range', low: 0, high: 0, flags: ['noCarbsNeeded'] }

  const flags: CarbFlag[] = []
  let c = low
  while (lowestPoint(run(c)).bg < floor) {
    c += 5
    if (c > 300) return { kind: 'none', reason: 'cannotAvoidHypo' }
  }
  const raised = c > low
  if (raised) { flags.push('safetyRaisedLow'); low = c }
  if (low > high) {
    if (raised) {
      // 是不是吸收慢，看没升的终点：早上自己升的不算
      const p = run(low)
      if (!opts.allowHighEventual && (p.withoutDawn ?? p).eventual > targets.high) return { kind: 'none', reason: 'timingMismatch' }
      high = low
      flags.push('safetyOverBand')
    } else {
      high = low
    }
  }
  const peak = Math.max(...run(high).points.slice(1).map(p => p.bg))
  if (peak > Math.max(targets.high, base.bg)) flags.push('peakHigh')
  if (low > 150) flags.push('doseLarge')
  return { kind: 'range', low, high, flags }
}

/** 给定这一餐，建议打多少单位（base 不含这一餐与计划剂量） */
export function adviseDose(
  base: PredictInput, meal: MealEvent,
  dose: { time: EpochMs; insulinId: InsulinId }, targets: Targets, penStep: number, maxBolus: number,
): DoseAdvice {
  const s = Number.isFinite(penStep) && penStep > 0 ? penStep : 1
  const run = (units: number) => predict({
    ...base,
    doses: [...base.doses, { ...dose, units }],
    meals: [...base.meals, meal],
  })
  const floorStep = (x: number): number => Math.floor(x / s + 1e-9) * s
  const isf = base.params.isf
  const floor = Math.min(targets.safeLow, base.bg)
  const ev0 = run(0).eventual
  let low = Math.max(0, floorStep((ev0 - targets.bandHigh) / isf))
  const high0 = Math.max(0, floorStep((ev0 - targets.bandLow) / isf))

  const flags: ('safetyLowered' | 'overMax')[] = []
  const k0 = Math.round(high0 / s)
  let k = k0
  while (lowestPoint(run(k * s)).bg < floor) {
    if (k <= 0) return { kind: 'none', reason: 'hypoEvenAtZero' }
    k -= 1
  }
  const high = k * s
  if (k < k0) flags.push('safetyLowered')
  low = Math.min(low, high)
  if (high > maxBolus) flags.push('overMax')
  return { kind: 'range', low, high, flags }
}

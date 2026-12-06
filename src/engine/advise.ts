import type { DoseEvent, EpochMs, InsulinId, MealEvent, Targets } from './types'
import { predict, type PredictInput } from './predict'

export type CarbFlag = 'safetyRaisedLow' | 'safetyOverBand' | 'peakHigh' | 'noCarbsNeeded' | 'doseLarge'
export type CarbAdvice =
  | { kind: 'range'; low: number; high: number; flags: CarbFlag[] }
  | { kind: 'none'; reason: 'timingMismatch' | 'cannotAvoidHypo' }
export type DoseAdvice =
  | { kind: 'range'; low: number; high: number; flags: ('safetyLowered' | 'overMax')[] }
  | { kind: 'none'; reason: 'hypoEvenAtZero' }

const ceil5 = (x: number): number => Math.ceil(x / 5 - 1e-9) * 5
const floor5 = (x: number): number => Math.floor(x / 5 + 1e-9) * 5

/** 给定计划中的这一针，建议这一餐吃多少克碳水（base 不含计划剂量与这一餐） */
export function adviseCarbs(
  base: PredictInput, plannedDose: DoseEvent,
  meal: { time: EpochMs; absorptionMin: number }, targets: Targets,
): CarbAdvice {
  const run = (carbs: number) => predict({
    ...base,
    doses: [...base.doses, plannedDose],
    meals: [...base.meals, { time: meal.time, absorptionMin: meal.absorptionMin, carbs }],
  })
  const csf = base.params.isf / base.params.icr
  const ev0 = run(0).eventual
  let low = Math.max(0, ceil5((targets.bandLow - ev0) / csf))
  let high = floor5((targets.bandHigh - ev0) / csf)
  if (high <= 0) return { kind: 'range', low: 0, high: 0, flags: ['noCarbsNeeded'] }

  const flags: CarbFlag[] = []
  let c = low
  while (run(c).min.bg < targets.safeLow) {
    c += 5
    if (c > 300) return { kind: 'none', reason: 'cannotAvoidHypo' }
  }
  if (c > low) { flags.push('safetyRaisedLow'); low = c }
  if (low > high) {
    if (run(low).eventual > targets.high) return { kind: 'none', reason: 'timingMismatch' }
    high = low
    flags.push('safetyOverBand')
  }
  if (run(high).max.bg > targets.high) flags.push('peakHigh')
  if (low > 150) flags.push('doseLarge')
  return { kind: 'range', low, high, flags }
}

/** 给定这一餐，建议打多少单位（base 不含这一餐与计划剂量） */
export function adviseDose(
  base: PredictInput, meal: MealEvent,
  dose: { time: EpochMs; insulinId: InsulinId }, targets: Targets, penStep: number, maxBolus: number,
): DoseAdvice {
  const s = penStep
  const run = (units: number) => predict({
    ...base,
    doses: units > 0 ? [...base.doses, { ...dose, units }] : [...base.doses],
    meals: [...base.meals, meal],
  })
  const floorStep = (x: number): number => Math.floor(x / s + 1e-9) * s
  const isf = base.params.isf
  const ev0 = run(0).eventual
  let low = Math.max(0, floorStep((ev0 - targets.bandHigh) / isf))
  let high = Math.max(0, floorStep((ev0 - targets.bandLow) / isf))

  const flags: ('safetyLowered' | 'overMax')[] = []
  let u = high
  while (run(u).min.bg < targets.safeLow) {
    if (u <= 0) return { kind: 'none', reason: 'hypoEvenAtZero' }
    u -= s
  }
  if (u < high) { flags.push('safetyLowered'); high = u }
  low = Math.min(low, high)
  if (high > maxBolus) flags.push('overMax')
  return { kind: 'range', low, high, flags }
}

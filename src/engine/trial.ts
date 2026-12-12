import type {
  BasalHabit, DoseEvent, EpochMs, ExerciseEvent, ExerciseKind, InsulinCatalog, InsulinId, MealEvent, Params, Prediction, Targets, Trend,
} from './types'
import { activitySeries, bolusIob } from './insulinCurve'
import { basalDeviationEffect, withAssumedBasal } from './basal'
import { predict } from './predict'
import type { PredictInput } from './predict'
import { assessSafety, exerciseWarnings, validateInputs } from './safety'
import type { Warning } from './safety'
import { adviseCarbs, adviseDose } from './advise'
import type { CarbAdvice, DoseAdvice } from './advise'

const MIN = 60000
const HOUR = 3_600_000

export interface TrialForm {
  bg?: number; trend: Trend; insulinId: InsulinId; units: number
  mealOffsetMin: 0 | 15 | 30; carbs?: number; absorptionMin: number
  exercise?: { kind: ExerciseKind; durationMin: number; offsetMin: 0 | 30 | 60 }
}
export interface TrialContext {
  now: EpochMs; params: Params; catalog: InsulinCatalog; targets: Targets
  basalHabit: BasalHabit; penStep: number; maxBolus: number
  history: { doses: DoseEvent[]; meals: MealEvent[]; exercises?: ExerciseEvent[] }
  /** 运动系数（设置里的偏小/一般/偏大），缺省 1 */
  exerciseScale?: number
  /** meta.basalReminderDismissedOn：用户在这一天点了「还没打」，当天已过的习惯时间按漏打计算 */
  basalDismissedOn?: string
}
export type TrialResult =
  | { status: 'needBg' }
  | { status: 'invalid'; errors: string[] }
  | { status: 'blocked'; warnings: Warning[] }
  | { status: 'ok'; prediction: Prediction; iob: number; warnings: Warning[]; basalDeviation: number; exerciseEffect: number
      insulinSeries: { t: EpochMs; basalUph: number; bolusUph: number }[]
      carbAdvice?: CarbAdvice; doseAdvice?: DoseAdvice }

/** 只运动、没吃没打时的补糖下限（克）：血糖 < 5 → 15；5–7 → 10；否则 0 */
export function exerciseSnackFloor(bg: number): number {
  if (bg < 5) return 15
  if (bg < 7) return 10
  return 0
}

export function runTrial(form: TrialForm, ctx: TrialContext): TrialResult {
  const { now, catalog } = ctx
  if (form.bg === undefined || !Number.isFinite(form.bg)) return { status: 'needBg' }
  const bg = form.bg
  const units = Number.isFinite(form.units) ? form.units : 0
  const carbs = form.carbs !== undefined && Number.isFinite(form.carbs) ? form.carbs : undefined
  const absorptionMin = Number.isFinite(form.absorptionMin) && form.absorptionMin > 0 ? form.absorptionMin : 180

  const errors = validateInputs({
    bg, carbs, units, exerciseMin: form.exercise ? form.exercise.durationMin : undefined,
  })
  if (errors.length > 0) return { status: 'invalid', errors }

  const known = ctx.history.doses.filter(d => catalog[d.insulinId] !== undefined)
  const histBolus = known.filter(d => catalog[d.insulinId].role === 'bolus')
  const histBasal = known.filter(d => catalog[d.insulinId].role === 'basal')
  const isBasal = catalog[form.insulinId].role === 'basal'
  const plannedDose: DoseEvent | undefined = units > 0 ? { time: now, insulinId: form.insulinId, units } : undefined
  const plannedBolus = plannedDose && !isBasal ? plannedDose : undefined
  const offset = Number.isFinite(form.mealOffsetMin) ? form.mealOffsetMin : 0
  const mealTime = now + offset * MIN
  const plannedMeal: MealEvent | undefined = carbs !== undefined && carbs > 0
    ? { time: mealTime, carbs, absorptionMin } : undefined

  const plannedExercise: ExerciseEvent | undefined = form.exercise
    ? { time: now + form.exercise.offsetMin * MIN, kind: form.exercise.kind, durationMin: form.exercise.durationMin }
    : undefined

  const basalDoses = withAssumedBasal(
    plannedDose && isBasal ? [...histBasal, plannedDose] : histBasal, ctx.basalHabit, now, ctx.basalDismissedOn)
  const basal = { habit: ctx.basalHabit, doses: basalDoses }

  const base: PredictInput = {
    now, bg, trend: form.trend, params: ctx.params, catalog,
    doses: histBolus, meals: [...ctx.history.meals], basal,
    exercise: {
      events: [...(ctx.history.exercises ?? []), ...(plannedExercise ? [plannedExercise] : [])],
      scale: ctx.exerciseScale ?? 1,
    },
  }
  const prediction = predict({
    ...base,
    doses: plannedBolus ? [...histBolus, plannedBolus] : histBolus,
    meals: plannedMeal ? [...base.meals, plannedMeal] : base.meals,
  })
  const iob = bolusIob(histBolus, catalog, now)
  const warnings = assessSafety({
    bg, trend: form.trend, prediction, iob,
    plannedUnits: plannedBolus ? plannedBolus.units : 0, maxBolus: ctx.maxBolus, targets: ctx.targets,
    bolusWithoutFood: plannedBolus !== undefined && plannedMeal === undefined,
  })
  if (warnings.some(w => w.code === 'LOW_NOW')) return { status: 'blocked', warnings }
  warnings.push(...exerciseWarnings({
    bg, targets: ctx.targets, exercisePlanned: plannedExercise !== undefined, mealPlanned: plannedMeal !== undefined,
  }))

  let carbAdvice: CarbAdvice | undefined
  let doseAdvice: DoseAdvice | undefined
  if (!isBasal) {
    if (plannedBolus) carbAdvice = adviseCarbs(base, plannedBolus, { time: mealTime, absorptionMin }, ctx.targets)
    if (plannedMeal) {
      doseAdvice = adviseDose(base, plannedMeal, { time: now, insulinId: form.insulinId }, ctx.targets, ctx.penStep, ctx.maxBolus)
    }
    if (plannedExercise && !plannedBolus && !plannedMeal) {
      const adv = adviseCarbs(base, { time: now, insulinId: form.insulinId, units: 0 }, { time: mealTime, absorptionMin }, ctx.targets)
      const floor = exerciseSnackFloor(bg)
      if (adv.kind === 'range') {
        const low = Math.max(adv.low, floor)
        const flags = adv.flags.filter(f => f === 'safetyRaisedLow' || f === 'safetyOverBand')
        if (low > 0) carbAdvice = { kind: 'range', low, high: Math.max(adv.high, low), flags }
      } else if (floor > 0) {
        // 模型给不出范围（如吃多了会冲高）时，仍保留运动前的共识下限
        carbAdvice = { kind: 'range', low: floor, high: floor, flags: ['safetyRaisedLow'] }
      }
    }
  }

  const insulinSeries = activitySeries(
    [...(plannedBolus ? [...histBolus, plannedBolus] : histBolus), ...basalDoses],
    catalog, now - 12 * HOUR, now + 12 * HOUR, 15)
  const basalDeviation = basalDeviationEffect(
    basalDoses, ctx.basalHabit, catalog, ctx.params.isf, now, now + prediction.horizonMin * MIN)

  const result: TrialResult = { status: 'ok', prediction, iob, warnings, basalDeviation, exerciseEffect: prediction.exerciseDelta ?? 0, insulinSeries }
  if (carbAdvice) result.carbAdvice = carbAdvice
  if (doseAdvice) result.doseAdvice = doseAdvice
  return result
}

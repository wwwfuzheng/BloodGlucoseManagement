import type {
  BasalHabit, DoseEvent, EpochMs, ExerciseEvent, ExerciseKind, InsulinCatalog, InsulinId, MealEvent, Params, Prediction, Targets, Trend,
} from './types'
import { activitySeries, bolusIob } from './insulinCurve'
import { basalDeviationEffect, withAssumedBasal } from './basal'
import { lowestPoint, predict } from './predict'
import type { PredictInput } from './predict'
import { EXERCISE_DURATION_ERROR, assessSafety, exerciseWarnings, validateInputs } from './safety'
import type { Warning } from './safety'
import { adviseCarbs, adviseDose } from './advise'
import type { CarbAdvice, DoseAdvice } from './advise'
import { ABSORPTION } from './carbs'
import { usesBreakfastIcr } from './params'
import { dawnEnd } from './dawn'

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
      carbAdvice?: CarbAdvice; doseAdvice?: DoseAdvice
      /** 只运动时的补糖建议按"现在吃、这么快吸收"算的（分钟）；按建议记录时用同一个吸收时间 */
      snackAbsorptionMin?: number
      /** 计划的这一餐（或这一针要配的饭）按早餐系数算时，用的那个系数 */
      breakfastIcr?: number
      /** 预测里算上了早上会升多少、到什么时候（时段结束和预测终点里较早的）；没有升时不出现 */
      dawn?: { rise: number; until: EpochMs } }

/** 只运动、没吃没打时的补糖下限（克）：血糖 < 5 → 15；5–7 → 10；否则 0 */
export function exerciseSnackFloor(bg: number): number {
  if (bg < 5) return 15
  if (bg < 7) return 10
  return 0
}

/**
 * 只运动时补糖的上限（克）：共识里身上有短效时约每 30 分钟 30 克，即每分钟约 1 克，至少 30 克。
 * 30 分钟 → 30；45 → 45；60 → 60；90 → 90。需要的量超过上限时不给克数，改为提醒。
 */
export function exerciseSnackCap(durationMin: number): number {
  return Math.max(30, Math.round(durationMin / 5) * 5)
}

export function runTrial(form: TrialForm, ctx: TrialContext): TrialResult {
  const { now, catalog } = ctx
  if (form.bg === undefined || !Number.isFinite(form.bg)) return { status: 'needBg' }
  const bg = form.bg
  const units = Number.isFinite(form.units) ? form.units : 0
  const carbs = form.carbs !== undefined && Number.isFinite(form.carbs) ? form.carbs : undefined
  const absorptionMin = Number.isFinite(form.absorptionMin) && form.absorptionMin > 0 ? form.absorptionMin : 180

  const exerciseMin = form.exercise?.durationMin
  const errors = validateInputs({ bg, carbs, units })
  // 运动时长空着或不是有限数也不行（不像血糖、碳水那样当成"还没填"）
  if (form.exercise && !(Number.isFinite(exerciseMin) && validateInputs({ exerciseMin }).length === 0)) {
    errors.push(EXERCISE_DURATION_ERROR)
  }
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

  let carbAdvice: CarbAdvice | undefined
  let doseAdvice: DoseAdvice | undefined
  let snackAbsorptionMin: number | undefined
  if (!isBasal) {
    if (plannedBolus) carbAdvice = adviseCarbs(base, plannedBolus, { time: mealTime, absorptionMin }, ctx.targets)
    if (plannedMeal) {
      doseAdvice = adviseDose(base, plannedMeal, { time: now, insulinId: form.insulinId }, ctx.targets, ctx.penStep, ctx.maxBolus)
    }
    if (plannedExercise && !plannedBolus && !plannedMeal) {
      // 运动前补糖按"现在吃快糖"算（与表单里的吃饭时间、吸收时间无关）：慢吸收的碳水赶不上运动带来的下降。
      // 取能让预测最低不低于 min(安全下限, 当前血糖) 的最少克数，之后偏高一些也接受。
      const snack = { time: now, absorptionMin: ABSORPTION.veryFast }
      const zeroDose: DoseEvent = { time: now, insulinId: form.insulinId, units: 0 }
      const adv = adviseCarbs(base, zeroDose, snack, ctx.targets, { allowHighEventual: true })
      const cap = exerciseSnackCap(plannedExercise.durationMin)
      // 吃到上限也安全吗（碳水越多最低点只会越高，所以只需看上限这一个量；与 adviseCarbs 用同样的预测）
      const capSafe = () => lowestPoint(predict({
        ...base, doses: [...base.doses, zeroDose], meals: [...base.meals, { ...snack, carbs: cap }],
      })).bg >= Math.min(ctx.targets.safeLow, bg)
      if (adv.kind === 'range' && (adv.low <= cap || capSafe())) {
        // 需要的量不超过上限：建议范围也不超过上限
        const low = Math.min(Math.max(adv.low, exerciseSnackFloor(bg)), cap)
        const flags = adv.flags.filter(f => f === 'safetyRaisedLow' || f === 'safetyOverBand')
        if (low > 0) {
          carbAdvice = { kind: 'range', low, high: Math.min(Math.max(adv.high, low), cap), flags }
          snackAbsorptionMin = snack.absorptionMin
        }
      } else {
        // 吃到 300 克也避免不了低血糖，或需要的量超过上限：不给克数，计划卡片提示先吃快糖、复测，或缩短、改走路
        carbAdvice = { kind: 'none', reason: 'cannotAvoidHypo' }
      }
    }
  }
  warnings.push(...exerciseWarnings({
    bg, targets: ctx.targets, exercisePlanned: plannedExercise !== undefined, mealPlanned: plannedMeal !== undefined,
    snackAdvised: !plannedBolus && !plannedMeal && carbAdvice !== undefined,
  }))

  const insulinSeries = activitySeries(
    [...(plannedBolus ? [...histBolus, plannedBolus] : histBolus), ...basalDoses],
    catalog, now - 12 * HOUR, now + 12 * HOUR, 15)
  const end = now + prediction.horizonMin * MIN
  const basalDeviation = basalDeviationEffect(basalDoses, ctx.basalHabit, catalog, ctx.params.isf, now, end)

  const result: TrialResult = { status: 'ok', prediction, iob, warnings, basalDeviation, exerciseEffect: prediction.exerciseDelta ?? 0, insulinSeries }
  if (carbAdvice) result.carbAdvice = carbAdvice
  if (doseAdvice) result.doseAdvice = doseAdvice
  if (snackAbsorptionMin !== undefined) result.snackAbsorptionMin = snackAbsorptionMin
  if (!isBasal && (plannedBolus || plannedMeal) && usesBreakfastIcr({ time: mealTime, absorptionMin }, ctx.params)) {
    result.breakfastIcr = ctx.params.icrBreakfast
  }
  if (ctx.params.dawn && prediction.dawnDelta) {
    result.dawn = { rise: prediction.dawnDelta, until: Math.min(dawnEnd(ctx.params.dawn, now), end) }
  }
  return result
}

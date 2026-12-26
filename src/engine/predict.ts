import type {
  BasalHabit, DoseEvent, EpochMs, ExerciseEvent, InsulinCatalog, MealEvent, Params, Prediction, PredictionPoint, Trend,
} from './types'
import { durationMin, iobFraction } from './insulinCurve'
import { absorbedFraction } from './carbs'
import { momentumEffect } from './momentum'
import { basalDeviationEffect } from './basal'
import { exerciseEffectFn } from './exercise'
import { mealIcr } from './params'

const MIN = 60000

export interface PredictInput {
  now: EpochMs; bg: number; trend: Trend; params: Params; catalog: InsulinCatalog
  doses: DoseEvent[]          // 只计入 role === 'bolus' 的剂量（含计划中的这一针）
  meals: MealEvent[]          // 含计划中的这一餐
  basal?: { habit: BasalHabit; doses: DoseEvent[] }  // 已含假定剂量（withAssumedBasal）；缺省时长效项为 0
  exercise?: { events: ExerciseEvent[]; scale: number }  // 运动让胰岛素更有效；缺省时无运动项
  /** 曲线页：点至少延伸到 now + untilMin（向上取整到 5 分钟）；不改变 horizonMin / eventual */
  untilMin?: number
}

export function predict(input: PredictInput): Prediction {
  const { now, bg, trend, params, catalog, meals, basal } = input
  const boluses = input.doses.filter(d => catalog[d.insulinId].role === 'bolus')

  let horizon = 300
  let display = 360
  for (const d of boluses) {
    const def = catalog[d.insulinId]
    const dur = durationMin(def.model)
    horizon = Math.max(horizon, (d.time - now) / MIN + dur)
    if (def.family === 'regular' && d.time + dur * MIN > now) display = 480
  }
  for (const m of meals) horizon = Math.max(horizon, (m.time - now) / MIN + m.absorptionMin)
  for (const e of input.exercise?.events ?? []) {
    const end = e.time + e.durationMin * MIN
    if (end > now) horizon = Math.max(horizon, (end - now) / MIN + 60)
  }
  const horizonMin = Math.ceil(horizon / 5 - 1e-9) * 5
  const until = Math.ceil((input.untilMin ?? 0) / 5 - 1e-9) * 5
  const spanMin = Math.max(horizonMin, display, until)

  const exFn = input.exercise
    ? exerciseEffectFn({
      events: input.exercise.events, scale: input.exercise.scale, catalog, isf: params.isf,
      doses: [...boluses, ...(basal?.doses ?? [])], from: now, spanMin,
    })
    : null

  // 每餐让血糖升多少（每克），按这一餐的吃饭时间取系数；bgAt 调用很多次，先算好
  const rises = meals.map(m => ({ m, csf: params.isf / mealIcr(m, params) }))

  const bgAt = (t: EpochMs): number => {
    let v = bg
    for (const d of boluses) {
      const model = catalog[d.insulinId].model
      v -= params.isf * d.units
        * (iobFraction(model, (now - d.time) / MIN) - iobFraction(model, (t - d.time) / MIN))
    }
    for (const { m, csf } of rises) {
      v += csf * m.carbs
        * (absorbedFraction((t - m.time) / MIN, m.absorptionMin) - absorbedFraction((now - m.time) / MIN, m.absorptionMin))
    }
    v += momentumEffect(trend, (t - now) / MIN)
    if (basal) v += basalDeviationEffect(basal.doses, basal.habit, catalog, params.isf, now, t)
    if (exFn) v += exFn(t)
    return v
  }

  const steps = spanMin / 5
  const points: PredictionPoint[] = []
  for (let k = 0; k <= steps; k++) {
    const t = now + k * 5 * MIN
    points.push({ t, bg: bgAt(t) })
  }
  let min = points[0]
  let max = points[0]
  for (const p of points) {
    if (p.bg < min.bg) min = p
    if (p.bg > max.bg) max = p
  }
  return { points, min, max, eventual: bgAt(now + horizonMin * MIN), horizonMin,
    ...(exFn ? { exerciseDelta: exFn(now + horizonMin * MIN) } : {}) }
}

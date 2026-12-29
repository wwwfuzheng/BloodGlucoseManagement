import type {
  BasalHabit, DoseEvent, EpochMs, ExerciseEvent, InsulinCatalog, MealEvent, Params, Prediction, PredictionPoint, Trend,
} from './types'
import { durationMin, iobFraction } from './insulinCurve'
import { absorbedFraction } from './carbs'
import { TREND_RATE, momentumEffect } from './momentum'
import { basalDeviationEffect } from './basal'
import { exerciseEffectFn } from './exercise'
import { mealIcr } from './params'
import { dawnActive, dawnRiseFn } from './dawn'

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

function extremes(points: PredictionPoint[]): { min: PredictionPoint; max: PredictionPoint } {
  let min = points[0]!
  let max = points[0]!
  for (const p of points) {
    if (p.bg < min.bg) min = p
    if (p.bg > max.bg) max = p
  }
  return { min, max }
}

/** 判断会不会低血糖要看的最低点：按「今早没升」算。取到 9 位小数，浮点误差会把正好 5.0 算成略低于 5.0 */
export function lowestPoint(p: Prediction): PredictionPoint {
  if (!p.withoutDawn) return p.min
  const { t, bg } = p.withoutDawn.min
  return { t, bg: Math.round(bg * 1e9) / 1e9 }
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

  const dawnAt = dawnRiseFn(params.dawn, now, trend)

  /** 不含早上会升的血糖。先算出它再加上会升的，低血糖校验用的值才和没启用时完全一样 */
  const plainAt = (t: EpochMs, arrow: Trend): number => {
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
    v += momentumEffect(arrow, (t - now) / MIN)
    if (basal) v += basalDeviationEffect(basal.doses, basal.habit, catalog, params.isf, now, t)
    if (exFn) v += exFn(t)
    return v
  }

  const steps = spanMin / 5
  const plainPoints = (arrow: Trend): PredictionPoint[] => {
    const out: PredictionPoint[] = []
    for (let k = 0; k <= steps; k++) {
      const t = now + k * 5 * MIN
      out.push({ t, bg: plainAt(t, arrow) })
    }
    return out
  }
  const plain = plainPoints(trend)
  const points = plain.map(p => ({ t: p.t, bg: p.bg + dawnAt(p.t) }))
  const { min, max } = extremes(points)
  const end = now + horizonMin * MIN
  const plainEnd = plainAt(end, trend)
  const eventual = plainEnd + dawnAt(end)

  // 「今早没升」：不加这一项。在会升的时段里，向上的箭头多半就是同一段升高，也不算，要重新算一遍
  const dropArrow = params.dawn !== undefined && TREND_RATE[trend] > 0 && dawnActive(params.dawn, now)
  let withoutDawn: Prediction['withoutDawn']
  if (dropArrow || points.some(p => dawnAt(p.t) !== 0)) {
    const flat = dropArrow ? plainPoints('flat') : plain
    withoutDawn = { points: flat, min: extremes(flat).min, eventual: dropArrow ? plainAt(end, 'flat') : plainEnd }
  }
  return { points, min, max, eventual, horizonMin,
    ...(exFn ? { exerciseDelta: exFn(end) } : {}),
    ...(params.dawn ? { dawnDelta: dawnAt(end) } : {}),
    ...(withoutDawn ? { withoutDawn } : {}) }
}

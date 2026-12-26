import type { EpochMs } from '../engine/types'
import { predictedAt } from '../engine/review'
import { isBreakfastTime } from '../engine/params'
import type { BgReading, DoseRecord, ExerciseRecord, MealRecord, TrialRecord } from '../data/schema'

export type Slot = '早餐' | '午餐' | '晚餐' | '加餐' | '长效' | '运动'
export interface Occasion {
  kind: 'occasion'; time: EpochMs; slot: Slot; trialId: string
  dose?: DoseRecord; meal?: MealRecord; bg?: BgReading; exercise?: ExerciseRecord
  review?: { actualBg?: number; predicted?: number; dueAt: EpochMs; due: boolean; measuredAt?: EpochMs; changed?: boolean; countedElsewhere?: boolean }
}
export interface Single { kind: 'single'; time: EpochMs; rec: DoseRecord | MealRecord | BgReading | ExerciseRecord; type: 'dose' | 'meal' | 'bg' | 'exercise' }

export function mealSlot(t: EpochMs): Exclude<Slot, '长效' | '运动'> {
  if (isBreakfastTime(t)) return '早餐'
  const h = new Date(t).getHours()
  if (h >= 11 && h <= 15) return '午餐'
  if (h >= 16 && h <= 21) return '晚餐'
  return '加餐'
}

export function buildOccasions(a: {
  doses: DoseRecord[]; meals: MealRecord[]; bgs: BgReading[]; exercises: ExerciseRecord[]; trials: TrialRecord[]; now: EpochMs
  isBasal: (d: DoseRecord) => boolean
}): (Occasion | Single)[] {
  const doseById = new Map(a.doses.map(d => [d.id, d]))
  const mealById = new Map(a.meals.map(m => [m.id, m]))
  const bgById = new Map(a.bgs.map(b => [b.id, b]))
  const exerciseById = new Map(a.exercises.map(e => [e.id, e]))
  const used = new Set<string>()
  const reviewDue = new Set<EpochMs>()
  const out: (Occasion | Single)[] = []

  for (const t of a.trials) {
    const dose = t.doseId ? doseById.get(t.doseId) : undefined
    const meal = t.mealId ? mealById.get(t.mealId) : undefined
    const bg = t.bgId ? bgById.get(t.bgId) : undefined
    const exercise = t.exerciseId ? exerciseById.get(t.exerciseId) : undefined
    if (t.review && !t.review.bgId) reviewDue.add(t.review.dueAt)
    if (!dose && !meal && !bg && !exercise) continue
    if (dose) used.add('dose:' + dose.id)
    if (meal) used.add('meal:' + meal.id)
    if (bg) used.add('bg:' + bg.id)
    if (exercise) used.add('exercise:' + exercise.id)
    const o: Occasion = {
      kind: 'occasion', time: t.createdAt, trialId: t.id,
      slot: dose && a.isBasal(dose) && !meal ? '长效' : !dose && !meal && exercise ? '运动' : mealSlot(meal?.time ?? t.createdAt),
    }
    if (dose) o.dose = dose
    if (meal) o.meal = meal
    if (bg) o.bg = bg
    if (exercise) o.exercise = exercise
    const r = t.review
    if (r) {
      const filled = typeof r.actualBg === 'number' && Number.isFinite(r.actualBg)
      if (filled) {
        const time = r.measuredAt ?? r.dueAt
        const linked = r.bgId ? bgById.get(r.bgId) : undefined
        if (r.bgId && (!linked || linked.time !== time || linked.value !== r.actualBg)) {
          o.review = { dueAt: r.dueAt, due: false, changed: true }
        } else {
          const p = predictedAt(t.prediction, time)
          o.review = { actualBg: r.actualBg, dueAt: r.dueAt, measuredAt: time, due: false,
            predicted: Number.isFinite(p) && time <= t.prediction.at(-1)!.t ? p : undefined }
          if (linked?.source === 'review') used.add('bg:' + linked.id)
          else if (linked) o.review.countedElsewhere = true
        }
      } else if (r.dueAt <= a.now) o.review = { dueAt: r.dueAt, due: true }
    }
    out.push(o)
  }

  for (const d of a.doses) if (!used.has('dose:' + d.id)) out.push({ kind: 'single', time: d.time, rec: d, type: 'dose' })
  for (const m of a.meals) if (!used.has('meal:' + m.id)) out.push({ kind: 'single', time: m.time, rec: m, type: 'meal' })
  for (const e of a.exercises) if (!used.has('exercise:' + e.id)) out.push({ kind: 'single', time: e.time, rec: e, type: 'exercise' })
  for (const b of a.bgs) {
    if (used.has('bg:' + b.id)) continue
    if (b.source === 'review' && reviewDue.has(b.time)) continue
    out.push({ kind: 'single', time: b.time, rec: b, type: 'bg' })
  }
  return out.sort((x, y) => y.time - x.time)
}

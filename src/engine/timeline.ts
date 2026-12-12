import type {
  BasalHabit, DoseEvent, EpochMs, ExerciseEvent, InsulinCatalog, MealEvent, Params, PredictionPoint, Trend,
} from './types'
import { predict } from './predict'
import { withAssumedBasal } from './basal'
import { activitySeries } from './insulinCurve'
import { predictedAt } from './review'

const MIN = 60000

export const TIMELINE = {
  anchorWindowMin: 1440, pastMin: 720, futureMin: 360,
  pairMinGapMin: 30, pairMaxGapMin: 360, staleMin: 240,
} as const

export interface Anchor { time: EpochMs; value: number; trend?: Trend }
export interface TimelineInput {
  now: EpochMs; readings: Anchor[]; params: Params; catalog: InsulinCatalog
  doses: DoseEvent[]            // all recorded doses, bolus and basal (split by catalog role inside)
  meals: MealEvent[]; exercises: ExerciseEvent[]; exerciseScale: number
  basalHabit: BasalHabit; basalDismissedOn?: string
}
export interface SegmentNext { time: EpochMs; predicted: number; actual: number; error: number; gapMin: number; labeled: boolean; counted: boolean }
export interface TimelineSegment { anchor: Anchor; end: EpochMs; points: PredictionPoint[]; next?: SegmentNext }
export interface Timeline {
  segments: TimelineSegment[]
  current?: { bg: number; anchor: Anchor; sinceMin: number }
  stats?: { count: number; meanError: number; mae: number }
  insulinSeries: { t: EpochMs; basalUph: number; bolusUph: number }[]
}

export function buildTimeline(input: TimelineInput): Timeline {
  const { now, params, catalog } = input
  const known = input.doses.filter(d => catalog[d.insulinId] !== undefined)
  const bolus = known.filter(d => catalog[d.insulinId].role === 'bolus')
  const recordedBasal = known.filter(d => catalog[d.insulinId].role === 'basal')
  const basalDoses = withAssumedBasal(recordedBasal, input.basalHabit, now, input.basalDismissedOn)

  const inWindow = input.readings
    .filter(r => Number.isFinite(r.value) && r.time >= now - TIMELINE.anchorWindowMin * MIN && r.time <= now)
    .map((r, i) => ({ r, i }))
    .sort((a, b) => a.r.time - b.r.time || a.i - b.i)
  const anchors: Anchor[] = []
  for (const { r } of inWindow) {
    if (anchors.length > 0 && anchors[anchors.length - 1]!.time === r.time) anchors[anchors.length - 1] = r
    else anchors.push(r)
  }

  const segments: TimelineSegment[] = anchors.map((anchor, i) => {
    const nextAnchor = anchors[i + 1]
    const end = nextAnchor ? nextAnchor.time : now + TIMELINE.futureMin * MIN
    const raw = predict({
      now: anchor.time, bg: anchor.value, trend: anchor.trend ?? 'flat', params, catalog, doses: bolus,
      meals: input.meals, basal: { habit: input.basalHabit, doses: basalDoses },
      exercise: { events: input.exercises, scale: input.exerciseScale },
      untilMin: (end - anchor.time) / MIN,
    }).points
    const points = [...raw.filter(p => p.t < end), { t: end, bg: predictedAt(raw, end) }]
    const seg: TimelineSegment = { anchor, end, points }
    if (nextAnchor) {
      const predicted = points[points.length - 1]!.bg
      const gapMin = (nextAnchor.time - anchor.time) / MIN
      seg.next = {
        time: nextAnchor.time, predicted, actual: nextAnchor.value, error: nextAnchor.value - predicted, gapMin,
        labeled: gapMin >= TIMELINE.pairMinGapMin,
        counted: gapMin >= TIMELINE.pairMinGapMin && gapMin <= TIMELINE.pairMaxGapMin,
      }
    }
    return seg
  })

  const errs = segments.flatMap(s => (s.next?.counted ? [s.next.error] : []))
  const stats = errs.length > 0
    ? { count: errs.length, meanError: errs.reduce((a, b) => a + b, 0) / errs.length,
        mae: errs.reduce((a, b) => a + Math.abs(b), 0) / errs.length }
    : undefined

  const last = segments[segments.length - 1]
  const current = last
    ? { bg: predictedAt(last.points, now), anchor: last.anchor, sinceMin: (now - last.anchor.time) / MIN }
    : undefined

  const insulinSeries = activitySeries(
    [...bolus, ...basalDoses], catalog, now - TIMELINE.pastMin * MIN, now + TIMELINE.futureMin * MIN, 15,
  )
  return { segments, ...(current ? { current } : {}), ...(stats ? { stats } : {}), insulinSeries }
}

import type {
  BasalHabit, DoseEvent, EpochMs, ExerciseEvent, InsulinCatalog, MealEvent, Params, PredictionPoint, Trend,
} from './types'
import { predict } from './predict'
import { withAssumedBasal } from './basal'
import { activitySeries } from './insulinCurve'
import { predictedAt } from './review'
import { CGM, cgmTrend } from './cgm'
import type { CgmPoint } from './cgm'

const MIN = 60000

export const TIMELINE = {
  anchorWindowMin: 1440, pastMin: 720, futureMin: 360,
  /** 曲线页默认只看最近 3 小时，把宽度留给预测；常规胰岛素 R 作用更久，往后看 8 小时（和试算页一致） */
  recentMin: 180, futureRegularMin: 480,
  pairMinGapMin: 30, pairMaxGapMin: 360, staleMin: 240,
} as const

export interface Anchor { time: EpochMs; value: number; trend?: Trend; cgm?: true }
export interface TimelineInput {
  now: EpochMs; readings: Anchor[]; params: Params; catalog: InsulinCatalog
  doses: DoseEvent[]            // all recorded doses, bolus and basal (split by catalog role inside)
  meals: MealEvent[]; exercises: ExerciseEvent[]; exerciseScale: number
  basalHabit: BasalHabit; basalDismissedOn?: string
  cgm?: CgmPoint[]
  futureMin?: number            // 往后推多少分钟，缺省 TIMELINE.futureMin
}
export interface SegmentNext { time: EpochMs; predicted: number; actual: number; error: number; gapMin: number; labeled: boolean; counted: boolean }
export interface TimelineSegment { anchor: Anchor; end: EpochMs; points: PredictionPoint[]; next?: SegmentNext }
export interface CgmHorizonStat { horizonMin: 60 | 120 | 180; count: number; meanError: number; mae: number }
export interface Timeline {
  segments: TimelineSegment[]
  current?: { bg: number; anchor: Anchor; sinceMin: number }
  stats?: { count: number; meanError: number; mae: number }
  cgmStats?: CgmHorizonStat[]
  insulinSeries: { t: EpochMs; basalUph: number; bolusUph: number }[]
}

export function buildTimeline(input: TimelineInput): Timeline {
  const { now, params, catalog, futureMin = TIMELINE.futureMin } = input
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

  const cgmIn = (input.cgm ?? [])
    .filter(p => Number.isFinite(p.value) && p.time >= now - TIMELINE.anchorWindowMin * MIN && p.time <= now)
    .sort((a, b) => a.time - b.time)
  const latest = cgmIn[cgmIn.length - 1]
  if (latest && (anchors.length === 0 || latest.time > anchors[anchors.length - 1]!.time)) {
    const trend = cgmTrend(cgmIn, latest.time)
    anchors.push({ time: latest.time, value: latest.value, ...(trend ? { trend } : {}), cgm: true })
  }

  const segments: TimelineSegment[] = anchors.map((anchor, i) => {
    const nextAnchor = anchors[i + 1]
    const end = nextAnchor ? nextAnchor.time : now + futureMin * MIN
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
      const fromCgm = nextAnchor.cgm === true
      seg.next = {
        time: nextAnchor.time, predicted, actual: nextAnchor.value, error: nextAnchor.value - predicted, gapMin,
        labeled: !fromCgm && gapMin >= TIMELINE.pairMinGapMin,
        counted: !fromCgm && gapMin >= TIMELINE.pairMinGapMin && gapMin <= TIMELINE.pairMaxGapMin,
      }
    }
    return seg
  })

  const errs = segments.flatMap(s => (s.next?.counted ? [s.next.error] : []))
  const stats = errs.length > 0
    ? { count: errs.length, meanError: errs.reduce((a, b) => a + b, 0) / errs.length,
        mae: errs.reduce((a, b) => a + Math.abs(b), 0) / errs.length }
    : undefined

  const cgmStats: CgmHorizonStat[] = []
  for (const h of CGM.horizonsMin) {
    const errors: number[] = []
    for (const seg of segments) {
      if (seg.anchor.cgm) continue
      const target = seg.anchor.time + h * MIN
      if (target > now || target > seg.end) continue
      let best: CgmPoint | undefined
      for (const p of input.cgm ?? []) {
        if (!Number.isFinite(p.value) || p.time > seg.end || p.time > now) continue
        const d = Math.abs(p.time - target)
        if (d > CGM.matchMin * MIN) continue
        if (!best || d < Math.abs(best.time - target) || (d === Math.abs(best.time - target) && p.time < best.time)) best = p
      }
      if (best) errors.push(best.value - predictedAt(seg.points, best.time))
    }
    if (errors.length > 0) {
      cgmStats.push({
        horizonMin: h, count: errors.length,
        meanError: errors.reduce((a, b) => a + b, 0) / errors.length,
        mae: errors.reduce((a, b) => a + Math.abs(b), 0) / errors.length,
      })
    }
  }

  const last = segments[segments.length - 1]
  const current = last
    ? { bg: predictedAt(last.points, now), anchor: last.anchor, sinceMin: (now - last.anchor.time) / MIN }
    : undefined

  const insulinSeries = activitySeries(
    [...bolus, ...basalDoses], catalog, now - TIMELINE.pastMin * MIN, now + futureMin * MIN, 15,
  )
  return { segments, ...(current ? { current } : {}), ...(stats ? { stats } : {}),
    ...(cgmStats.length > 0 ? { cgmStats } : {}), insulinSeries }
}

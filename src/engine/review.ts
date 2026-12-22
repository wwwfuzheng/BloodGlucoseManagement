import type { EpochMs, PredictionPoint } from './types'

export type ReviewInput = {
  prediction: PredictionPoint[]
  review?: { dueAt: EpochMs; measuredAt?: EpochMs; actualBg?: number; interfered?: boolean }
}

/** 线性插值；超出范围取端点；空数组返回 NaN */
export function predictedAt(points: PredictionPoint[], t: EpochMs): number {
  if (points.length === 0) return NaN
  const first = points[0]!, last = points[points.length - 1]!
  if (t <= first.t) return first.bg
  if (t >= last.t) return last.bg
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!
    if (t <= b.t) return b.t === a.t ? b.bg : a.bg + ((b.bg - a.bg) * (t - a.t)) / (b.t - a.t)
  }
  return last.bg
}

export function reviewStats(trials: ReviewInput[]): {
  filled: number; clean: number; meanError: number; mae: number; pairs: { predicted: number; actual: number }[]
} {
  let filled = 0
  const pairs: { predicted: number; actual: number }[] = []
  for (const t of trials) {
    const r = t.review
    if (!r || typeof r.actualBg !== 'number' || !Number.isFinite(r.actualBg)) continue
    filled++
    if (r.interfered) continue
    const predicted = predictedAt(t.prediction, r.measuredAt ?? r.dueAt)
    if (!Number.isFinite(predicted)) continue
    pairs.push({ predicted, actual: r.actualBg })
  }
  const clean = pairs.length
  if (clean === 0) return { filled, clean, meanError: 0, mae: 0, pairs }
  const errs = pairs.map(p => p.actual - p.predicted)
  return {
    filled, clean,
    meanError: errs.reduce((a, b) => a + b, 0) / clean,
    mae: errs.reduce((a, b) => a + Math.abs(b), 0) / clean,
    pairs,
  }
}

export function shouldOfferExitCalibration(calibrationMode: boolean, clean: number): boolean {
  return calibrationMode && clean >= 10
}

import type { BgReading, TrialRecord } from '../data/schema'
import { between, buildReviewRow, matchingReadings, MATCH_MS, type ReviewHistory } from './reviewEvidence'

const MIN = 60_000
/** 旧版复盘没有读数 id，仍按当时核对的时间排除。 */
export function usedReadings(trials: TrialRecord[]) {
  const used = new Set<string>()
  const usedTimes = new Set<number>()
  for (const { review } of trials) {
    if (review?.actualBg === undefined) continue
    if (review.bgId) used.add(review.bgId)
    usedTimes.add(review.measuredAt ?? review.dueAt)
  }
  return (b: BgReading) => used.has(b.id) || usedTimes.has(b.time)
}

/** 只有「一条实测、一条到期试算」才能走快捷流程。完整复盘仍允许本人选读数、说明干扰。 */
export function quickMatches(trials: TrialRecord[], history: ReviewHistory, now: number, hypo: number) {
  const isUsed = usedReadings(trials)
  const possible = new Map<TrialRecord, BgReading>()
  const occurrences = new Map<string, number>()
  for (const t of trials) {
    const r = t.review
    if (!r || r.actualBg !== undefined || r.dueAt > now || t.createdAt > now) continue
    const nearby = between(history.bg, r.dueAt - MATCH_MS, r.dueAt + MATCH_MS)
    const hits = matchingReadings(t, nearby, now)
    for (const b of hits) occurrences.set(b.id, (occurrences.get(b.id) ?? 0) + 1)
    if (hits.length === 1) possible.set(t, hits[0]!)
  }
  const eligible = new Map<string, BgReading>()
  for (const [t, b] of possible) {
    if (isUsed(b) || occurrences.get(b.id) !== 1 || b.source === 'review') continue
    if (!(b.value >= 1.1 && b.value <= 33.3)) continue
    const minute = Math.floor(b.time / MIN) * MIN
    if (between(history.bg, minute, Math.min(now, minute + MIN - 1)).length !== 1) continue
    // 按实际测量时刻复核，覆盖预计核对时间之后、实际测量之前的加餐等变化。
    const check = buildReviewRow({
      ...t,
      targets: { ...t.targets, hypo: Math.max(t.targets.hypo, hypo) },
      review: { ...t.review!, actualBg: b.value, measuredAt: b.time, bgId: b.id },
    }, history, now)
    if (!check.low && check.quality !== 'excluded') eligible.set(t.id, b)
  }
  return eligible
}

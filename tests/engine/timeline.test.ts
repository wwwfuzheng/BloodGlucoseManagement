import { describe, it, expect } from 'vitest'
import { buildTimeline } from '../../src/engine/timeline'
import type { TimelineInput } from '../../src/engine/timeline'
import { predict } from '../../src/engine/predict'
import { withAssumedBasal } from '../../src/engine/basal'
import { INSULINS } from '../../src/engine/insulins'
import type { InsulinId } from '../../src/engine/types'
import { DAWN } from '../helpers'

const NOW = new Date(2026, 11, 10, 12).getTime()
const MIN = 60000
const P = { icr: 10, isf: 2.5 }
const FLAT_HABIT = { insulinId: 'glargineU300' as const, times: [], unitsPerDose: 0 }

function input(over: Partial<TimelineInput>): TimelineInput {
  return { now: NOW, readings: [], params: P, catalog: INSULINS, doses: [], meals: [], exercises: [],
    exerciseScale: 1, basalHabit: FLAT_HABIT, ...over }
}

describe('buildTimeline', () => {
  it('no readings → no segments, no current, no stats; insulin series 73 rows', () => {
    const t = buildTimeline(input({ readings: [] }))
    expect(t.segments).toEqual([]); expect(t.current).toBeUndefined(); expect(t.stats).toBeUndefined()
    expect(t.insulinSeries).toHaveLength(73)
    expect(t.insulinSeries[0]!.t).toBe(NOW - 720 * MIN); expect(t.insulinSeries.at(-1)!.t).toBe(NOW + 360 * MIN)
  })
  it('two flat anchors: segment ends at next anchor, error = actual − predicted', () => {
    const t = buildTimeline(input({ readings: [{ time: NOW - 300 * MIN, value: 7 }, { time: NOW - 120 * MIN, value: 5.5 }] }))
    expect(t.segments).toHaveLength(2)
    const [s0, s1] = t.segments
    expect(s0!.end).toBe(NOW - 120 * MIN); expect(s0!.points.at(-1)!.t).toBe(NOW - 120 * MIN)
    expect(s0!.next).toMatchObject({ predicted: 7, actual: 5.5, gapMin: 180, labeled: true, counted: true })
    expect(s0!.next!.error).toBeCloseTo(-1.5, 9)
    expect(s1!.end).toBe(NOW + 360 * MIN); expect(s1!.next).toBeUndefined()
    expect(t.current).toMatchObject({ sinceMin: 120 }); expect(t.current!.bg).toBeCloseTo(5.5, 9)
    expect(t.stats).toMatchObject({ count: 1 }); expect(t.stats!.meanError).toBeCloseTo(-1.5, 9)
  })
  it('可以指定往后推多久：最后一段和胰岛素作用都推到那里，统计不变', () => {
    const readings = [{ time: NOW - 300 * MIN, value: 7 }, { time: NOW - 120 * MIN, value: 5.5 }]
    const t = buildTimeline(input({ readings, futureMin: 480 })), base = buildTimeline(input({ readings }))
    expect(t.segments[1]!.end).toBe(NOW + 480 * MIN)
    expect(t.segments[1]!.points.at(-1)!.t).toBe(NOW + 480 * MIN)
    expect(t.insulinSeries.at(-1)!.t).toBe(NOW + 480 * MIN)
    expect(t.stats).toEqual(base.stats)
    expect(t.current).toEqual(base.current)
  })
  it('end point off the 5-minute grid is added exactly', () => {
    const t = buildTimeline(input({ readings: [{ time: NOW - 100 * MIN, value: 7 }, { time: NOW - 37 * MIN, value: 6 }] }))
    const pts = t.segments[0]!.points
    expect(pts.at(-1)!.t).toBe(NOW - 37 * MIN); expect(pts.at(-2)!.t).toBe(NOW - 40 * MIN)
  })
  it('stats count only pairs 30–360 min apart; labels need ≥ 30 min', () => {
    const t = buildTimeline(input({ readings: [
      { time: NOW - 600 * MIN, value: 8 }, { time: NOW - 360 * MIN, value: 6 },   // gap 240, err −2
      { time: NOW - 350 * MIN, value: 6.5 },                                         // gap 10, err +0.5, not labeled/counted
      { time: NOW - 180 * MIN, value: 7.5 },                                         // gap 170, err +1
      { time: NOW - 179 * MIN, value: 7.5 },                                         // gap 1
    ] }))
    expect(t.segments.map(s => s.next?.labeled)).toEqual([true, false, true, false, undefined])
    expect(t.stats!.count).toBe(2)
    expect(t.stats!.meanError).toBeCloseTo(-0.5, 9); expect(t.stats!.mae).toBeCloseTo(1.5, 9)
  })
  it('pairs over 360 min are labeled but not counted', () => {
    const t = buildTimeline(input({ readings: [{ time: NOW - 1000 * MIN, value: 9 }, { time: NOW - 400 * MIN, value: 6 }] }))
    expect(t.segments[0]!.next).toMatchObject({ gapMin: 600, labeled: true, counted: false })
    expect(t.stats).toBeUndefined()
  })
  it('readings older than 24 h or later than now are ignored', () => {
    const t = buildTimeline(input({ readings: [{ time: NOW - 1441 * MIN, value: 7 }, { time: NOW + 2 * MIN, value: 7 }] }))
    expect(t.segments).toEqual([])
  })
  it('same timestamp keeps the last reading', () => {
    const t = buildTimeline(input({ readings: [{ time: NOW - 60 * MIN, value: 6 }, { time: NOW - 60 * MIN, value: 9 }] }))
    expect(t.segments).toHaveLength(1); expect(t.segments[0]!.anchor.value).toBe(9)
  })
  it('recorded trend is used; missing trend is flat', () => {
    const t = buildTimeline(input({ readings: [{ time: NOW - 60 * MIN, value: 8, trend: 'down' }] }))
    const at30 = t.segments[0]!.points.find(p => p.t === NOW - 30 * MIN)!
    expect(at30.bg).toBeCloseTo(8 - 0.08 * 15, 9)
  })
  it('segment equals predict() from the anchor with all records (dose at anchor time counts after it)', () => {
    const A = NOW - 200 * MIN
    const doses = [{ time: A, insulinId: 'aspart' as const, units: 2 }, { time: NOW - 26 * 60 * MIN, insulinId: 'glargineU300' as const, units: 20 }]
    const meals = [{ time: A + 10 * MIN, carbs: 30, absorptionMin: 180 }]
    const habit = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 }
    const t = buildTimeline(input({ readings: [{ time: A, value: 9 }], doses, meals, basalHabit: habit }))
    const basalDoses = withAssumedBasal([doses[1]!], habit, NOW)
    const p = predict({ now: A, bg: 9, trend: 'flat', params: P, catalog: INSULINS, doses: [doses[0]!], meals,
      basal: { habit, doses: basalDoses }, exercise: { events: [], scale: 1 }, untilMin: 560 })
    const seg = t.segments[0]!
    expect(seg.points.slice(0, -1)).toEqual(p.points.filter(x => x.t < seg.end))
    const noDose = buildTimeline(input({ readings: [{ time: A, value: 9 }], doses: [doses[1]!], meals, basalHabit: habit }))
    expect(seg.points.at(-1)!.bg).toBeLessThan(noDose.segments[0]!.points.at(-1)!.bg) // the dose at A is counted after it
  })
  it('doses with an unknown insulin are skipped', () => {
    const readings = [{ time: NOW - 60 * MIN, value: 7 }]
    const bad = [{ time: NOW - 30 * MIN, insulinId: 'gone' as unknown as InsulinId, units: 4 }]
    expect(buildTimeline(input({ readings, doses: bad }))).toEqual(buildTimeline(input({ readings })))
  })
})

describe('buildTimeline with CGM', () => {
  const pts = (...xs: [number, number][]) => xs.map(([m, v]) => ({ time: NOW - m * MIN, value: v }))
  it('no CGM, or an empty list, changes nothing', () => {
    const r = { readings: [{ time: NOW - 300 * MIN, value: 7 }, { time: NOW - 120 * MIN, value: 5.5 }] }
    expect(buildTimeline(input({ ...r, cgm: [] }))).toEqual(buildTimeline(input(r)))
  })
  it('the latest CGM reading after the last recorded BG becomes the last anchor, with a fitted trend', () => {
    const cgm = Array.from({ length: 16 }, (_, i) => ({ time: NOW - (25 - i) * MIN, value: 6 + 0.08 * i }))
    const t = buildTimeline(input({ readings: [{ time: NOW - 200 * MIN, value: 7 }], cgm }))
    const last = t.segments.at(-1)!
    expect(last.anchor).toEqual({ time: NOW - 10 * MIN, value: cgm.at(-1)!.value, trend: 'up', cgm: true })
    expect(t.segments[0]!.next).toMatchObject({ labeled: false, counted: false })
    expect(t.stats).toBeUndefined()
    expect(t.current!.anchor.cgm).toBe(true)
  })
  it('a CGM anchor with too few readings to fit a trend has no trend key (predicts flat)', () => {
    const t = buildTimeline(input({ cgm: pts([30, 6.1]) }))
    expect('trend' in t.segments[0]!.anchor).toBe(false)
  })
  it('a recorded BG at or after the latest CGM reading → no CGM anchor', () => {
    for (const recordedAt of [10, 5]) {
      const t = buildTimeline(input({ readings: [{ time: NOW - recordedAt * MIN, value: 7 }], cgm: pts([10, 6]) }))
      expect(t.segments.map(s => s.anchor.cgm)).toEqual([undefined])
    }
  })
  it('CGM only → one CGM anchor; points later than now or older than 24 h are ignored', () => {
    const t = buildTimeline(input({ cgm: [...pts([1500, 9], [30, 6.1]), { time: NOW + 2 * MIN, value: 9 }] }))
    expect(t.segments).toHaveLength(1); expect(t.segments[0]!.anchor).toMatchObject({ time: NOW - 30 * MIN, value: 6.1, cgm: true })
  })
  it('horizon stats: 1/2/3 h after each recorded BG against the nearest CGM reading within 5 minutes', () => {
    const t = buildTimeline(input({
      readings: [{ time: NOW - 200 * MIN, value: 7 }],
      cgm: pts([137, 6.5], [143, 9], [84, 8], [20, 7.2]), // 1 h target NOW−140: NOW−137 and NOW−143 tie at 3 min → the earlier (NOW−143, 9)
    }))
    expect(t.cgmStats!.map(s => [s.horizonMin, s.count])).toEqual([[60, 1], [120, 1], [180, 1]])
    expect(t.cgmStats![0]!.meanError).toBeCloseTo(2, 9)    // 9 − 7
    expect(t.cgmStats![1]!.meanError).toBeCloseTo(1, 9)    // NOW−84 is 4 min from NOW−80
    expect(t.cgmStats![2]!.mae).toBeCloseTo(0.2, 9)        // NOW−20 is the CGM anchor, also the segment end
  })
  it('a horizon past now or past the segment end, or with no reading within 5 min, is not compared', () => {
    const t = buildTimeline(input({
      readings: [{ time: NOW - 150 * MIN, value: 7 }, { time: NOW - 60 * MIN, value: 6 }],
      // latest CGM (NOW−70) is older than the last BG, so no CGM anchor.
      // First BG: 1 h (NOW−90) compared; 2 h is past its segment end (NOW−60).
      // Second BG: 1 h is now but no reading within 5 min; 2 h is past now.
      cgm: pts([90, 6.6], [70, 6.3]),
    }))
    expect(t.cgmStats).toEqual([{ horizonMin: 60, count: 1, meanError: expect.closeTo(-0.4, 9), mae: expect.closeTo(0.4, 9) }])
  })
})

describe('buildTimeline 早上会升', () => {
  it('每一段推算都算上', () => {
    const at = (h: number) => new Date(2026, 11, 10, h).getTime()
    const t = buildTimeline(input({
      readings: [{ time: at(8), value: 6 }, { time: at(11), value: 9.3 }],
      params: { ...P, icrBreakfast: undefined, dawn: DAWN },
    }))
    expect(t.segments[0]!.next!.error).toBeCloseTo(0, 9)
  })
})

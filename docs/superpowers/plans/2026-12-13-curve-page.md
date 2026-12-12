# 曲线页（推算 + 手动订正）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a 「曲线」 tab. It shows the BG curve estimated from records (piecewise from each BG reading, with prediction errors marked) and the insulin action curve, both from 12 h ago to 6 h ahead. The user can correct the estimate by entering a CGM reading.

**Architecture:**
- A new pure engine function `buildTimeline` in `src/engine/timeline.ts`. It calls the existing `predict()` once per anchor (BG reading). `predict()` gains an optional `untilMin` so a segment can reach the next anchor.
- A new chart option builder `curveChartOption` and its `CurveChart.vue` wrapper draw the segments, the anchors and the event markers.
- `CurvePage.vue` (route `/curve`) shows the estimate card, the two charts, the error statistics and a correction sheet. The correction is saved through the existing `records.addBg` as a `source: 'manual'` reading.

**Tech Stack:** Vue 3.5 + TypeScript, Vant 4, Pinia, ECharts 6 (vue-echarts), Dexie 4, Vitest 5 (globals off; UI tests start with `// @vitest-environment happy-dom`; `fake-indexeddb` through `tests/helpers.ts` `freshRepo()`).

**Spec:** `docs/superpowers/specs/2026-12-12-curve-page-design.md`

## Global Constraints

- Pure front end with local IndexedDB. **No schema change.** A correction is a normal `BgReading` with `source: 'manual'`.
- `src/engine` stays pure. Estimation reuses `predict()`. When `untilMin` is absent, `predict()` output is byte-for-byte unchanged, so existing tests must pass untouched.
- Constants (exact, from the spec):
  - chart window: past 720 min, future 360 min
  - anchors: readings within the last 1440 min and not later than now
  - counted pair gap: 30–360 min inclusive
  - error label only when the gap is ≥ 30 min
  - stale: more than 240 min since the last anchor
  - "差不多": |mean error| < 0.3
  - insulin series: 15-min steps
- Error = actual − predicted. Positive means the prediction was lower.
  - Display has one decimal: `+0.4`, `−1.2` (U+2212 minus), `0.0`.
- Every estimated number in the UI says 估计 or 约. Anchors must look clearly different from the lines.
- All segments use the **current** params (`profile.params`) and `profile.exerciseScale`.
- Assumed long-acting doses come from one `withAssumedBasal(recordedBasal, habit, now, basalDismissedOn)` call shared by all segments.
- The page never feeds the trial page and gives no dosing or eating advice.
- Must work at 375 px wide. `npm run build:html` must keep working (no new dependencies).
- Never stage the unrelated uncommitted files: `vite.config.ts`, `package.json`, `.gitignore`, `scripts/`, `.claude/`.
- Copy strings below are exact.

## Review Focus

1. **No reading in the last 24 h** (fresh install, or back after a break). The page shows the empty-state copy, the insulin chart still works, and nothing throws. Task 3 test.
2. **Two readings at the same minute, or a few minutes apart.** A trial confirm and a low-sheet record can land in the same minute. The duplicate collapses to one anchor, and a pair less than 30 min apart gets no error label. Task 1 and Task 2 tests.
3. **Last anchor 12–24 h old.** Its segment starts before the window. It is clipped to the window, the estimate is shown greyed with the stale hint, and stats ignore pairs over 360 min. Task 1, Task 2 and Task 3 tests.
4. **Estimate below 2 or negative** (large insulin on board). The chart floors at 2 and labels it "<2". The card shows "约 <2" and the low hint. Task 2 and Task 3 tests.
5. **A dose record whose insulin is not in the current catalog** (left over from an old backup). It is skipped like `runTrial` does, with no crash. Task 1 test.

---

### Task 1: Engine — `predict` `untilMin` and `buildTimeline`

**Files:**
- Modify: `src/engine/predict.ts`
- Create: `src/engine/timeline.ts`
- Test: `tests/engine/predict.test.ts`, `tests/engine/timeline.test.ts` (new)

**Interfaces:**
- Consumes:
  - `predict`, `PredictInput` (`src/engine/predict.ts`)
  - `withAssumedBasal` (`src/engine/basal.ts`)
  - `activitySeries` (`src/engine/insulinCurve.ts`)
  - `predictedAt(points, t)` (`src/engine/review.ts`): linear interpolation
- Produces:
  - `PredictInput.untilMin?: number`
  - from `src/engine/timeline.ts`:

```ts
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
export function buildTimeline(input: TimelineInput): Timeline
```

Rules for `buildTimeline`:
- **Doses:** drop doses whose `insulinId` is not in `catalog`, then split them by `catalog[id].role`. Basal doses are `withAssumedBasal(recordedBasal, basalHabit, now, basalDismissedOn)`.
- **Anchors:**
  - Keep readings with a finite value and `now − 1440 min ≤ time ≤ now`.
  - Sort them stably by time.
  - At equal times, keep the last one in input order.
- **Segments:** for each anchor, `end` is the next anchor's time, or `now + 360 min` for the last anchor.
  - Call `predict({ now: anchor.time, bg: anchor.value, trend: anchor.trend ?? 'flat', params, catalog, doses: bolus, meals, basal: { habit, doses: basalDoses }, exercise: { events: exercises, scale: exerciseScale }, untilMin: (end − anchor.time) / MIN })`.
  - `points` are the predicted points with `t < end`, plus a final point `{ t: end, bg: predictedAt(rawPoints, end) }`.
- **`next`** (every segment except the last):
  - `predicted` is the last point's bg, `actual` is the next anchor's value, and `error = actual − predicted` (raw, not rounded).
  - `gapMin = (next.time − anchor.time) / MIN`.
  - `labeled = gapMin ≥ 30`.
  - `counted = 30 ≤ gapMin ≤ 360`.
- **`stats`:** taken over counted pairs. `meanError` is the mean of `error`, and `mae` is the mean of |error|. It is omitted when no pair is counted.
- **`current`:** computed from the last segment. `bg = predictedAt(points, now)` and `sinceMin = (now − anchor.time) / MIN`. It is omitted when there are no anchors.
- **`insulinSeries`:** `activitySeries([...bolus, ...basalDoses], catalog, now − 720 min, now + 360 min, 15)`.

- [ ] **Step 1: Commit the spec and this plan**

```bash
git add docs/superpowers/specs/2026-12-12-curve-page-design.md docs/superpowers/plans/2026-12-13-curve-page.md
git commit -m "docs: curve page spec and plan"
```

- [ ] **Step 2: Write the failing `predict` tests** (append to `tests/engine/predict.test.ts`, reusing its `base`, `NOW` and `MIN`)

```ts
describe('predict untilMin', () => {
  it('without untilMin nothing changes', () => {
    expect(predict({ ...base, untilMin: undefined })).toEqual(predict(base))
  })
  it('extends points to now + untilMin (rounded up to 5) without changing eventual/horizon', () => {
    const a = predict(base), b = predict({ ...base, untilMin: 601 })
    expect(b.points.at(-1)!.t).toBe(NOW + 605 * MIN)
    expect(b.horizonMin).toBe(a.horizonMin); expect(b.eventual).toBe(a.eventual)
    expect(b.points.slice(0, a.points.length)).toEqual(a.points)
  })
  it('a shorter untilMin keeps the normal length', () => {
    expect(predict({ ...base, untilMin: 100 }).points).toHaveLength(73)
  })
  it('exercise effect still applies past the old display span', () => {
    const ex = { events: [{ time: NOW + 400 * MIN, kind: 'jog' as const, durationMin: 30 }], scale: 1 }
    const basal = { habit: { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 },
      doses: [{ time: NOW - 4 * 3_600_000, insulinId: 'glargineU300' as const, units: 20 }] }
    const p = predict({ ...base, basal, exercise: ex, untilMin: 600 })
    const q = predict({ ...base, basal, untilMin: 600 })
    expect(p.points.at(-1)!.bg).toBeLessThan(q.points.at(-1)!.bg)
  })
})
```

- [ ] **Step 3: Run them to verify they fail**

Run: `npx vitest run tests/engine/predict.test.ts`
Expected: FAIL. `untilMin` is ignored, so the last point is at 360 min and not 605.

- [ ] **Step 4: Implement `untilMin` in `predict`**

Let `until = Math.ceil((input.untilMin ?? 0) / 5 - 1e-9) * 5`. Use `Math.max(horizonMin, display, until)` both for the point count and for `exerciseEffectFn`'s `spanMin`. `horizonMin`, `eventual` and `exerciseDelta` stay as they are.

- [ ] **Step 5: Run predict tests to verify they pass**

Run: `npx vitest run tests/engine/predict.test.ts`
Expected: PASS (old and new tests).

- [ ] **Step 6: Write the failing timeline tests** (`tests/engine/timeline.test.ts`)

Fixture: `NOW = new Date(2026, 11, 10, 12).getTime()`, `P = { icr: 10, isf: 2.5 }`, `catalog = INSULINS`. Use `FLAT_HABIT = { insulinId: 'glargineU300', times: [], unitsPerDose: 0 }`: it has no assumed basal and zero steady state, so with no events every segment is flat. Write a helper `input(over)` that builds a `TimelineInput` with empty doses, meals and exercises, `exerciseScale: 1` and `basalHabit: FLAT_HABIT`.

```ts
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
```

- [ ] **Step 7: Run them to verify they fail**

Run: `npx vitest run tests/engine/timeline.test.ts`
Expected: FAIL with "Cannot find module '../../src/engine/timeline'".

- [ ] **Step 8: Implement `src/engine/timeline.ts`** following the rules above.

- [ ] **Step 9: Run the engine tests and the type check**

Run: `npx vitest run tests/engine && npx vue-tsc -b`
Expected: all PASS; tsc prints nothing.

- [ ] **Step 10: Commit**

```bash
git add src/engine/predict.ts src/engine/timeline.ts tests/engine/predict.test.ts tests/engine/timeline.test.ts
git commit -m "feat(engine): timeline of predictions anchored at each BG reading"
```

---

### Task 2: Curve chart — `curveChartOption`, marker and label helpers, `CurveChart.vue`

**Files:**
- Modify: `src/ui/chartOptions.ts` (add `curveChartOption`; move the exercise-area builder out of `bgChartOption` into a shared local function, keeping `bgChartOption`'s output unchanged)
- Modify: `src/ui/colors.ts` (add `measured: '#343a40'`, the anchor dots)
- Create: `src/ui/curve.ts`, `src/components/CurveChart.vue`
- Test: `tests/ui/curve.test.ts` (new), `tests/ui/chartOptions.test.ts`

**Interfaces:**
- Consumes: `Timeline`, `TimelineSegment` and `buildTimeline` from Task 1; `shortInsulinName` (`src/ui/insulinLabel.ts`); `formatHHmm`.
- Produces:

```ts
// src/ui/curve.ts
export interface CurveMarker { t: EpochMs; text: string }
export function fmtError(e: number): string            // one decimal: '+0.4' | '−1.3' (U+2212) | '0.0'
export function curveMarkers(
  doses: { time: EpochMs; insulinId: InsulinId; units: number }[], meals: { time: EpochMs; totalCarbs: number }[],
  catalog: InsulinCatalog, from: EpochMs, to: EpochMs,
): CurveMarker[]   // bolus doses → `${shortInsulinName(def)} ${units}`, meals → `吃 ${Math.round(totalCarbs)} 克`; within [from, to]; basal and unknown insulin skipped; sorted by t
// src/ui/chartOptions.ts
export function curveChartOption(a: {
  segments: TimelineSegment[]; now: EpochMs; from: EpochMs; to: EpochMs; targets: Targets
  exercises: { from: EpochMs; to: EpochMs; label: string }[]; markers: CurveMarker[]
}): object
// src/components/CurveChart.vue — props are the same object fields as curveChartOption's argument; chart height 240px
```

`curveChartOption` contents:
- `xAxis`: time axis with `min: from` and `max: to`, using the same label formatter as `bgChartOption`.
- `yAxis`:
  - `yMin = max(0, floor(min(lowest shown value, targets.hypo) − 1))`.
  - `yMax = ceil(max(targets.high, highest shown value) + 1)`.
  - "Shown" covers line points and anchors inside the window, each floored at 2.
- **Lines:**
  - Each segment's points are clipped to `[from, to]` and floored at 2 for display.
  - Each segment gives one `line` series named `推算` with points `t ≤ now`: solid, width 2.5, `COLORS.primary`.
  - Only the last segment also gives a `line` series named `推算（未来）` with points `t ≥ now`: dashed, same colour.
  - Lines use `showSymbol: false`, `smooth: true`.
  - Series that are empty after clipping are omitted.
- **Anchors:** one `scatter` series named `实测`, with symbol size 9 and `COLORS.measured`.
  - Its data is one item per anchor inside the window: `[time, shown value]`.
  - The label is shown on top with fontSize 11: `fmtError(prev.next.error)` when the previous segment's `next.labeled` is true, otherwise empty.
- **Markers:** a `scatter` series named `事件` at `y = yMin`, with symbol `triangle`, size 8 and `COLORS.text2`.
  - The label is below, fontSize 10, showing the marker text.
  - It uses `labelLayout: { hideOverlap: true }`.
- On the first line series (or the anchors series when there is no line), using the same colours and labels as `bgChartOption`:
  - `markArea`: the hypo and target bands plus the exercise areas.
  - `markLine`: the safe-low line plus a `现在` line at `xAxis: now`.
- **Tooltip:** `trigger: 'axis'`, `confine: true`. The formatter receives the ECharts axis items (`{ seriesName, value: [t, y], dataIndex }`).
  - If an `实测` item is present, it shows `HH:mm　实际 7.5（预测 6.3，差 +1.2）`. Without a labeled previous pair it shows `HH:mm　实际 7.5`.
  - Otherwise it uses the first `推算`/`推算（未来）` item and shows `HH:mm　约 6.8`.
  - Values below 2 show as `<2`. The raw values come from the segments, not the floored data.

- [ ] **Step 1: Write the failing helper tests** (`tests/ui/curve.test.ts`)

```ts
it('fmtError', () => {
  expect(fmtError(0.44)).toBe('+0.4'); expect(fmtError(-1.26)).toBe('−1.3')
  expect(fmtError(0.04)).toBe('0.0'); expect(fmtError(-0.04)).toBe('0.0')
})
it('curveMarkers: bolus and meals inside the window, sorted; basal and unknown skipped', () => {
  const T = new Date(2026, 0, 5, 12).getTime(), H = 3_600_000
  const m = curveMarkers(
    [{ time: T - 2 * H, insulinId: 'aspart', units: 4.5 }, { time: T - 3 * H, insulinId: 'glargineU300', units: 20 },
     { time: T - 1 * H, insulinId: 'gone' as InsulinId, units: 2 }, { time: T - 20 * H, insulinId: 'aspart', units: 6 }],
    [{ time: T - 2.5 * H, totalCarbs: 44.6 }], INSULINS, T - 12 * H, T + 6 * H)
  expect(m).toEqual([{ t: T - 2.5 * H, text: '吃 45 克' }, { t: T - 2 * H, text: '门冬 4.5' }])
})
```

- [ ] **Step 2: Write the failing chart tests** (append to `tests/ui/chartOptions.test.ts`)

Build segments with `buildTimeline` and the flat fixture from Task 1. Readings are 7 at `T0 − 300 min` and 5.5 at `T0 − 120 min`. Use `now = T0`, `from = T0 − 720 min`, `to = T0 + 360 min` and `targets = DEFAULT_TARGETS`.

```ts
it('curve: solid past per segment, dashed future on the last, anchors labeled with the error', () => {
  const o = curveChartOption({ segments, now: T0, from, to, targets: DEFAULT_TARGETS, exercises: [], markers: [] }) as any
  const lines = o.series.filter((s: any) => s.type === 'line')
  expect(lines.map((s: any) => [s.name, s.lineStyle.type])).toEqual([['推算', 'solid'], ['推算', 'solid'], ['推算（未来）', 'dashed']])
  const dots = o.series.find((s: any) => s.name === '实测')
  expect(dots.data).toEqual([[T0 - 300 * MIN, 7], [T0 - 120 * MIN, 5.5]])
  expect(dots.data.map((_: unknown, i: number) => dots.label.formatter({ dataIndex: i }))).toEqual(['', '−1.5'])
  expect(o.xAxis.min).toBe(from); expect(o.xAxis.max).toBe(to)
})
it('curve: a segment starting before the window is clipped', () => { /* reading at T0 − 1000 min only → every line point t ≥ from, and no 实测 data */ })
it('curve: values below 2 are drawn at 2 and the tooltip says <2', () => { /* one reading 2.5 at T0 − 60 min, 6 U aspart at T0 − 60 min; tooltip at a point below 2 → 'HH:mm　约 <2' */ })
it('curve: tooltip on an anchor shows actual, predicted and the error', () => {
  /* formatter([{ seriesName: '实测', value: [T0 - 120 * MIN, 5.5], dataIndex: 1 }]) → `${formatHHmm(T0 - 120 * MIN)}　实际 5.5（预测 7.0，差 −1.5）`;
     dataIndex 0 → `${formatHHmm(T0 - 300 * MIN)}　实际 7.0` */
})
it('curve: markers sit on the bottom edge with their text; exercise and bands reused', () => {
  /* markers [{ t: T0 - 60 * MIN, text: '吃 45 克' }] → 事件 series data [[T0 - 60 * MIN, o.yAxis.min]], label.formatter → '吃 45 克';
     an exercise span in the window → markArea has an item with COLORS.exerciseFill; markLine has the 现在 line at T0 */
})
```

The `bgChartOption` tests already in that file must stay unchanged and passing.

- [ ] **Step 3: Run them to verify they fail**

Run: `npx vitest run tests/ui/curve.test.ts tests/ui/chartOptions.test.ts`
Expected: FAIL (missing exports).

- [ ] **Step 4: Implement `src/ui/curve.ts`, `curveChartOption`, `COLORS.measured`, and `CurveChart.vue`**

`CurveChart.vue` mirrors `BgChart.vue`: it uses `VChart` with `autoresize`, imports `./echarts` (Line and Scatter are already registered), and has the class `chart` with height 240px.

- [ ] **Step 5: Run the UI tests and the type check**

Run: `npx vitest run tests/ui tests/components && npx vue-tsc -b`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add src/ui/chartOptions.ts src/ui/colors.ts src/ui/curve.ts src/components/CurveChart.vue tests/ui/curve.test.ts tests/ui/chartOptions.test.ts
git commit -m "feat(ui): curve chart with prediction segments, anchors and markers"
```

---

### Task 3: Curve page — route, tab, estimate card, charts, stats

**Files:**
- Create: `src/pages/CurvePage.vue`
- Modify: `src/router.ts` (route `{ path: '/curve', component: () => import('./pages/CurvePage.vue'), meta: { title: '曲线' } }`), `src/App.vue` (tab item `to="/curve"`, label `曲线`, placed second), `src/components/ui/TabIcon.vue` (name `'curve'`: an axis `M3 20h18` plus the polyline `M4 16l4.5-5 4 3 7.5-8`)
- Modify: `src/ui/curve.ts` (add `fmtSince`, `statsLine`)
- Test: `tests/pages/CurvePage.test.ts` (new), `tests/ui/curve.test.ts`, `tests/components/ui.test.ts` (tab count 4 → 5), `tests/router.test.ts` (`/curve` resolves)

**Interfaces:**
- Consumes:
  - `buildTimeline` and `TIMELINE` (Task 1); `CurveChart` and `curveMarkers` (Task 2); `InsulinChart`.
  - Stores: `useProfileStore` (`params`, `profile.basalHabit`, `catalog`, `targets`, `exerciseScale`) and `useRecordsStore` (`loadRecent`, `bg`, `doses`, `meals`, `exercises`, `history`).
  - `useRepository().getMeta()` gives `basalReminderDismissedOn`. If it fails, treat it as undefined, like `trial.loadMeta`.
- Produces:

```ts
export function fmtSince(min: number): string   // floor: 35 → '35 分钟', 60 → '1 小时', 130 → '2 小时 10 分', 0 → '0 分钟'
export function statsLine(s: { count: number; meanError: number; mae: number }): string
```

`statsLine` gives `最近 24 小时对比 ${count} 次：${head}，平均相差 ${mae.toFixed(1)}`, where `head` is:
- `预测和实际差不多` when |meanError| < 0.3;
- otherwise `预测平均比实际低 ${x}` when meanError > 0;
- otherwise `预测平均比实际高 ${x}`, where x = |meanError|.toFixed(1).

The page, top to bottom:
- **`PageHeader`**: title `曲线`, subtitle `按记录推算的血糖，和动态血糖仪对一对`.
- **Estimate card** (`.estimate`):
  - **With `current`:**
    - `.est-value` shows `现在估计约 ${v}`. Here `v` is `<2` when bg < 2, otherwise bg.toFixed(1).
    - `.est-from` shows `按 ${HH:mm} 的 ${anchor.value.toFixed(1)} 推算，已过 ${fmtSince(sinceMin)}`.
    - Button `订正血糖` (Task 4 wires it; in this task it can be present but inert).
    - If `sinceMin > 240`, `.est-value` gets class `stale` (colour `var(--c-text3)` / `COLORS.text3`) and a line `隔得越久越不准，看一下动态血糖仪并订正`.
    - If `bg < profile.targets.safeLow`, `.est-value` gets class `low` (`COLORS.lowText`) and a line `估计偏低，看一下动态血糖仪`.
    - `low` wins over `stale` for colour. Both lines can show.
  - **Without `current`:** `最近 24 小时没有血糖记录。点「订正血糖」，填一个动态血糖仪的读数就能开始推算`, plus the same button.
- **Chart card:**
  - Segmented buttons `推算血糖` / `胰岛素作用曲线`, copying the `.seg.wide` styles from TrialPage into this page's scoped styles.
  - `CurveChart` is fed with:
    - `segments`, `now`, `from = now − 720 min`, `to = now + 360 min` and `profile.targets`;
    - `exercises` from records within the window, `{ from: time, to: time + duration, label: 走路 | 慢跑 }`;
    - `markers = curveMarkers(records.doses, records.meals, catalog, from, to)`.
  - `InsulinChart` gets `:series="timeline.insulinSeries" :now="now"`.
  - With no `current`, the chart tab defaults to the insulin chart, and the BG tab shows the text `还没有可推算的血糖`.
- **Stats card:** shown only when `timeline.stats` is present. It shows `statsLine(stats)`.
- **Refresh:**
  - On mount: set `now = Date.now()`, then load records (`loadRecent(now)`) and meta.
  - `setInterval` every 60 000 ms sets `now = Date.now()`.
  - On `visibilitychange` to visible: set `now` and reload records.
  - Clean up on unmount.
  - If loading fails, show `读取记录失败，请稍后再试` instead of the cards.
- `timeline` is a computed `buildTimeline({...})`. It is undefined while the profile or params are missing.

- [ ] **Step 1: Write the failing helper tests** (append to `tests/ui/curve.test.ts`)

```ts
it('fmtSince', () => {
  expect(fmtSince(0)).toBe('0 分钟'); expect(fmtSince(35.9)).toBe('35 分钟')
  expect(fmtSince(60)).toBe('1 小时'); expect(fmtSince(130)).toBe('2 小时 10 分')
})
it('statsLine', () => {
  expect(statsLine({ count: 3, meanError: -0.62, mae: 1.14 })).toBe('最近 24 小时对比 3 次：预测平均比实际高 0.6，平均相差 1.1')
  expect(statsLine({ count: 1, meanError: 1.04, mae: 1.04 })).toBe('最近 24 小时对比 1 次：预测平均比实际低 1.0，平均相差 1.0')
  expect(statsLine({ count: 2, meanError: 0.2, mae: 0.9 })).toBe('最近 24 小时对比 2 次：预测和实际差不多，平均相差 0.9')
})
```

- [ ] **Step 2: Write the failing page tests** (`tests/pages/CurvePage.test.ts`)

Copy the `setup()` pattern from `tests/pages/TrialPage.test.ts`:
- `NOW = new Date(2026, 0, 5, 12, 0)`.
- Fake `Date`, `setInterval` and `clearInterval`.
- Call `completeSetup` with aspart, glargine U300 20 U at 08:00, and habits 6/6/8.
- Accept an optional `beforeMount` that saves readings through `useRepository().saveBg`, using the helper `const saveBg = (time: number, value: number) => useRepository().saveBg({ id: newId(), time, value, source: 'manual' })`.
- Mount `CurvePage` with stubs `{ CurveChart: true, InsulinChart: true }`.

```ts
it('no reading in 24 h → empty-state copy, insulin chart shown', async () => {
  const { wrapper } = await setup()
  expect(wrapper.text()).toContain('最近 24 小时没有血糖记录。点「订正血糖」，填一个动态血糖仪的读数就能开始推算')
  expect(wrapper.findComponent({ name: 'InsulinChart' }).exists()).toBe(true)
})
it('estimate card from the latest reading', async () => {
  const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 130 * MIN, 7.5) })
  expect(wrapper.find('.est-value').text()).toMatch(/^现在估计约 \d+\.\d$/)
  expect(wrapper.text()).toContain('按 09:50 的 7.5 推算，已过 2 小时 10 分')
  expect(wrapper.find('.est-value').classes()).not.toContain('stale')
})
it('the "since" text advances with the minute timer', async () => {
  const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 130 * MIN, 7.5) })
  vi.advanceTimersByTime(60_000); vi.setSystemTime(NOW + 60_000); await flushPromises()
  expect(wrapper.text()).toContain('已过 2 小时 11 分')
})
it('over 4 h → greyed with the stale hint', async () => {
  const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 300 * MIN, 7.5) })
  expect(wrapper.find('.est-value').classes()).toContain('stale')
  expect(wrapper.text()).toContain('隔得越久越不准，看一下动态血糖仪并订正')
})
it('estimate under the safe low → low class and hint', async () => {
  const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 5 * MIN, 4.4) })
  expect(wrapper.find('.est-value').classes()).toContain('low')
  expect(wrapper.text()).toContain('估计偏低，看一下动态血糖仪')
})
it('estimate below 2 shows <2', async () => {
  /* reading 3.0 at NOW − 180 min + 10 U aspart dose at NOW − 180 min saved via repo.saveDose → '.est-value' text '现在估计约 <2' */
})
it('stats card appears with a counted pair', async () => {
  const { wrapper } = await setup({ beforeMount: async () => { await saveBg(NOW - 360 * MIN, 8); await saveBg(NOW - 180 * MIN, 6) } })
  expect(wrapper.text()).toContain('最近 24 小时对比 1 次：')
})
```

Update `tests/components/ui.test.ts` to expect 5 tab icons. In `tests/router.test.ts`, add: after setup, `router.push('/curve')` resolves to `/curve`.

- [ ] **Step 3: Run them to verify they fail**

Run: `npx vitest run tests/ui/curve.test.ts tests/pages/CurvePage.test.ts tests/components/ui.test.ts tests/router.test.ts`
Expected: FAIL (missing page, route and helpers; the tab count is 4).

- [ ] **Step 4: Implement the helpers, `CurvePage.vue`, the route, the tab and the icon**

- [ ] **Step 5: Run the whole suite and the type check**

Run: `npx vitest run && npx vue-tsc -b`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add src/pages/CurvePage.vue src/router.ts src/App.vue src/components/ui/TabIcon.vue src/ui/curve.ts tests/pages/CurvePage.test.ts tests/ui/curve.test.ts tests/components/ui.test.ts tests/router.test.ts
git commit -m "feat(curve): curve page with estimate, charts and error stats"
```

---

### Task 4: Correction sheet

**Files:**
- Create: `src/ui/localTime.ts`
- Modify:
  - `src/pages/CurvePage.vue` (correction popup)
  - `src/pages/TrialPage.vue` and `src/pages/RecordsPage.vue`: replace their local `toLocalInput` copies with the shared one
- Test: `tests/ui/localTime.test.ts` (new), `tests/pages/CurvePage.test.ts`

**Interfaces:**
- Consumes: `records.addBg(b: Omit<BgReading, 'id'>, now)` (validates, saves, then `loadRecent(now)`); `TrendPicker` (`v-model: Trend`).
- Produces: `export function toLocalInput(t: EpochMs): string`, which gives `YYYY-MM-DDTHH:mm` in local time.

The sheet is a Vant `van-popup`: `position="bottom"`, `round`, opened by `订正血糖`. Its contents:
- Title `订正血糖`.
- Line `血糖`: an `input.c-bg` with `inputmode="decimal"` and suffix `mmol/L`. It starts empty each time the sheet opens.
- Line `时间`: an `input.c-time` with `type="datetime-local"`. It defaults to `toLocalInput(Date.now())` each time the sheet opens.
- Line `趋势`: a `TrendPicker`, default `flat` each time the sheet opens.
- A `van-button` block primary `保存`.

Saving checks these in order and stops at the first failure with `showFailToast`:
1. value = Number(text). If it is not finite or outside 1.1–33.3: `血糖应在 1.1–33.3 之间`.
2. time = new Date(timeText).getTime(). If it is not finite: `请选择时间`.
3. If time > Date.now(): `时间不能晚于现在`.
4. If time < Date.now() − 1440 min: `只能订正 24 小时以内的血糖`.

Then, guarded by a `saving` flag (a second tap while saving does nothing):
- `await records.addBg({ time, value, trend, source: 'manual' }, Date.now())`.
- Close the sheet, set the page `now = Date.now()`, and `showSuccessToast('已订正')`.
- If it throws: `showFailToast(err.message || '保存失败，请重试')`, and the sheet stays open.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/ui/localTime.test.ts
it('toLocalInput', () => { expect(toLocalInput(new Date(2026, 0, 5, 9, 7, 42).getTime())).toBe('2026-01-05T09:07') })
// tests/pages/CurvePage.test.ts (mock vant toasts like TrialPage.test.ts)
it('saves a manual reading with time and trend, then recomputes', async () => {
  const { wrapper } = await setup()
  await btn(wrapper, '订正血糖')!.trigger('click'); await flushPromises()
  await wrapper.find('.c-bg').setValue('6.2')
  await wrapper.find('button[aria-label="下降"]').trigger('click')
  await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
  const saved = await useRepository().listBg(NOW - DAY, NOW + DAY)
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({ time: NOW, value: 6.2, trend: 'down', source: 'manual' })
  expect(ui.success).toHaveBeenCalledWith('已订正')
  expect(wrapper.text()).toContain('按 12:00 的 6.2 推算')
})
it.each([
  ['0.5', null, '血糖应在 1.1–33.3 之间'],
  ['', null, '血糖应在 1.1–33.3 之间'],
  ['6', '2026-01-05T12:10', '时间不能晚于现在'],
  ['6', '2026-01-04T11:59', '只能订正 24 小时以内的血糖'],
])('rejects bg %s at %s', async (bg, time, message) => {
  /* open the sheet, set .c-bg = bg, set .c-time = time when given, then save → ui.fail called with message; listBg is empty */
})
it('a double tap saves once', async () => {
  /* fill 6.2, trigger 保存 twice without awaiting in between → listBg has exactly 1 reading */
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/ui/localTime.test.ts tests/pages/CurvePage.test.ts`
Expected: FAIL (missing module and sheet).

- [ ] **Step 3: Implement `src/ui/localTime.ts` and the sheet, and switch TrialPage and RecordsPage to the shared `toLocalInput`**

- [ ] **Step 4: Run the whole suite, the type check and both builds**

Run: `npx vitest run && npx vue-tsc -b && npm run build && npm run build:html`
Expected:
- all tests PASS;
- `npm run build` ends with the PWA precache line;
- `npm run build:html` ends with a line containing `dist-single/血糖试算.html`.

- [ ] **Step 5: Commit**

```bash
git add src/ui/localTime.ts src/pages/CurvePage.vue src/pages/TrialPage.vue src/pages/RecordsPage.vue tests/ui/localTime.test.ts tests/pages/CurvePage.test.ts
git commit -m "feat(curve): manual correction from a CGM reading"
```

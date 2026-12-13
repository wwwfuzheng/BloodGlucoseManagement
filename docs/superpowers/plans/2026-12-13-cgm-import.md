# 曲线页导入动态血糖仪数据 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The user pastes CGM readings, copied from Apple Health by an iOS Shortcut, into the 「曲线」 page. The readings are drawn as a line next to the estimate. The latest reading becomes the start of the future estimate, and the page shows how far the estimate is off 1, 2 and 3 hours after each recorded BG.

**Architecture:**
- Pure engine module `src/engine/cgm.ts`: parses the pasted text and works out a trend from the last 15 minutes.
- `buildTimeline` gets an optional `cgm` input. The latest CGM reading becomes an extra final anchor, and the function returns new horizon stats.
- A new Dexie table `cgm` (database version 3), Repository methods, and a small Pinia store `useCgmStore` (load / import / clear).
- `curveChartOption` draws the CGM line. `CurvePage` shows CGM in the estimate card and stats, and gets an import sheet.

**Tech Stack:** Vue 3.5 + TypeScript, Vant 4, Pinia, ECharts 6 (vue-echarts), Dexie 4, Vitest (globals off; UI tests start with `// @vitest-environment happy-dom`; repos come from `freshRepo()` in `tests/helpers.ts`).

**Spec:** `docs/superpowers/specs/2026-12-13-cgm-import-design.md` (it amends `docs/superpowers/specs/2026-12-12-curve-page-design.md`)

## Global Constraints

- Pure front end with local IndexedDB. Dexie `version(3)` repeats every v2 store and adds only `cgm: 'time'`.
- `SCHEMA_VERSION` stays 2, and the backup format is unchanged:
  - CGM readings are not exported;
  - a "replace" restore does not clear them.
- CGM readings never reach the records page, review, trial, dosing or `bgReadings`.
- `src/engine` stays pure, and every new engine function has unit tests. When `cgm` is absent or empty, `buildTimeline` output is exactly what it is today, so the existing timeline tests pass untouched.
- Constants (exact, from the spec):
  - keep 30 days of CGM readings;
  - future tolerance 5 min; times rounded down to the whole minute;
  - value range 1.1–33.3 mmol/L after conversion;
  - mg/dL when the text contains `mg/dL` (case-insensitive), or when the median of all parsed raw values is > 33.3. Convert with `÷ 18`, rounded to 1 decimal;
  - trend: readings in the 15 min up to and including the anchor; at least 2 readings spanning ≥ 10 min; least-squares slope per minute;
  - trend thresholds: ≥ 0.115 快升, ≥ 0.04 上升, ≤ −0.115 快降, ≤ −0.04 下降, otherwise 平稳;
  - CGM line breaks when two neighbouring readings are more than 15 min apart;
  - horizon comparisons at 60 / 120 / 180 min, using the nearest CGM reading within ±5 min;
  - "差不多" when |mean error| < 0.3.
- Error = CGM − predicted. A positive error means the estimate was lower.
- Copy strings below are exact. Chinese UI text uses 「」 quotes.
- Must work at 375 px wide. `npm run build:html` must keep working (no new dependencies).
- Never stage the unrelated uncommitted files: `vite.config.ts`, `package.json`, `.gitignore`, `scripts/`, `.claude/`. No attribution lines in commit messages.

## Review Focus

1. **Messy paste.** The Shortcut output may contain:
   - blank lines, `\r\n` line endings or a stray header line;
   - unit text (`6.4 mmol/L`), seconds in the time, or `2026/12/3 9:05` / `2026年12月13日 14:05` dates.

   Every real reading is kept and only junk lines are counted as skipped. Task 1 tests.
2. **Re-importing an overlapping day.** The same minutes are overwritten, not duplicated, and 「新的 N 条」 counts only minutes that were not stored before. Task 3 test.
3. **The phone clock or date format is wrong, so every time is in the future.** Nothing is stored, the sheet stays open, and the future-time message shows. Tasks 1, 3 and 6 tests.
4. **A trial BG is recorded after the last CGM import.** The recorded reading becomes the last anchor and the CGM anchor disappears. There is no duplicate anchor and no CGM error label. Task 2 test.
5. **CGM data stops** (sensor change, or no import for hours):
   - a gap over 15 min breaks the drawn line;
   - with a newer recorded BG, no CGM anchor is used;
   - the 4-hour stale rule still greys the estimate.

   Task 2, Task 4 and Task 5 tests.

---

### Task 1: Engine — parse pasted CGM text, CGM trend

**Files:**
- Create: `src/engine/cgm.ts`
- Test: `tests/engine/cgm.test.ts` (new)

**Interfaces:**
- Consumes: `EpochMs`, `Trend` from `src/engine/types.ts`
- Produces (`src/engine/cgm.ts`):

```ts
export interface CgmPoint { time: EpochMs; value: number } // time on a whole minute; value in mmol/L
export const CGM = {
  keepDays: 30, futureToleranceMin: 5, trendWindowMin: 15, trendMinSpanMin: 10,
  lineGapMin: 15, matchMin: 5, horizonsMin: [60, 120, 180],
} as const
export interface CgmParse {
  points: CgmPoint[]   // ascending by time, one per minute (the last line for a minute wins)
  skipped: number      // non-empty lines not kept: unreadable, out of range, older than 30 days, or in the future
  future: number       // how many of `skipped` were later than now + 5 min
  mgdl: boolean        // the paste was read as mg/dL and converted
}
export function parseCgmText(text: string, now: EpochMs): CgmParse
export function cgmTrend(points: CgmPoint[], at: EpochMs): Trend
```

Rules for `parseCgmText`:
- Split on `\r?\n`, trim each line, and ignore empty lines (they are not counted).
- **Date and time** (local time) must match one of:
  - `YYYY-M-D H:mm`
  - `YYYY/M/D H:mm`
  - `YYYY年M月D日 H:mm`

  Month, day and hour may have one or two digits, there may be optional `:ss`, and there may be any whitespace between the date and the time. A date that does not round-trip through `new Date(y, m − 1, d, H, M)` (for example 2月30日) makes the line unreadable.
- **Value:** the first number after the date-time match, `\d+(?:[.,]\d+)?`. A comma is read as a decimal point.
- **Units:** decide for the whole paste first (see Global Constraints), then convert if mg/dL. A converted value outside 1.1–33.3 makes the line skipped.
- **Time limits:** `time = floor(t / 60 000) × 60 000`.
  - A line later than `now + 5 min` is skipped and counted in `future`.
  - A line earlier than `now − 30 days` is skipped.

- [ ] **Step 1: Commit the spec and this plan**

```bash
git add docs/superpowers/specs/2026-12-13-cgm-import-design.md docs/superpowers/plans/2026-12-13-cgm-import.md
git commit -m "docs: CGM import spec and plan"
```

- [ ] **Step 2: Write the failing tests** (`tests/engine/cgm.test.ts`)

Fixture: `NOW = new Date(2026, 11, 13, 14, 30).getTime()`, `MIN = 60000`, `at = (h, m) => new Date(2026, 11, 13, h, m).getTime()`.

```ts
describe('parseCgmText', () => {
  it('reads the Shortcut format, skipping blank lines and a header', () => {
    const r = parseCgmText('导出血糖\r\n2026-12-13 14:05 6.4\n\n2026-12-13 14:06 6.5 mmol/L\n', NOW)
    expect(r.points).toEqual([{ time: at(14, 5), value: 6.4 }, { time: at(14, 6), value: 6.5 }])
    expect(r).toMatchObject({ skipped: 1, future: 0, mgdl: false })
  })
  it('accepts slashes, 年月日, one-digit fields, seconds and a decimal comma', () => {
    const r = parseCgmText('2026/12/13 9:05 5.1\n2026年12月13日 10:07:59 6,2\n2026-12-13  11:00:00 7', NOW)
    expect(r.points).toEqual([{ time: at(9, 5), value: 5.1 }, { time: at(10, 7), value: 6.2 }, { time: at(11, 0), value: 7 }])
  })
  it('one point per minute, the later line wins; output sorted', () => {
    const r = parseCgmText('2026-12-13 14:06 6.6\n2026-12-13 14:05 6.0\n2026-12-13 14:05 6.1', NOW)
    expect(r.points).toEqual([{ time: at(14, 5), value: 6.1 }, { time: at(14, 6), value: 6.6 }])
  })
  it('skips out-of-range values, impossible dates and lines with no number', () => {
    const r = parseCgmText('2026-12-13 14:05 0.9\n2026-02-30 10:00 6\n2026-12-13 14:06\n2026-12-13 14:07 33.3', NOW)
    expect(r.points).toEqual([{ time: at(14, 7), value: 33.3 }]); expect(r.skipped).toBe(3)
  })
  it('future lines (> now + 5 min) are skipped and counted; older than 30 days skipped', () => {
    const r = parseCgmText('2026-12-13 14:35 6\n2026-12-13 14:36 6\n2026-11-13 14:29 6', NOW)
    expect(r.points).toEqual([{ time: at(14, 35), value: 6 }]); expect(r).toMatchObject({ skipped: 2, future: 1 })
  })
  it('mg/dL by unit text or by a median over 33.3, converted to one decimal', () => {
    expect(parseCgmText('2026-12-13 14:05 115 mg/dL', NOW)).toMatchObject({ mgdl: true, points: [{ time: at(14, 5), value: 6.4 }] })
    const r = parseCgmText('2026-12-13 14:05 108\n2026-12-13 14:06 112\n2026-12-13 14:07 15', NOW) // 15 ÷ 18 = 0.8, out of range
    expect(r.mgdl).toBe(true); expect(r.points.map(p => p.value)).toEqual([6, 6.2]); expect(r.skipped).toBe(1)
  })
  it('empty text → nothing', () => {
    expect(parseCgmText('  \n', NOW)).toEqual({ points: [], skipped: 0, future: 0, mgdl: false })
  })
})

describe('cgmTrend', () => {
  const ramp = (perMin: number, n = 16) => Array.from({ length: n }, (_, i) => ({ time: NOW - (n - 1 - i) * MIN, value: 6 + perMin * i }))
  it.each([[0.2, 'upFast'], [0.08, 'up'], [0.01, 'flat'], [-0.06, 'down'], [-0.13, 'downFast']] as const)('slope %s → %s', (s, t) => {
    expect(cgmTrend(ramp(s), NOW)).toBe(t)
  })
  it('only the 15 minutes up to `at` count; later points are ignored', () => {
    const pts = [...ramp(0.2), { time: NOW + 5 * MIN, value: 1.5 }]
    expect(cgmTrend(pts, NOW)).toBe('upFast')
    expect(cgmTrend([{ time: NOW - 40 * MIN, value: 3 }, ...ramp(0, 11)], NOW)).toBe('flat') // counting the old point would make it 'up'
  })
  it('fewer than 2 readings, or spanning under 10 minutes → flat', () => {
    expect(cgmTrend([{ time: NOW, value: 6 }], NOW)).toBe('flat')
    expect(cgmTrend([{ time: NOW - 9 * MIN, value: 5 }, { time: NOW, value: 8 }], NOW)).toBe('flat')
  })
})
```

- [ ] **Step 3: Run them to verify they fail**

Run: `npx vitest run tests/engine/cgm.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 4: Implement `parseCgmText` and `cgmTrend` in `src/engine/cgm.ts`**

Parse every line once into `{ t, raw }`, decide the unit from all raws, then convert, range-check and time-check. Dedupe with a `Map<minute, value>` so a later line overwrites.

- [ ] **Step 5: Run them to verify they pass**

Run: `npx vitest run tests/engine/cgm.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/engine/cgm.ts tests/engine/cgm.test.ts
git commit -m "feat(cgm): parse pasted CGM readings and their trend"
```

---

### Task 2: Engine — the timeline uses CGM

**Files:**
- Modify: `src/engine/timeline.ts`
- Test: `tests/engine/timeline.test.ts` (append; existing tests unchanged)

**Interfaces:**
- Consumes: `CgmPoint`, `CGM`, `cgmTrend` (Task 1); `predictedAt` (`src/engine/review.ts`)
- Produces (changes to `src/engine/timeline.ts`):

```ts
export interface Anchor { time: EpochMs; value: number; trend?: Trend; cgm?: true }
export interface TimelineInput { /* …existing… */ cgm?: CgmPoint[] }
export interface CgmHorizonStat { horizonMin: 60 | 120 | 180; count: number; meanError: number; mae: number }
export interface Timeline { /* …existing… */ cgmStats?: CgmHorizonStat[] } // only horizons with count ≥ 1, in 60/120/180 order; omitted when none
```

Rules:
- **Readings window.** `cgmIn` = CGM points with a finite value and `now − 1440 min ≤ time ≤ now`.
- **The CGM anchor.** Let `latest` be the last point of `cgmIn`. When it exists, and there is no recorded anchor or `latest.time` is strictly later than the last recorded anchor, append the anchor `{ time, value, trend: cgmTrend(cgmIn, latest.time), cgm: true }`. Segments are then built exactly as today.
- **The segment that ends at the CGM anchor.** Its `next` is computed as usual but with `labeled: false, counted: false`, so it gets no error label and stays out of `stats`.
- **`cgmStats`.** Look at every segment whose anchor is not a CGM anchor. For each horizon `h`:
  - `target = anchor.time + h`. Skip it when `target > now` or `target > seg.end`.
  - Candidates are CGM points (from `input.cgm`) with `|time − target| ≤ 5 min`, `time ≤ seg.end` and `time ≤ now`. Pick the nearest; on a tie, the earlier one.
  - `error = point.value − predictedAt(seg.points, point.time)`.
  - Aggregate per horizon: `count`, `meanError` = the mean of the errors, `mae` = the mean of |error|.

- [ ] **Step 1: Write the failing tests** (append to `tests/engine/timeline.test.ts`; flat world via the existing `input()` and `FLAT_HABIT`, so every segment is flat at its anchor value)

```ts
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
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/engine/timeline.test.ts`
Expected: the new tests FAIL (`cgm` is ignored); the old ones pass.

- [ ] **Step 3: Implement the rules above in `buildTimeline`**

- [ ] **Step 4: Run engine tests to verify they pass**

Run: `npx vitest run tests/engine`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/engine/timeline.ts tests/engine/timeline.test.ts
git commit -m "feat(cgm): latest CGM reading anchors the estimate; 1/2/3 h comparisons"
```

---

### Task 3: Data — `cgm` table, repository, `useCgmStore`, import summary text

**Files:**
- Modify: `src/data/db.ts`, `src/data/repo.ts`, `src/ui/curve.ts`
- Create: `src/stores/cgm.ts`
- Test: `tests/data/db.test.ts`, `tests/data/repo.test.ts`, `tests/stores/cgm.test.ts` (new), `tests/ui/curve.test.ts`

**Interfaces:**
- Consumes: `CgmPoint`, `CGM`, `parseCgmText` (Task 1)
- Produces:
  - `AppDB.cgm: Table<CgmPoint, number>`; `version(3)` = all v2 stores + `cgm: 'time'`.
  - `Repository` (and `DexieRepository`):

```ts
putCgm(points: CgmPoint[]): Promise<number> // upsert by time; returns how many times were not stored before
listCgm(from: EpochMs, to: EpochMs): Promise<CgmPoint[]> // inclusive, ascending
deleteCgmBefore(t: EpochMs): Promise<void> // deletes time < t
clearCgm(): Promise<void>
```

  - `src/stores/cgm.ts`:

```ts
export interface CgmImportResult { count: number; added: number; from?: EpochMs; to?: EpochMs; skipped: number; future: number; mgdl: boolean }
export const useCgmStore = defineStore('cgm', {
  state: () => ({ points: [] as CgmPoint[] }),
  actions: {
    load(now: EpochMs): Promise<void>                  // points = listCgm(now − 1440 min, now + 5 min)
    importText(text: string, now: EpochMs): Promise<CgmImportResult>
    clear(): Promise<void>                             // clearCgm(); points = []
  },
})
```

  `importText` steps:
  1. Parse with `parseCgmText`.
  2. When there are points: `putCgm`, then `deleteCgmBefore(now − 30 days)`, then `load(now)`.
  3. Return `count = points.length`, `added` from `putCgm`, `from`/`to` = the first and last point times, and `skipped`, `future`, `mgdl` from the parse.

  With no points it writes nothing and returns `count: 0, added: 0` with no `from`/`to`. Repository errors propagate.
  - `src/ui/curve.ts`: `export function cgmImportText(r: CgmImportResult): string`, exact copy:
    - `count > 0`: `已导入 ${count} 条，${MM-DD HH:mm} 到 ${MM-DD HH:mm}，其中新的 ${added} 条`. Then append `，另有 ${skipped} 行没读懂` when `skipped > 0`, then `，已按 mg/dL 换算` when `mgdl`.
    - `count === 0 && future > 0`: `时间都在未来，看一下手机时间或快捷指令里的日期格式`
    - otherwise: `没读到血糖。先运行快捷指令「导出血糖」，再粘贴`

    `MM-DD HH:mm` is local time with two-digit fields; reuse `formatHHmm` for the time part.

- [ ] **Step 1: Write the failing tests**
  - `tests/data/db.test.ts`, `'opens a version-2 database without losing data'`: build a v2 Dexie by hand (the v2 stores from `db.ts`) and put a dose and an exercise. Then open with `AppDB` and check that both are still listed, and that `putCgm([{ time: 60000, value: 6 }])` then `listCgm(0, Infinity)` returns it.
  - `tests/data/repo.test.ts`:
    - `putCgm` returns 2 for two new minutes, then 1 when re-putting one old (new value) and one new minute. `listCgm` is ascending and shows the new value.
    - `deleteCgmBefore(t)` keeps `time ≥ t`.
    - `clearCgm` empties the table.
    - `exportAll()` has no `cgm` key.
    - `importAll(emptyData, 'replace')` leaves CGM readings in place.
  - `tests/stores/cgm.test.ts` (`setRepository(freshRepo())`, `setActivePinia(createPinia())`, `NOW = new Date(2026, 11, 13, 14, 30).getTime()`):
    - importing two lines → `{ count: 2, added: 2, from, to, skipped: 0, future: 0, mgdl: false }` and `points` has both;
    - re-importing an overlapping paste → `added` counts only the new minute and the repo has no duplicates;
    - a paste whose times are all in the future → `count: 0, future: 1`, nothing stored;
    - a reading older than 30 days already in the repo is gone after any import with points;
    - `clear()` empties the repo and `points`;
    - `load(NOW)` excludes points older than 24 h.
  - `tests/ui/curve.test.ts`: `cgmImportText` for the three cases, including both optional tails, with the exact strings above.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/data tests/stores/cgm.test.ts tests/ui/curve.test.ts`
Expected: the new tests FAIL; the existing ones pass.

- [ ] **Step 3: Implement** the Dexie version, the repository methods (`putCgm` counts the existing keys with `bulkGet` inside one `rw` transaction, then runs `bulkPut`), the store, and `cgmImportText`. Leave `exportAll` and `importAll` alone.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run tests/data tests/stores tests/ui`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/data/db.ts src/data/repo.ts src/stores/cgm.ts src/ui/curve.ts tests/data/db.test.ts tests/data/repo.test.ts tests/stores/cgm.test.ts tests/ui/curve.test.ts
git commit -m "feat(cgm): store imported CGM readings"
```

---

### Task 4: Chart — CGM line, legend, tooltip

**Files:**
- Modify: `src/ui/chartOptions.ts`, `src/ui/colors.ts`, `src/components/CurveChart.vue`
- Test: `tests/ui/chartOptions.test.ts` (append; the existing curve tests pass untouched because `cgm` defaults to `[]`)

**Interfaces:**
- Consumes: `CgmPoint` (Task 1); `Anchor.cgm` (Task 2)
- Produces:
  - `curveChartOption(a: { …existing…; cgm?: CgmPoint[] })`
  - `COLORS.cgm = '#0ca678'`
  - `CurveChart.vue` prop `cgm: CgmPoint[]`, passed through

Rules:
- **CGM series.** Name `'血糖仪'`, `type: 'line'`, `showSymbol: false`, `smooth: false`, line width 1.5 in `COLORS.cgm`.
  - Data: CGM points with `from ≤ time ≤ now`, ascending, as `[t, r2(shown(v))]`.
  - Between two neighbours more than 15 min apart, insert one item `[(a.time + b.time) / 2, null]`, so the line breaks there.
- **Range.** The y range includes the drawn CGM values.
- **CGM anchor dot.** It stays in the `'实测'` scatter series, but its data item is `{ value: [t, v], itemStyle: { color: COLORS.cgm } }`. Every other anchor stays a plain `[t, v]` array.
- **Legend**, only when the CGM series has at least one point:
  - `legend: { bottom: 0, data: ['血糖仪', '推算', '实测'], selectedMode: false, icon: 'roundRect', itemWidth: 14, textStyle: { fontSize: 12 }, formatter: (n) => n === '实测' ? '记的血糖' : n }`;
  - `grid.bottom` becomes 48.

  Without CGM, the option has no `legend` and `grid.bottom` stays 28.
- **Tooltip**, at time `t`:
  - **Near an anchor:** the existing branch is unchanged, except that a CGM anchor's line reads `${HH:mm}　血糖仪 ${v.toFixed(1)}`.
  - **Otherwise:** find the CGM point nearest `t`, within 5 min and `≤ now`.
    - With a covering segment and a CGM point: `${HH:mm(t)}　血糖仪 ${v.toFixed(1)} · 推算约 ${label(pred)}`.
    - With only a CGM point: `${HH:mm(t)}　血糖仪 ${v.toFixed(1)}`.
    - With only a segment: unchanged (`约 …`).
- `CurveChart.vue` height becomes 260px.

- [ ] **Step 1: Write the failing tests** (reuse `build`, `opt`, `axisItems` in the `curveChartOption` block)
  - `'curve: CGM line inside the window up to now, broken at gaps over 15 min'`: CGM at T0−800 (outside), T0−100, T0−90, T0−60 (gap 30), T0−59 and T0+2 (future). Expect the `'血糖仪'` data `[[T0−100·MIN, v], [T0−90·MIN, v], [T0−75·MIN, null], [T0−60·MIN, v], [T0−59·MIN, v]]`, and `legend.formatter('实测') === '记的血糖'`, and `grid.bottom === 48`.
  - `'curve: no CGM → no legend, grid bottom 28'`.
  - `'curve: the CGM anchor dot is coloured; others stay arrays'`: segments built with `cgm` so the last anchor is CGM. The `'实测'` data ends with `{ value: [...], itemStyle: { color: COLORS.cgm } }`.
  - `'curve: tooltip shows CGM and the estimate; a CGM anchor reads 血糖仪'`. Give `build` an optional `cgm` argument that is passed to `buildTimeline`.
    - `opt(two(), { cgm: [{ time: T0 - 200 * MIN, value: 6.8 }, { time: T0 - 400 * MIN, value: 6.9 }] })`:
      - at T0−200 → `${formatHHmm(T0 - 200 * MIN)}　血糖仪 6.8 · 推算约 7.0`;
      - at T0−400 (before the first anchor, so no covering segment) → `${formatHHmm(T0 - 400 * MIN)}　血糖仪 6.9`.
    - Segments built from the reading `{ T0−300, 7 }` plus `cgm: [{ T0−10, 6.1 }]`: the tooltip at T0−10 → `${formatHHmm(T0 - 10 * MIN)}　血糖仪 6.1`.
  - `'curve: y range covers CGM values'`: a CGM value of 15 puts `yAxis.max` at 16 or more.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/ui/chartOptions.test.ts`
Expected: the new tests FAIL.

- [ ] **Step 3: Implement** the rules above.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run tests/ui`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui/chartOptions.ts src/ui/colors.ts src/components/CurveChart.vue tests/ui/chartOptions.test.ts
git commit -m "feat(cgm): draw the CGM line on the curve chart"
```

---

### Task 5: Curve page — CGM in the estimate, the chart and the stats

**Files:**
- Modify: `src/pages/CurvePage.vue`, `src/ui/curve.ts`
- Test: `tests/pages/CurvePage.test.ts`, `tests/ui/curve.test.ts`

**Interfaces:**
- Consumes:
  - `useCgmStore` (Task 3)
  - `buildTimeline` with `cgm`, `Timeline.cgmStats`, `Anchor.cgm` (Task 2)
  - `CurveChart` `cgm` prop (Task 4)
- Produces, in `src/ui/curve.ts`:
  - `export const TREND_WORD: Record<Trend, string>`: 快升 / 上升 / 平稳 / 下降 / 快降.
  - `export function cgmStatsLines(stats: CgmHorizonStat[]): string[]` returns one line per stat, `${h / 60} 小时后（${count} 次）：${head}，平均相差 ${mae.toFixed(1)}`. `head` uses the same wording as `statsLine`: extract the existing head logic into `errorHead(meanError)` and use it in both places. `statsLine`'s output is unchanged.

Page changes:
- **Reload.** `reload()` also calls `cgm.load(now)` in its own try/catch. A CGM read failure leaves `cgm.points` as it was and does not set `loadFailed`.
- **Inputs.** `buildTimeline` gets `cgm: cgm.points`, and `CurveChart` gets `:cgm="cgm.points"`.
- **Estimate card.**
  - When `current.anchor.cgm`, the `.est-from` line reads `按 ${HH:mm} 血糖仪的 ${v.toFixed(1)}（${TREND_WORD[trend ?? 'flat']}）推算，已过 ${fmtSince}`.
  - Stale hint (all anchors): `隔得越久越不准，导入血糖仪数据或订正一下`.
  - Empty state: `最近 24 小时没有血糖。导入血糖仪数据，或点「订正血糖」填一个读数，就能开始推算`.
- **Stats card.** It shows when `stats` or `cgmStats` exists. The existing line stays. Below it, when `cgmStats` exists: a heading `和血糖仪比（最近 24 小时）` (class `cgm-stats-title`), then one `div.cgm-stats-line` per `cgmStatsLines` entry.

- [ ] **Step 1: Write the failing tests**
  - `tests/ui/curve.test.ts`: `cgmStatsLines([{ horizonMin: 60, count: 5, meanError: -0.4, mae: 0.8 }, { horizonMin: 180, count: 3, meanError: 0.1, mae: 0.6 }])` equals `['1 小时后（5 次）：预测平均比实际高 0.4，平均相差 0.8', '3 小时后（3 次）：预测和实际差不多，平均相差 0.6']`. A negative error means the CGM was lower than the estimate. The `statsLine` tests stay unchanged.
  - `tests/pages/CurvePage.test.ts`:
    - update the two existing strings (empty state, stale hint) to the new copy;
    - `'latest CGM reading drives the estimate card'`: before mount, save a recorded BG at NOW−200 min and `putCgm` 16 points from NOW−18 to NOW−3 min with values `6 + 0.08·i`, rounded to 2 decimals. Expect `按 11:57 血糖仪的 7.2（上升）推算，已过 3 分钟`;
    - `'CGM comparisons show under 和血糖仪比'`: recorded BG at NOW−200 and CGM at NOW−140 → the card contains `和血糖仪比（最近 24 小时）` and `1 小时后（1 次）`;
    - `'CGM read failure keeps the page working'`: `vi.spyOn(useRepository(), 'listCgm').mockRejectedValue(...)` → the estimate from the recorded BG still shows, with no `读取记录失败`;
    - `'CurveChart gets the CGM points'`: the prop equals the stored points from the last 24 h.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/pages/CurvePage.test.ts tests/ui/curve.test.ts`
Expected: the new and updated tests FAIL.

- [ ] **Step 3: Implement** the page changes and the helpers.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run tests/pages/CurvePage.test.ts tests/ui`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/pages/CurvePage.vue src/ui/curve.ts tests/pages/CurvePage.test.ts tests/ui/curve.test.ts
git commit -m "feat(cgm): CGM in the curve page estimate and comparisons"
```

---

### Task 6: Curve page — import sheet

**Files:**
- Modify: `src/pages/CurvePage.vue`
- Test: `tests/pages/CurvePage.test.ts`

**Interfaces:**
- Consumes: `useCgmStore().importText / clear` (Task 3), `cgmImportText` (Task 3)
- Produces: UI only.

Page changes (exact copy):
- **Buttons.** The estimate card's button row has two buttons: 「导入血糖仪」 (`type="primary"`, class `import-btn`) and 「订正血糖」 (default type). Both show in every state of the card.
- **Sheet.** Clicking 「导入血糖仪」 opens a bottom `van-popup` (`round`, class `import-sheet`) containing:
  - `h3` 「导入血糖仪数据」;
  - a hint 「先运行快捷指令「导出血糖」，再回来粘贴」;
  - `textarea.imp-text` (`rows="5"`, placeholder 「长按粘贴」, font-size 16px so iOS does not zoom);
  - 「从剪贴板粘贴」, rendered only when `window.isSecureContext && typeof navigator.clipboard?.readText === 'function'`. It fills the textarea, and on failure calls `showFailToast('读不了剪贴板，请长按输入框粘贴')`;
  - 「导入」 (class `imp-save`, disabled while importing);
  - `<details>` with `<summary>怎么设置快捷指令</summary>` and an `<ol>` of the six steps below;
  - a text button 「清空已导入的血糖仪数据」 (class `imp-clear`).
- **Import.**
  - It calls `cgm.importText(text, Date.now())`.
  - When `count > 0`: close the sheet, clear the text, set `now.value = Date.now()`, and call `showToast({ message: cgmImportText(r), duration: 4000 })`.
  - When `count === 0`: keep the sheet open and call `showFailToast(cgmImportText(r))`.
  - When it throws: `showFailToast(err.message || '导入失败，请重试')`.
- **Clear.** It calls `showConfirmDialog({ title: '清空血糖仪数据', message: '已导入的血糖仪读数都会删掉，记的血糖不受影响。之后可以用快捷指令再导入。' })`. On confirm it calls `cgm.clear()`, then `showSuccessToast('已清空')`. On cancel it does nothing.
- **Help steps** (each one an `<li>`, exact):
  1. 打开「快捷指令」，点右上角「+」新建，名字叫「导出血糖」。
  2. 添加「查找健康样本」：类型选「血糖」，过滤条件「开始日期」在最近 1 天，按开始日期排序。
  3. 添加「重复每一项」，在循环里依次添加：取「重复项目」的「开始日期」；「格式化日期」，格式选自定义，填 yyyy-MM-dd HH:mm；取「重复项目」的「值」；「文本」，内容是格式化后的日期、一个空格、值。
  4. 在循环外添加「合并文本」，分隔符选「新行」。
  5. 添加「拷贝到剪贴板」。
  6. 以后先运行一次「导出血糖」，再回到这里粘贴。

- [ ] **Step 1: Write the failing tests** (`tests/pages/CurvePage.test.ts`)
  - Add `toast` and `confirm` to the `vi.hoisted` mocks, and mock `showToast` and `showConfirmDialog` in the existing `vi.mock('vant', …)`.
  - Existing tests that read `findComponent({ name: 'VanPopup' })` must target the correction sheet. For example: `findAllComponents({ name: 'VanPopup' }).find(p => p.classes().includes('correct-sheet'))`, or the equivalent the implementer finds works with Vant's teleport.
  - Find buttons by exact text (`b.text() === '导入'`), because 「导入血糖仪」 also contains 「导入」.
  - New tests:
    - **Successful import.** Set `.imp-text` to `2026-01-05 11:50 6\n2026-01-05 11:51 6.1` and click 「导入」. The sheet closes, `ui.toast` gets `已导入 2 条，01-05 11:50 到 01-05 11:51，其中新的 2 条`, and the estimate card switches to 「血糖仪」.
    - **Nothing readable.** The sheet stays open, `ui.fail` gets `没读到血糖。先运行快捷指令「导出血糖」，再粘贴`, and nothing is stored.
    - **All future.** `ui.fail` gets the future-time message.
    - **Clipboard button.** Hidden when `isSecureContext` is false (the happy-dom default, or stub it). When it is stubbed true with `navigator.clipboard.readText` resolving `'2026-01-05 11:50 6'`, clicking it fills `.imp-text`.
    - **Clear.** With confirm resolving, `listCgm` ends up empty and `ui.success` gets `已清空`. With confirm rejecting, nothing is deleted.
    - **Help.** The help `<ol>` has 6 items, and the first is the exact step 1 text.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/pages/CurvePage.test.ts`
Expected: the new tests FAIL.

- [ ] **Step 3: Implement** the sheet. Style it like `.correct-sheet`, with 44px minimum touch targets and 16px input font.

- [ ] **Step 4: Run everything**

Run: `npx vitest run && npx vue-tsc -b && npm run build && npm run build:html`
Expected: all tests pass, the typecheck is clean, and both builds succeed.

- [ ] **Step 5: Commit**

```bash
git add src/pages/CurvePage.vue tests/pages/CurvePage.test.ts
git commit -m "feat(cgm): import sheet on the curve page"
```

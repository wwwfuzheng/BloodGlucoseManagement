# 运动、单独记录、低血糖快糖 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 试算能把走路/慢跑算进预测和建议；打针、吃东西（可选食物）、运动、血糖都能单独补记；低血糖时能马上记下吃的快糖；食物库有「快速升糖」一类。

**Architecture:** 引擎新增 `src/engine/exercise.ts`：运动期间与之后放大胰岛素作用，每次预测只做一次 1 分钟步长的累计序列；`predict` / `runTrial` 接入运动事件与个人系数。数据层新增运动表（Dexie 第 2 版、备份第 2 版，兼容旧数据）。试算页加运动块与低血糖记录弹窗；记录页补记扩成四类，并抽出共用的"吃东西"表单组件。

**Tech Stack:** 现有（Vue 3.5, Vant 4, Pinia, Dexie 4, ECharts 6, Vitest 5 + happy-dom + fake-indexeddb）。

**Spec:** `docs/superpowers/specs/2026-12-12-exercise-and-quick-sugar-design.md`

## Global Constraints
- 不加依赖；`src/engine` 保持纯函数（不读 `Date.now()`）；颜色只用 `src/style.css` 变量；375px 无横向滚动；可点区域 ≥ 44px。
- 旧数据、旧备份（schemaVersion 1，没有运动、没有新字段）行为不变：能打开、能导入；新字段全部可选。
- 运动时长合法范围 5–180 分钟；开始时间不晚于现在 + 60 分钟；试算里的开始偏移只有 0 / 30 / 60。
- 系数：运动期间 走路 0.5、慢跑 1.0；结束后 走路 0.1、慢跑 0.2（每 60 分钟，时长封顶 90）；回落时间常数 600 分钟；设置系数 偏小 0.5 / 一般 1.0 / 偏大 1.5，先乘系数再求和，总和封顶 2.0。
- 食物数值必须有出处：优先《中国食物成分表》（nlc.chinanutri.cn）；表里没有的商品才用"包装标签"，`source` 写明。
- 所有运动相关文案用"约""预计"；文案以本计划给出的原文为准。
- Vitest globals 关闭；UI 测试首行 `// @vitest-environment happy-dom`。
- 提交只 `git add` 本任务的文件，不要 `git add -A`：工作区里有与本计划无关、尚未提交的构建改动（vite.config.ts、package.json、.gitignore、scripts/）。提交信息不加任何署名/协作者行。

## Review Focus
1. 老用户升级：已有第 1 版数据库（有打针、吃饭记录）被新版打开后，数据都在，运动表可用。测试在 Task 3。
2. 旧备份（schemaVersion 1，没有 `exercises`）两种模式都能导入；新版导出的备份能再导入。测试在 Task 3。
3. 计划"30 分后/1 小时后"的运动确认后，下一次试算只算一次；点"没去，删掉"后预测马上恢复成没运动的样子。测试在 Task 5、Task 6。
4. 确认记录、血糖过时清空、重新打开页面后，运动选择回到"不运动"，不会带到下一次。测试在 Task 5。
5. 低血糖弹窗里填克数保存的一餐，吸收时间是 60 分钟（不是 180），下一次试算把它算成快糖。测试在 Task 8。

---

### Task 1: 运动算法（引擎）

**Files:**
- Create: `src/engine/exercise.ts`
- Modify: `src/engine/types.ts`, `src/engine/predict.ts`
- Test: `tests/engine/exercise.test.ts`

**Interfaces:**
- Produces（types.ts）：
  ```ts
  export type ExerciseKind = 'walk' | 'jog'
  export interface ExerciseEvent { time: EpochMs; kind: ExerciseKind; durationMin: number }   // time = 开始
  // Prediction 增加可选字段：运动在 eventual 时刻的累计影响（≤ 0）；没传运动时不出现
  exerciseDelta?: number
  ```
- Produces（exercise.ts）：
  ```ts
  export const EXERCISE = { during: { walk: 0.5, jog: 1.0 }, post: { walk: 0.1, jog: 0.2 }, postCapMin: 90, decayMin: 600, maxBoost: 2.0 } as const
  export const EXERCISE_SCALE = { low: 0.5, normal: 1.0, high: 1.5 } as const
  export type ExerciseEffectLevel = keyof typeof EXERCISE_SCALE
  export function exerciseBoost(events: ExerciseEvent[], scale: number, t: EpochMs): number
  export function exerciseEffectFn(a: {
    events: ExerciseEvent[]; scale: number; doses: DoseEvent[]; catalog: InsulinCatalog; isf: number
    from: EpochMs; spanMin: number
  }): (t: EpochMs) => number   // 从 from 到 t 的累计运动降糖量（≤ 0）；t 取整分钟，超出范围取端点
  ```
- Produces（predict.ts）：`PredictInput.exercise?: { events: ExerciseEvent[]; scale: number }`

- [ ] **Step 1: 失败测试** — `tests/engine/exercise.test.ts`
  ```ts
  const NOW = new Date(2026, 11, 10, 12).getTime(); const MIN = 60000
  const habit = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 }
  const base = { now: NOW, bg: 8, trend: 'flat' as const, params: { icr: 10, isf: 2.5 }, catalog: INSULINS,
    doses: [], meals: [], basal: { habit, doses: withAssumedBasal([], habit, NOW) } }
  const at = (p: Prediction, m: number) => p.points.find(x => x.t === NOW + m * MIN)!.bg
  // 有运动 − 没运动，在第 m 分钟的差
  const diff = (ev: ExerciseEvent[], m: number, extra = {}, scale = 1) =>
    at(predict({ ...base, ...extra, exercise: { events: ev, scale } }), m) - at(predict({ ...base, ...extra }), m)
  const ev = (kind: ExerciseKind, startMin: number, durationMin: number) => ({ time: NOW + startMin * MIN, kind, durationMin })
  const bolus6 = { doses: [{ time: NOW, insulinId: 'aspart' as const, units: 6 }] }

  it('boost during, after, capped and scaled', () => {
    expect(exerciseBoost([ev('jog', 0, 30)], 1, NOW + 10 * MIN)).toBeCloseTo(1.0, 9)
    expect(exerciseBoost([ev('walk', 0, 30)], 1, NOW + 10 * MIN)).toBeCloseTo(0.5, 9)
    expect(exerciseBoost([ev('jog', 0, 30)], 1, NOW - MIN)).toBe(0)
    expect(exerciseBoost([ev('jog', 0, 30)], 1, NOW + 30 * MIN)).toBeCloseTo(0.1, 9)
    expect(exerciseBoost([ev('jog', 0, 30)], 1, NOW + 630 * MIN)).toBeCloseTo(0.1 / Math.E, 9)
    expect(exerciseBoost([ev('walk', 0, 120)], 1, NOW + 120 * MIN)).toBeCloseTo(0.15, 9)   // 封顶 90 分钟
    expect(exerciseBoost([ev('jog', 0, 60), ev('jog', 0, 60)], 1.5, NOW + 10 * MIN)).toBe(2)  // 先乘系数再封顶
  })
  it('matches the reference table (spec §1)', () => {
    expect(diff([ev('jog', 0, 30)], 30)).toBeCloseTo(-1.04, 1); expect(diff([ev('jog', 0, 30)], 120)).toBeCloseTo(-1.33, 1); expect(diff([ev('jog', 0, 30)], 360)).toBeCloseTo(-1.92, 1)
    expect(diff([ev('walk', 0, 30)], 30)).toBeCloseTo(-0.52, 1); expect(diff([ev('walk', 0, 30)], 120)).toBeCloseTo(-0.67, 1); expect(diff([ev('walk', 0, 30)], 360)).toBeCloseTo(-0.96, 1)
    expect(diff([ev('jog', 30, 30)], 60, bolus6)).toBeCloseTo(-3.46, 1); expect(diff([ev('jog', 30, 30)], 120, bolus6)).toBeCloseTo(-4.16, 1); expect(diff([ev('jog', 30, 30)], 360, bolus6)).toBeCloseTo(-5.29, 1)
    expect(diff([ev('walk', 30, 30)], 60, bolus6)).toBeCloseTo(-1.73, 1); expect(diff([ev('walk', 30, 30)], 120, bolus6)).toBeCloseTo(-2.08, 1); expect(diff([ev('walk', 30, 30)], 360, bolus6)).toBeCloseTo(-2.65, 1)
    expect(diff([ev('walk', 30, 60)], 90, bolus6)).toBeCloseTo(-3.62, 1); expect(diff([ev('walk', 30, 60)], 180, bolus6)).toBeCloseTo(-4.50, 1); expect(diff([ev('walk', 30, 60)], 360, bolus6)).toBeCloseTo(-5.16, 1)
    expect(diff([ev('jog', 60, 45)], 105, bolus6)).toBeCloseTo(-5.63, 1); expect(diff([ev('jog', 60, 45)], 180, bolus6)).toBeCloseTo(-6.71, 1); expect(diff([ev('jog', 60, 45)], 360, bolus6)).toBeCloseTo(-7.72, 1)
  })
  it('scale 0.5 / 1.5', () => {
    expect(diff([ev('jog', 0, 30)], 120, {}, 0.5)).toBeCloseTo(-0.67, 1)
    expect(diff([ev('jog', 0, 30)], 120, {}, 1.5)).toBeCloseTo(-2.00, 1)
  })
  it('a past exercise only adds its tail', () => {
    expect(diff([ev('jog', -120, 60)], 120)).toBeCloseTo(-0.68, 1)
    expect(diff([ev('jog', -120, 60)], 360)).toBeCloseTo(-1.70, 1)
  })
  it('exerciseDelta and horizon', () => {
    expect(predict(base).exerciseDelta).toBeUndefined()
    expect(predict({ ...base, exercise: { events: [ev('jog', 0, 30)], scale: 1 } }).exerciseDelta).toBeCloseTo(-1.80, 1) // horizon 300
    expect(predict({ ...base, exercise: { events: [ev('jog', 0, 300)], scale: 1 } }).horizonMin).toBe(360)   // 结束 + 60
    expect(predict({ ...base, exercise: { events: [], scale: 1 } }).horizonMin).toBe(300)
  })
  ```
- [ ] **Step 2: 运行确认失败** — `npx vitest run tests/engine/exercise.test.ts`，预期：找不到模块 `exercise`。
- [ ] **Step 3: 实现**
  - `exerciseBoost`：对每个事件，`[time, time+dur)` 内取 `during[kind] × scale`；`t ≥ 结束` 取 `post[kind] × scale × min(dur, postCapMin) / 60 × exp(−(t − 结束)/decayMin)`；求和后 `min(和, maxBoost)`。
  - `exerciseEffectFn`：事件为空时返回 `() => 0`。否则按 1 分钟中点法建累计数组：
    ```
    cum[0] = 0
    for k in 0..spanMin-1:
      m = from + (k + 0.5) * MIN
      A = Σ d.units × activity(catalog[d.insulinId].model, (m − d.time)/MIN)   // 单位/分钟，短效 + 长效
      cum[k+1] = cum[k] − isf × exerciseBoost(events, scale, m) × A
    f(t) = cum[clamp(round((t − from)/MIN), 0, spanMin)]
    ```
  - `predict`：传了 `exercise` 时，对 `time + dur > now` 的事件 `horizon = max(horizon, (结束 − now)/MIN + 60)`；算出 `horizonMin` 和点数之后建一次 `exerciseEffectFn`（doses = 短效 + `basal?.doses ?? []`，`from = now`，`spanMin = max(horizonMin, display)`），`bgAt` 加上 `f(t)`；返回 `exerciseDelta = f(now + horizonMin)`。不要在每个点里重新积分。
- [ ] **Step 4: 运行通过** — `npx vitest run tests/engine` 全部通过（原有 predict 测试不变）。
- [ ] **Step 5: 提交** — `git add src/engine/exercise.ts src/engine/types.ts src/engine/predict.ts tests/engine/exercise.test.ts && git commit -m "feat(engine): exercise boosts insulin action in predictions"`

---

### Task 2: 试算接入运动（引擎）

**Files:**
- Modify: `src/engine/trial.ts`, `src/engine/safety.ts`
- Test: `tests/engine/trial.test.ts`, `tests/engine/safety.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `ExerciseEvent`、`ExerciseKind`、`PredictInput.exercise`、`Prediction.exerciseDelta`。
- Produces：
  ```ts
  // trial.ts
  TrialForm.exercise?: { kind: ExerciseKind; durationMin: number; offsetMin: 0 | 30 | 60 }
  TrialContext.history: { doses: DoseEvent[]; meals: MealEvent[]; exercises?: ExerciseEvent[] }
  TrialContext.exerciseScale?: number          // 缺省 1
  TrialResult 'ok' 增加 exerciseEffect: number   // = prediction.exerciseDelta ?? 0
  export function exerciseSnackFloor(bg: number): number   // bg < 5 → 15；5 ≤ bg < 7 → 10；否则 0
  // safety.ts
  WarningCode 增加 'EX_LOW_START' | 'EX_SNACK' | 'EX_KETONES'
  validateInputs(i: { bg?; carbs?; units?; exerciseMin?: number }): string[]   // 第四条：'运动时长应在 5–180 分钟之间'
  export function exerciseWarnings(a: { bg: number; targets: Targets; exercisePlanned: boolean; mealPlanned: boolean }): Warning[]
  ```
- 文案（均为 level 'yellow'）：
  - EX_LOW_START：`运动前血糖偏低：先吃 10–20 克，升到 5.0 以上再去`（有运动、没吃的、hypo ≤ bg < 5.0）
  - EX_SNACK：`运动前先吃约 10 克再去`（有运动、没吃的、5.0 ≤ bg < 7.0）
  - EX_KETONES：`血糖高于 15：先查血酮或尿酮，有酮体先别运动`（有运动、bg > 15，与是否吃无关）

- [ ] **Step 1: 失败测试**（沿用 trial.test.ts 里的 `form`、`ctx`）
  ```ts
  const jog30 = { kind: 'jog' as const, durationMin: 30, offsetMin: 0 as const }
  it('planned exercise lowers the prediction and reports its effect', () => {
    const r = runTrial({ ...form, bg: 8, exercise: jog30 }, ctx)
    expect(r.status === 'ok' && r.exerciseEffect).toBeCloseTo(-1.80, 1)
    const none = runTrial({ ...form, bg: 8 }, ctx)
    expect(none.status === 'ok' && none.exerciseEffect).toBe(0)
  })
  it('history exercise and scale are used', () => {
    const past = { time: NOW - 120 * MIN, kind: 'jog' as const, durationMin: 60 }
    const r = runTrial({ ...form, bg: 8 }, { ...ctx, history: { ...ctx.history, exercises: [past] } })
    expect(r.status === 'ok' && r.exerciseEffect).toBeCloseTo(-1.48, 1)
    const half = runTrial({ ...form, bg: 8, exercise: jog30 }, { ...ctx, exerciseScale: 0.5 })
    expect(half.status === 'ok' && half.exerciseEffect).toBeCloseTo(-0.90, 1)
  })
  it('offset moves the exercise start', () => { /* offsetMin 60：前 60 分钟的点与不运动相同，之后更低 */ })
  it('exercise-only snack advice with the consensus floor', () => {
    const at = (bg: number) => runTrial({ ...form, bg, exercise: jog30 }, ctx)
    const a6 = at(6); expect(a6.status === 'ok' && a6.carbAdvice?.kind === 'range' && a6.carbAdvice.low).toBeGreaterThanOrEqual(10)
    const a45 = at(4.5); expect(a45.status === 'ok' && a45.carbAdvice?.kind === 'range' && a45.carbAdvice.low).toBeGreaterThanOrEqual(15)
    const a12 = at(12); expect(a12.status === 'ok' && a12.carbAdvice).toBeUndefined()   // 不用吃时不给建议
    // 范围内只保留 safetyRaisedLow / safetyOverBand 两种 flag
  })
  it('no snack advice when a meal or a bolus is planned, or for basal', () => {})
  it('exercise warnings', () => {
    const codes = (bg: number, extra = {}) => { const r = runTrial({ ...form, bg, exercise: jog30, ...extra }, ctx); return r.status === 'ok' ? r.warnings.map(w => w.code) : [] }
    expect(codes(4.5)).toContain('EX_LOW_START'); expect(codes(6)).toContain('EX_SNACK'); expect(codes(16)).toContain('EX_KETONES')
    expect(codes(4.5, { carbs: 30 })).not.toContain('EX_LOW_START'); expect(codes(8)).toEqual(expect.not.arrayContaining(['EX_LOW_START', 'EX_SNACK', 'EX_KETONES']))
    expect(runTrial({ ...form, bg: 3.5, exercise: jog30 }, ctx)).toMatchObject({ status: 'blocked', warnings: [{ code: 'LOW_NOW' }] })
  })
  it('invalid exercise duration', () => {
    expect(runTrial({ ...form, bg: 8, exercise: { ...jog30, durationMin: 200 } }, ctx)).toEqual({ status: 'invalid', errors: ['运动时长应在 5–180 分钟之间'] })
  })
  it('a planned bolus with exercise gets a lower dose advice', () => { /* carbs 60：有慢跑时 doseAdvice.high 小于没运动时 */ })
  ```
  safety.test.ts：`exerciseWarnings` 的边界（bg = 5.0 → EX_SNACK；bg = 7.0 → 无；bg = 15 → 无 EX_KETONES；exercisePlanned false → 空）。
- [ ] **Step 2: 运行确认失败** — `npx vitest run tests/engine/trial.test.ts tests/engine/safety.test.ts`
- [ ] **Step 3: 实现**
  - `validateInputs` 校验 `form.exercise?.durationMin`（有运动时才查）。
  - `plannedExercise = { time: now + offsetMin × MIN, kind, durationMin }`；`base.exercise = { events: [...(history.exercises ?? []), ...(planned ? [planned] : [])], scale: ctx.exerciseScale ?? 1 }`，所有 predict / advise 调用都带上（它不是建议里变化的那一项）。
  - 只运动的吃多少建议：条件是 `!isBasal && !plannedBolus && plannedExercise && !plannedMeal`。用 `adviseCarbs(base, { time: now, insulinId: form.insulinId, units: 0 }, { time: mealTime, absorptionMin }, targets)`：
    - 结果是 `none` → 不给 `carbAdvice`；
    - 结果是 range → `low = max(low, floor)`，`high = max(high, low)`，flags 只留 `safetyRaisedLow`、`safetyOverBand`；之后 `low === 0` → 不给 `carbAdvice`。
  - `exerciseWarnings` 接在 `assessSafety` 的结果之后（被 LOW_NOW 拦截时不加）。
- [ ] **Step 4: 运行通过** — `npx vitest run tests/engine`
- [ ] **Step 5: 提交** — `git add src/engine/trial.ts src/engine/safety.ts tests/engine/trial.test.ts tests/engine/safety.test.ts && git commit -m "feat(engine): exercise in trials, pre-exercise snack advice and tips"`

---

### Task 3: 运动记录的数据层

**Files:**
- Modify: `src/data/schema.ts`, `src/data/db.ts`, `src/data/repo.ts`, `src/data/backup.ts`, `src/stores/records.ts`, `src/stores/profile.ts`, `tests/helpers.ts`
- Test: `tests/data/repo.test.ts`, `tests/data/backup.test.ts`, `tests/data/db.test.ts`（新建）, `tests/stores/records.test.ts`, `tests/stores/profile.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `ExerciseEvent`、`ExerciseKind`、`EXERCISE_SCALE`、`ExerciseEffectLevel`；Task 2 的 `TrialForm.exercise`。
- Produces：
  ```ts
  // schema.ts
  export const SCHEMA_VERSION = 2
  export interface ExerciseRecord extends ExerciseEvent { id: string; source: 'trial' | 'manual'; note?: string }
  TrialRecord.exerciseId?: string
  Profile.exerciseLevel?: ExerciseEffectLevel
  BackupData.exercises?: ExerciseRecord[]          // 第 1 版备份没有
  // db.ts：exercises!: Table<ExerciseRecord, string>；version(2) 新增 exercises: 'id, time'（保留 version(1) 定义）
  // Repository
  saveExercise(e: ExerciseRecord): Promise<void>; deleteExercise(id: string): Promise<void>
  listExercises(from: EpochMs, to: EpochMs): Promise<ExerciseRecord[]>
  // records store
  state.exercises: ExerciseRecord[]
  history → { doses; meals; exercises: ExerciseEvent[] }
  addExercise(e: Omit<ExerciseRecord, 'id'>, now): Promise<void>; updateExercise(e: ExerciseRecord, now); deleteExercise(id: string)
  remember(r: { dose?; meal?; bg?; exercise?: ExerciseRecord })
  // profile store getter
  exerciseScale: number    // EXERCISE_SCALE[profile?.exerciseLevel ?? 'normal']
  ```
- 校验文案：时长不在 5–180 → `运动时长应在 5–180 分钟之间`；开始时间晚于 now + 60 分钟 → `时间不能晚于现在`。

- [ ] **Step 1: 失败测试**
  - `tests/data/db.test.ts`：`'opens a version-1 database without losing data'` — 用同名 `new Dexie(name).version(1).stores({...第 1 版定义})` 写入一条 dose 并关闭，再 `new AppDB(name)`：`listDoses` 仍有这条，`saveExercise`/`listExercises` 可用。
  - repo.test.ts：
    - `'saves, lists by time range and deletes exercises'`
    - `'exportAll includes exercises; importAll validates them'`：`durationMin: 0`、`kind: 'run'` 各自让 importAll 抛错且不写入任何数据。
    - `'a schemaVersion-1 backup without exercises imports in both modes'`：replace 后运动表为空；merge 保留本地已有运动。
    - `'replace import clears exercises'`
    - `'trial exerciseId / form.exercise and profile.exerciseLevel round-trip; bad values rejected'`
  - backup.test.ts：`parseBackup` 接受 schemaVersion 1 和 2；`schemaVersion: 3` → `备份来自更新版本的应用，请先升级`；`exercises: {}` → `不是有效的备份文件`。
  - records.test.ts：
    - `'exercises: add, update, delete, and history'`：history.exercises 只含 `{time, kind, durationMin}`。
    - `'exercise may start up to now + 60 min; duration 5–180'`：+61 分钟、200 分钟、4 分钟都被拒，并给出上面的文案。
    - `'loadRecent loads exercises in the same window'`
  - profile.test.ts：`'exerciseScale defaults to 1 and follows the setting'`（high → 1.5）。
- [ ] **Step 2: 运行确认失败** — `npx vitest run tests/data tests/stores`
- [ ] **Step 3: 实现**
  - `isExerciseRecord`：id 非空、time 数值、kind ∈ walk/jog、durationMin 在 5–180、source ∈ trial/manual、note 为 undefined 或字符串。
  - `isTrialRecord` 增加：exerciseId 为 undefined 或字符串；`form.exercise` 为 undefined 或 `{ kind 合法, durationMin 数值, offsetMin ∈ 0/30/60 }`。
  - `isProfile` 增加：exerciseLevel 为 undefined 或 low/normal/high。
  - importAll：`checkAll(d.exercises ?? [], ...)`；replace 清空 exercises；bulkPut。
  - parseBackup：`exercises` 存在时必须是数组。
  - `tests/helpers.ts` 的 `emptyData` 加 `exercises: []`。
- [ ] **Step 4: 运行通过** — `npx vitest run` 全部通过。
- [ ] **Step 5: 提交** — 只 add 上面列出的文件；`git commit -m "feat(data): exercise records, schema v2 with old-data compatibility"`

---

### Task 4: 快速升糖食物

**Files:**
- Modify: `src/data/schema.ts`（Food 类型）, `src/data/repo.ts`（isFood）, `src/engine/carbs.ts`, `src/data/foods.ts`（注释规则）, `src/assets/foods.json`, `src/components/FoodPicker.vue`, `src/pages/settings/FoodsSection.vue`
- Test: `tests/data/foods.test.ts`, `tests/components/FoodPicker.test.ts`, `tests/data/repo.test.ts`, `tests/pages/SettingsPage.test.ts`（如有自定义食物表单测试）

**Interfaces:**
- Produces：
  ```ts
  FoodCategory 增加 '快速升糖'
  Food.absorptionMin: 60 | 120 | 180 | 270
  ABSORPTION 增加 veryFast: 60
  // FoodPicker 新增可选 prop：搜索框为空时直接列出这些食物，可点选，分组标题「快速升糖」
  quick?: Food[]
  ```
- 新增 / 调整的内置食物（id 固定，后面的任务按 id 取）：

  | id | 名称 | 吸收 | 说明 |
  |---|---|---|---|
  | glucose | 葡萄糖（片或粉） | 60 | portionDesc 写明"每份 5 克"之类，hint `看包装上每片 / 每袋几克` |
  | sugar-water | 白糖水（1 汤匙糖） | 60 | |
  | sugar-cube | 方糖 | 60 | |
  | hard-candy | 硬糖（水果糖） | 60 | |
  | cola | 可乐（已有） | 60 | 类别改为 快速升糖 |
  | sprite | 雪碧 | 60 | |
  | sports-drink | 运动饮料 | 60 | |
  | honey | 蜂蜜 | 120 | hint `含果糖多，比葡萄糖升得慢一些` |
  | orange-juice | 橙汁 | 120 | hint 同上 |
  | biscuit、soda-cracker（已有） | 饼干、苏打饼干 | 180 | 类别改为 快速升糖；hint `比糖水升得慢，低得厉害时先喝糖水或吃葡萄糖` |

  白糖、冰糖（调料）不动。数值查《中国食物成分表》（nlc.chinanutri.cn/fq/foodinfo/{id}.html）；表里没有的（如雪碧、运动饮料、葡萄糖片）用常见包装标签，`source` 写 `包装标签：…`。

- [ ] **Step 1: 失败测试**
  - foods.test.ts：
    - 把 `[120, 180, 270]` 改为 `[60, 120, 180, 270]`；`source` 改为匹配 `/中国食物成分表|包装标签/`；分类列表加 `快速升糖`。
    - `'absorption tiers follow the rule'` 里 `cola` 从 120 移到新的 60 组：`for (const id of ['glucose', 'sugar-water', 'sugar-cube', 'hard-candy', 'cola', 'sprite', 'sports-drink']) expect(tier(id)).toBe(60)`。
    - `'quick sugars'`：上表 11 个 id 都存在且 `category === '快速升糖'`；honey、orange-juice 为 120，hint 含 `果糖`；biscuit、soda-cracker 为 180，hint 含 `糖水`；glucose 的 hint 含 `包装`。
  - FoodPicker.test.ts：
    - `'quick foods show without typing and can be picked'`：传 `quick`，不输入就能看到并点选「可乐」，emit 的条目 portions 1。
    - `'快速升糖 group comes first in search results'`：搜 `糖` 时第一个分组标题是 `快速升糖`。
  - repo.test.ts：自定义食物 absorptionMin 60、category `快速升糖` 可导入；absorptionMin 90 被拒。
- [ ] **Step 2: 运行确认失败** — `npx vitest run tests/data/foods.test.ts tests/components/FoodPicker.test.ts tests/data/repo.test.ts`
- [ ] **Step 3: 实现** — 类型、isFood、ABSORPTION；FoodPicker 的 `ORDER` 以 `快速升糖` 开头，加 `quick`；FoodsSection 的 `TIERS` 加 `{ v: 60, label: '很快（约 1 小时）' }`，`CATS` 加 `快速升糖`；按上表补 foods.json。
- [ ] **Step 4: 运行通过** — `npx vitest run`
- [ ] **Step 5: 提交** — `git commit -m "feat(foods): quick sugars for lows, very-fast absorption tier"`（只 add 本任务文件）

---

### Task 5: 试算 store、计划卡片与图表

**Files:**
- Modify: `src/stores/trial.ts`, `src/ui/planSummary.ts`, `src/ui/chartOptions.ts`, `src/components/PlanCard.vue`, `src/components/BgChart.vue`
- Test: `tests/stores/trial.test.ts`, `tests/ui/planSummary.test.ts`, `tests/ui/chartOptions.test.ts`, `tests/components/PlanCard.test.ts`

**Interfaces:**
- Consumes: Task 2（`TrialForm.exercise`、`exerciseEffect`、`TrialContext.exerciseScale / history.exercises`），Task 3（`ExerciseRecord`、records 的运动 action、`profile.exerciseScale`、`repo.saveExercise`）。
- Produces（trial store）：
  ```ts
  setExercise(ex: TrialForm['exercise'] | undefined): void
  deleteExercise(id: string): Promise<void>      // 删掉后 records 重新加载，result 随之重算
  get recentExercises(): ExerciseRecord[]        // 还没开始、正在进行或 3 小时内刚结束，按开始时间升序
  get exerciseOverlap(): ExerciseRecord | undefined   // 表单里选的运动与某条已记录运动时间有重叠
  get exerciseNames(): string[]                  // 计入预测的运动：['这次慢跑 30 分钟', '15:00 走路 45 分钟', …]；已记录的取 15 小时内结束或还没结束的
  get exerciseSpans(): { from: EpochMs; to: EpochMs; label: '走路' | '慢跑' }[]   // 计划的 + 已记录的
  ```
- Produces（planSummary）：
  ```ts
  summarizePlan(a: { …现有…; exercise?: { names: string[]; recent: boolean } })
  PlanSummary.exerciseLine: string    // '' 或 '运动预计让未来 {h} 小时血糖多降约 {x}（{names 用、连接}）'
  ```
  - h 等于 `horizonMin / 60`，四舍五入到 0.5；x 是 `|exerciseEffect|`，保留 1 位小数；`|exerciseEffect| < 0.3` 时为空。
  - 只运动的吃东西建议：条件为 role bolus、units 0、没填吃的、`form.exercise` 存在、`carbAdvice` 是 range 且 low > 0。满足时：
    - level 'needFood'；
    - title `运动前建议先吃 {x} 克`；
    - adjustment `{ kind: 'carbs', value: x, label: '按建议吃 {x} 克' }`；
    - x 取法和现有的一样：中点按 5 克取整，限制在 [low, high] 内。
  - 备注：`form.exercise` 存在或 `exercise.recent` 为真时，`notes` 加 `运动后 6–15 小时容易低血糖，睡前多测一次`。
- Produces（chart）：`bgChartOption(points, targets, min, exercises?: { from: EpochMs; to: EpochMs; label: string }[])`。在 markArea 里加竖向区间，裁到 `[points[0].t, points.at(-1).t]` 范围内，完全不在图内的不画。区间颜色用浅色，顶部显示 label。BgChart 新增可选 prop `exercises`，原样传入。

- [ ] **Step 1: 失败测试**
  - trial store：
    - `'resetForm and confirm leave no exercise selected'`
    - `'confirm saves the exercise at now + offset and links it to the trial'`：offset 30 → 运动记录 time = NOW + 30 分钟，source 'trial'；trial.exerciseId 等于它的 id；trial.form.exercise 已保存。
    - `'only bg + exercise can be confirmed'`
    - `'a confirmed planned exercise counts once in the next trial'`：确认后 resetForm，再填同样血糖：result.exerciseEffect 等于确认前的那次（±0.01）。
    - `'deleteExercise reverts the prediction'`：删掉后 exerciseEffect 为 0。
    - `'recentExercises, exerciseOverlap, exerciseNames'`：4 小时前结束的不在 recentExercises 里；重叠判定是半开区间（一条结束的时刻正好是另一条开始，不算重叠）。
    - `'profile exercise setting feeds the context'`：high → `context.exerciseScale === 1.5`。
    - `'applySuggestedCarbs and setUnits keep the exercise'`
  - planSummary：
    - `'exercise line'`：`exerciseEffect -2.1`、horizon 300 → `运动预计让未来 5 小时血糖多降约 2.1（这次慢跑 30 分钟）`；`-0.2` → `''`。
    - `'exercise-only snack title and button'`
    - `'post-exercise note'`
  - chartOptions：`'exercise spans are clipped to the chart'`。
  - PlanCard：`'renders the exercise line'`。
- [ ] **Step 2: 运行确认失败** — `npx vitest run tests/stores/trial.test.ts tests/ui tests/components/PlanCard.test.ts`
- [ ] **Step 3: 实现**
  - `context` 增加 `exerciseScale: profile.exerciseScale`，history 取 `records.history`（已含 exercises）。
  - confirm：在同一个 `repo.transaction` 里 `saveExercise`，然后 `records.remember({ …, exercise })`。
  - `resetForm` 不带 exercise。
  - 组装 summarizePlan 的 `exercise` 参数（names = `exerciseNames`，recent = 15 小时内结束过运动）放在 store 的 getter 里，或在页面里组装都可以，二选一，保持单一来源。
- [ ] **Step 4: 运行通过** — `npx vitest run`
- [ ] **Step 5: 提交** — `git commit -m "feat(trial): exercise in trial store, plan card line and chart spans"`

---

### Task 6: 试算页的运动块

**Files:**
- Modify: `src/pages/TrialPage.vue`
- Test: `tests/pages/TrialPage.test.ts`

**Interfaces:**
- Consumes: Task 5 的 store getter/action，`PlanSummary.exerciseLine`；把 `trial.exerciseSpans` 传给 BgChart 的 `exercises` prop。

- 界面（放在"准备打/准备吃"那张卡片之后，单独一张卡片，打短效、打长效时都显示）：
  ```
  已记：18:30 慢跑 30 分钟（已算进预测）   [没去，删掉]      ← 每条 recentExercises 一行
  准备运动   [不运动] [走路] [慢跑]
  多长时间   [15] [30] [45] [60]  [− 30 +] 分钟             ← 选了走路/慢跑才显示；步进器 5–180、步长 5
  什么时候   [现在] [30 分后] [1 小时后]
  和已记录的 18:30 慢跑时间重叠，会算两次                   ← exerciseOverlap 存在时
  ```
  - 选走路/慢跑时，默认 30 分钟、现在开始。
  - "没去，删掉"先弹 `showConfirmDialog({ message: '删掉这条运动记录？' })`，确认后调 `trial.deleteExercise`。
  - 已记录运动的标签：`走路` / `慢跑`。
- 确认：现有"还没填准备吃的食物"弹窗扩展。条件是 `!isBasal && units === 0 && form.exercise && !carbsKnown && carbAdvice.kind === 'range' && carbAdvice.low > 0`。动作：
  - `按建议记录 {X} 克`：X 和计划卡片里的一致；
  - `不吃，只记运动`；
  - 取消 = 返回填写。

- [ ] **Step 1: 失败测试**（TrialPage.test.ts）
  - `'exercise rows appear only after choosing walk or jog; defaults 30 min, now'`
  - `'confirming with a jog records the exercise and resets to 不运动'`
  - `'a recorded upcoming exercise is listed; 没去，删掉 removes it after confirm'`
  - `'overlap hint'`
  - `'exercise-only at 6.0 shows 运动前建议先吃 and confirming asks first'`：选「不吃，只记运动」→ 无餐记录、有运动记录；选「按建议记录」→ 有一餐。
  - `'basal insulin still shows the exercise block'`
- [ ] **Step 2: 运行确认失败** — `npx vitest run tests/pages/TrialPage.test.ts`
- [ ] **Step 3: 实现**（样式沿用页面里的 `.seg`、`.row`、`.lbl`；375px 下每行不横向滚动）
- [ ] **Step 4: 运行通过** — `npx vitest run`
- [ ] **Step 5: 提交** — `git commit -m "feat(trial): plan exercise on the trial page"`

---

### Task 7: 记录页显示和补记运动

**Files:**
- Modify: `src/ui/occasions.ts`, `src/ui/daySummary.ts`, `src/pages/RecordsPage.vue`
- Test: `tests/ui/occasions.test.ts`, `tests/ui/daySummary.test.ts`, `tests/pages/RecordsPage.test.ts`

**Interfaces:**
- Consumes: Task 3（`ExerciseRecord`、`repo.listExercises`、records 的运动 action、`TrialRecord.exerciseId`）。
- Produces：
  ```ts
  Slot 增加 '运动'
  Occasion.exercise?: ExerciseRecord
  Single: type 增加 'exercise'，rec 增加 ExerciseRecord
  buildOccasions(a: { …现有…; exercises: ExerciseRecord[] })
  SummaryItem 增加 { kind: 'exercise'; minutes: number }   // daySummary 顺序：打针、吃、运动、血糖；文案 '运动 {n} 分钟'
  ```
- 规则：
  - 试算的 exerciseId 找到的运动归入那一次。
  - 没有打针、没有吃饭、只有运动时，slot 为 `运动`。
  - 显示文案：`慢跑 30 分钟` / `走路 45 分钟`，标签 `运动`。
  - 在一次里时，开始时间的 HH:mm 和这次不同，加 `（18:30 开始）`。
- 补记：
  - 种类按钮依次为 `打针`、`吃东西`、`运动`、`血糖`；`KIND_LABEL.meal` 改为 `吃东西`。
  - 运动表单字段：方式（`走路` / `慢跑` 两个按钮）、时长（数字输入，单位"分钟"，默认 30）、时间（沿用现有时间输入）。
  - 编辑、删除沿用现有流程。
  - 本任务里"吃东西"仍是填克数，Task 8 再换成共用表单。

- [ ] **Step 1: 失败测试**
  - occasions：
    - `'a trial’s exercise joins its occasion'`
    - `'exercise-only occasion is labelled 运动'`
    - `'manual exercise is a single'`
  - daySummary：`'adds 运动 N 分钟 in order'`，输出 `打针 6 单位 · 吃 40 克 · 运动 45 分钟 · 血糖 2 次`。
  - RecordsPage：
    - `'adds, edits and deletes an exercise via 补记'`
    - `'occasion card shows 慢跑 30 分钟（18:30 开始）'`
    - `'kind buttons read 打针 吃东西 运动 血糖'`
- [ ] **Step 2: 运行确认失败** — `npx vitest run tests/ui tests/pages/RecordsPage.test.ts`
- [ ] **Step 3: 实现** — 页面加载时用 `repo.listExercises(from, to)`，Row 增加 `kind: 'exercise'`；运动标签颜色在 `src/style.css` 现有变量里选一个，和打针、吃、血糖区分开。
- [ ] **Step 4: 运行通过** — `npx vitest run`
- [ ] **Step 5: 提交** — `git commit -m "feat(records): show and add exercise records"`

---

### Task 8: 共用"吃东西"表单、补记选食物、低血糖时记下吃了什么

**Files:**
- Create: `src/components/EatForm.vue`, `src/ui/quickSugar.ts`
- Modify: `src/pages/RecordsPage.vue`, `src/pages/TrialPage.vue`
- Test: `tests/components/EatForm.test.ts`, `tests/ui/quickSugar.test.ts`, `tests/pages/RecordsPage.test.ts`, `tests/pages/TrialPage.test.ts`

**Interfaces:**
- Consumes: Task 4（`quick` prop、快速升糖 id：glucose、cola、honey）；Task 7 的补记表单。
- Produces：
  ```ts
  // EatForm.vue
  props: { foods: Food[]; quick?: Food[]; gramsAbsorptionMin?: number /* 缺省 180 */
           initial?: { items: { food: Food; portions: number }[] } | { grams: number } }
  emits: 'change' → EatValue | undefined     // undefined = 还没有有效内容
  export interface EatValue { items: MealItem[]; totalCarbs: number; absorptionMin: number }
  // 选食物：mealFromItems；填克数：items [{ name: '手动记录', portions: 1, carbs }]，absorptionMin = gramsAbsorptionMin
  // 填克数的输入框保留 class "f-carbs"（现有测试用它）
  // quickSugar.ts
  export function quickEquivalents(grams: number, foods: Food[]): string
  // 依次取 id glucose、cola、honey（缺的跳过），份数 = grams / carbsPerPortion 按 0.5 取整（为 0 的跳过），
  // 0.5 写成 '½'，1.5 写成 '1½'；结果形如 '葡萄糖 3 份、可乐 ½ 罐、蜂蜜 1 汤匙'
  ```
- 补记"吃东西"：
  - 改用 EatForm，有"选食物 / 填克数"切换，默认填克数。
  - 编辑已有一餐：每项的 foodId 都在 `profile.allFoods` 里，就按选食物打开；否则按填克数打开，显示总克数。
- 低血糖弹窗（TrialPage，`result.status === 'blocked'` 那张卡片里，提示下面）：
  - 一行：`15 克快糖约等于：{quickEquivalents(15, allFoods)}`。
  - 按钮 `记一下吃了什么`，打开底部弹窗：
    - 标题 `记一下吃了什么`；
    - 时间输入，默认现在；
    - EatForm，`quick` = 快速升糖类食物，`gramsAbsorptionMin = 60`，默认选食物；
    - 一行 `会同时记下当前血糖 {x.x}`；
    - 按钮 `记录`。
  - 保存：`records.addMeal({ time, …EatValue }, now)` 和 `records.addBg({ time: now, value: bg, trend, source: 'manual' }, now)`，成功后提示 `已记录，15 分钟后复测` 并关闭弹窗。

- [ ] **Step 1: 失败测试**
  - EatForm：
    - `'grams mode emits manual item with the given absorption'`：gramsAbsorptionMin 60、填 15 → `{ totalCarbs: 15, absorptionMin: 60 }`。
    - `'food mode uses mealFromItems'`
    - `'initial items open in food mode; initial grams open in grams mode'`
  - quickSugar：
    - `'15 g'`：用内置食物，结果按顺序含 葡萄糖、可乐、蜂蜜，可乐写作分数。
    - `'missing foods are skipped'`
  - RecordsPage：
    - `'补记 吃东西 can pick foods'`：保存后的一餐 items 带 foodId，absorptionMin 来自食物。
    - `'editing a meal whose food was deleted opens in grams mode'`
  - TrialPage：
    - `'blocked low shows equivalents and records the sugar with the glucose'`：bg 3.4 → 点 `记一下吃了什么` → 点快速升糖里的 `可乐` → `记录`。结果：一餐（absorptionMin 60）+ 一条 3.4 的 manual 血糖，toast `已记录，15 分钟后复测`。
    - `'grams in the low sheet are saved as 60-minute absorption'`
- [ ] **Step 2: 运行确认失败** — `npx vitest run tests/components/EatForm.test.ts tests/ui/quickSugar.test.ts tests/pages`
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行通过** — `npx vitest run`
- [ ] **Step 5: 提交** — `git commit -m "feat: shared eat form, food picking in 补记, log sugar when low"`

---

### Task 9: 设置里的"运动对我的影响"

**Files:**
- Modify: `src/pages/settings/HabitsSection.vue`
- Test: `tests/pages/SettingsPage.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `Profile.exerciseLevel`、`profile.updateProfile`、`profile.exerciseScale`。
- 界面：习惯里在"笔刻度"之后加 `<h3>运动</h3>`。
  - 三个按钮 `偏小` `一般` `偏大`，当前值高亮，缺省为一般。
  - 点按钮立即保存（`updateProfile({ exerciseLevel })`，成功后调用现有的 `saved()`）。
  - 说明文字：`运动后实际血糖总比预测低，就选偏大；总比预测高，就选偏小。`

- [ ] **Step 1: 失败测试** — `'exercise effect setting saves and reloads'`：点 `偏大` 后 `profile.exerciseLevel === 'high'`，`exerciseScale === 1.5`；重新挂载后 `偏大` 高亮。
- [ ] **Step 2: 运行确认失败** — `npx vitest run tests/pages/SettingsPage.test.ts`
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行通过** — `npx vitest run && npx vue-tsc -b && npm run build && npm run build:html`
- [ ] **Step 5: 提交** — `git commit -m "feat(settings): personal exercise effect"`

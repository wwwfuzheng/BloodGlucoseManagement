# 早餐单独的碳水系数 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 早餐可以单独用一个碳水系数，应用推荐这个数，复盘时能单独订正它。

**Architecture:** `engine/params.ts` 定义「哪些算早餐、这一餐用哪个系数」，`predict()` 仍是唯一模型，按餐取系数。系数跟着 `ParamVersion` 保存。推荐规则是纯函数 `engine/breakfastIcr.ts`，`ui/breakfast.ts` 把复盘记录变成它的输入，复盘页的 `BreakfastPanel.vue` 显示并经 `calibrate` store 保存。

**Tech Stack:** Vue 3、Vant 4、Pinia、Dexie、Vitest（现有依赖，不加新包）。

**Spec:** [早餐单独的碳水系数设计](../specs/2026-12-26-breakfast-icr-design.md)

## Global Constraints

- 不设早餐系数时，所有计算结果和现在一样，现有引擎测试不改就通过。
- 避免低血糖优先。推荐值通不过低血糖核对就不给数。
- 应用不自己改系数，只在使用者确认后保存新的 `ParamVersion`。
- 早餐 = 吃饭时间在本地 04:00–10:59。早餐系数范围 2–50。
- `engine/` 无 Vue、无 IO、无 `Date.now()`。CGM 读数不能进入推荐计算。
- 文案用简单中文，推算的数写「约」。375px 宽能用，可点区域至少 44px 高。
- 页面测试首行 `// @vitest-environment happy-dom`，每个测试 `setRepository(freshRepo())`。提交信息用英文 conventional commits。
- `vue-tsc -b` 不检查 `tests/`，改了签名要手动搜 `tests/` 里的调用。

## Review Focus

1. 页面开着时又记了一次低血糖，再点「改成 X」：不保存，提示重新核对。（任务 7）
2. 三餐都偏高（比如短效起效比模型慢）：不能都算到早餐头上。（任务 6）
3. 早餐系数设得比全天大：快糖按早餐系数算（升得更少），推荐里不出现「改回全天」。（任务 1、6）
4. 长效习惯时间在午夜前后（23:30），实际 00:10 才打：仍算同一针，不算干扰。（任务 6）
5. 只改全天系数或恢复没设早餐系数的旧版本：早餐系数的去留在确认框里写明，不能悄悄变。（任务 4）

## 开始前

工作区里还有没提交的「血糖趋势」改动（`TrendPicker.vue`、`RecordsPage.vue`、它的测试和使用说明），和本计划无关。使用者同意后，从 `main` 开分支 `feat/breakfast-icr`，先把它单独提交为 `feat(records): edit the glucose trend`，再提交设计和计划。

---

### Task 1: 引擎按餐取系数

**Files:**
- Modify: `src/engine/types.ts:16`、`src/engine/params.ts`、`src/engine/predict.ts:24`、`src/engine/advise.ts:30`、`src/engine/trial.ts`、`src/ui/occasions.ts:14-20`
- Test: `tests/engine/params.test.ts`、`tests/engine/predict.test.ts`、`tests/engine/trial.test.ts`

**Interfaces — Produces:**
- `Params { icr: number; isf: number; icrBreakfast?: number }`（任务 3 改成必填键）
- `params.ts`：`BREAKFAST = { fromHour: 4, untilHour: 11 } as const`；`isBreakfastTime(t: EpochMs): boolean`；`usesBreakfastIcr(meal: { time: EpochMs; absorptionMin: number }, p: Params): boolean`；`mealIcr(meal: 同上, p: Params): number`；`paramsOf(v: { icr: number; isf: number; icrBreakfast?: number }): Params`
- `TrialResult` 的 `ok` 分支加 `breakfastIcr?: number`

- [ ] **Step 1: 写失败测试**

```ts
// params.test.ts，at(h, m) 为本地时间
const p = { icr: 12, isf: 2.5, icrBreakfast: 9 }
expect([at(3, 59), at(4), at(10, 59), at(11)].map(isBreakfastTime)).toEqual([false, true, true, false])
expect(mealIcr({ time: at(8), absorptionMin: 180 }, p)).toBe(9)
expect(mealIcr({ time: at(11), absorptionMin: 180 }, p)).toBe(12)
expect(mealIcr({ time: at(8), absorptionMin: 60 }, p)).toBe(12)            // 快糖取较大的
expect(mealIcr({ time: at(8), absorptionMin: 60 }, { ...p, icrBreakfast: 15 })).toBe(15)
expect(mealIcr({ time: at(12), absorptionMin: 60 }, { ...p, icrBreakfast: 15 })).toBe(12)
expect(mealIcr({ time: at(8), absorptionMin: 180 }, { icr: 12, isf: 2.5 })).toBe(12)
expect(usesBreakfastIcr({ time: at(8), absorptionMin: 60 }, p)).toBe(false)

// predict.test.ts：起点 8.0、只吃 45 克、180 分钟吸收、不打针
expect(eventual({ now: at(8), mealAt: at(8) })).toBeCloseTo(20.5, 1)
expect(eventual({ now: at(12), mealAt: at(12) })).toBeCloseTo(17.4, 1)
expect(eventual({ now: at(10, 50), mealAt: at(11, 5) })).toBeCloseTo(17.4, 1)  // 按吃饭时间
// 10:30 吃的早餐，从 11:30 开始预测，剩下的部分仍按 9 算
expect(risen).toBeCloseTo(2.5 / 9 * 45 * (1 - absorbedFraction(60, 180)), 3)

// trial.test.ts：7:30、血糖 8.0、45 克、门冬、APP_DEFAULT_TARGETS
expect(run({ units: 4 }, { icr: 12, isf: 2.5 }).doseAdvice).toMatchObject({ low: 3, high: 4 })
expect(run({ units: 4 }, p).doseAdvice).toMatchObject({ low: 4, high: 5 })
expect(run({ units: 4 }, p).carbAdvice).toMatchObject({ low: 35, high: 35 })
expect(run({ units: 4 }, p).breakfastIcr).toBe(9)
expect(run({ units: 4 }, { icr: 12, isf: 2.5 }).breakfastIcr).toBeUndefined()
// 7:30 只计划运动：补糖克数和 icrBreakfast 未设时相同，且 breakfastIcr 为 undefined
```

- [ ] **Step 2:** `npm test -- tests/engine/params.test.ts tests/engine/predict.test.ts tests/engine/trial.test.ts`，预期新测试失败。
- [ ] **Step 3: 实现。** 快糖指 `absorptionMin <= ABSORPTION.veryFast`。`predict` 在 `bgAt` 之外先算好每餐的 `isf / mealIcr(m, params)`，再进循环。`adviseCarbs` 的 `csf` 用 `mealIcr(meal, base.params)`。`breakfastIcr` 只在非长效、且计划的餐时间和吸收时间满足 `usesBreakfastIcr`、且有计划剂量或碳水时填。`habitDoseFor` 和 `mealSlot` 改用 `isBreakfastTime`。
- [ ] **Step 4:** `npm test -- tests/engine tests/ui/occasions.test.ts`，预期全部通过，旧断言一个都不改。
- [ ] **Step 5:** `git commit -m "feat(engine): use a separate carb ratio for breakfast meals"`

### Task 2: 保存和备份

**Files:**
- Modify: `src/data/schema.ts:11,27`、`src/data/repo.ts:85-88`、`src/engine/bounds.ts:14`、`src/stores/profile.ts`
- Test: `tests/engine/bounds.test.ts`、`tests/data/repo.test.ts`、`tests/data/backup.test.ts`、`tests/stores/profile.test.ts`，以及 `tests/stores/calibrate.test.ts:246`、`tests/pages/ReviewPage.test.ts:237` 的旧调用

**Interfaces:**
- Consumes: `Params`、`paramsOf`
- Produces:
  - `ParamVersion.icrBreakfast?: number`；`SCHEMA_VERSION = 5`
  - `checkParams(icr: number, isf: number, icrBreakfast?: number): string | null`，新文案「早餐碳水系数应在 2–50 之间」
  - `writeVersion(p, value: Omit<ParamVersion, 'id' | 'icrBreakfast'> & { icrBreakfast: number | undefined })`，必填键让漏传时类型检查报错
  - `setParams(params: Params, now: EpochMs, opts?: { restoredFrom?: string }): Promise<void>`，来源固定为 `'manual'`

- [ ] **Step 1: 写失败测试**

```ts
expect(checkParams(12, 2.5, 1.9)).toBe('早餐碳水系数应在 2–50 之间')
expect(checkParams(12, 2.5, undefined)).toBeNull()
// 备份：第 4 版（没有该字段）和第 5 版都能导入；第 6 版提示「请先升级」；icrBreakfast 为 1 或 '9' 的拒绝
// 导出再导入后 listParamVersions()[0].icrBreakfast 仍为 9
// profile store
await store.setParams({ icr: 12, isf: 2.5, icrBreakfast: 9 }, 2000)
expect(store.params).toMatchObject({ icr: 12, isf: 2.5, icrBreakfast: 9, source: 'manual' })
await expect(store.setParams({ icr: 12, isf: 2.5, icrBreakfast: 8 }, 3000, { restoredFrom: old.id })).rejects.toThrow('原版本已改变')
await store.completeSetup(setupInput, 4000)
expect(store.params!.icrBreakfast).toBeUndefined()
```

- [ ] **Step 2:** `npm test -- tests/engine/bounds.test.ts tests/data tests/stores/profile.test.ts`，预期新测试失败。
- [ ] **Step 3: 实现。** 恢复旧版本时三个系数都要和原版本一致。`validSource` 里传给 `calibrate` 的 `current` 用 `paramsOf(current)`。更新写死 4 和 5 的旧断言（`repo.test.ts:40`、`backup.test.ts:37`）和 `setParams` 的旧调用。Dexie 版本不动。
- [ ] **Step 4:** `npm test -- tests/data tests/stores tests/engine/bounds.test.ts tests/pages/ReviewPage.test.ts`，预期通过。
- [ ] **Step 5:** `git commit -m "feat(data): store an optional breakfast carb ratio with each version"`

### Task 3: 所有调用点都带上早餐系数

**Files:**
- Modify: `src/engine/types.ts:16`、`src/engine/calibrate.ts`、`src/stores/trial.ts:78,314,322`、`src/stores/calibrate.ts:75,96,315`、`src/pages/CurvePage.vue:87`
- Test: `tests/stores/trial.test.ts`、`tests/stores/calibrate.test.ts`、`tests/pages/CurvePage.test.ts`

**Interfaces — Produces:** `Params { icr: number; isf: number; icrBreakfast: number | undefined }`（必填键）；`CalibProposal extends Pick<Params, 'icr' | 'isf'>`；`compareCandidate` 不变。

- [ ] **Step 1: 写失败测试**

```ts
// trial store：早餐系数 9、08:00 填 45 克
expect(trial.context!.params.icrBreakfast).toBe(9)
// 确认前在别处把早餐系数从 9 改成 10（同 icr、isf）：confirm 抛「设置已变化，请重新打开后再试算」，不写任何记录
// 候选对照：候选 isf 不同、早餐系数 9，shadow 末值等于 runTrial(form, {params: {icr: c.icr, isf: c.isf, icrBreakfast: 9}}) 的末值
// 启用候选后
expect(profile.params).toMatchObject({ icrBreakfast: 9, source: 'calibrated' })
// CurvePage：NOW 12:00，08:00 血糖 8.0 + 45 克早餐，系数 12.5 / 2.5，早餐系数 9
expect(w.text()).toContain('现在估计约 20.5')   // 没设早餐系数时是 17.0
```

- [ ] **Step 2:** 跑这三个文件，预期新测试失败。
- [ ] **Step 3: 实现。** 先把 `icrBreakfast` 改成必填键，再跑 `npx vue-tsc -b`，逐个改掉报错的地方。取当前系数一律用 `paramsOf(profile.params)`。`cautiousParams` 原样带回 `current.icrBreakfast`，`unitOptions` 把三个系数都乘 `margin`（未设则仍为 `undefined`）。
- [ ] **Step 4:** `npx vue-tsc -b` 无报错；`npm test -- tests/stores tests/pages/CurvePage.test.ts tests/engine/calibrate.test.ts` 通过。
- [ ] **Step 5:** `git commit -m "feat: carry the breakfast carb ratio through trials, curves and candidates"`

### Task 4: 设置页、系数说明和计划卡片

**Files:**
- Create: `src/ui/paramText.ts`、`tests/ui/paramText.test.ts`
- Modify: `src/ui/paramMeaning.ts`、`src/components/ParamMeaning.vue`、`src/pages/settings/ParamsSection.vue`、`src/pages/SettingsPage.vue:45`、`src/pages/ReviewPage.vue:205`、`src/components/ReviewInsights.vue`（同期其他系数）、`src/components/CandidatePanel.vue`、`src/pages/CalibratePage.vue:86-94`、`src/pages/SetupWizard.vue:264`、`src/ui/planSummary.ts`、`src/components/PlanCard.vue`
- Test: `tests/ui/paramMeaning.test.ts`、`tests/ui/planSummary.test.ts`、`tests/components/PlanCard.test.ts`、`tests/pages/SettingsPage.test.ts`、`tests/pages/SetupWizard.test.ts`

**Interfaces — Produces（`paramText.ts`）:**
- `paramSummary(p: Params): string` → `碳水系数 12 · 早餐 9 · 敏感系数 2.5`，没设时不含「早餐」
- `breakfastLine(from: Params, to: Params): string`，两边一样时返回空字符串
- `breakfastDose(from: Params, to: Params): string`，举 45 克的例子，单位数保留一位小数、去掉 `.0`
- `breakfastKept(p: Params): string` → `早餐碳水系数不变，仍是 9`，没设时空字符串
- `PlanSummary.breakfastLine: string`
- 设置页折叠栏摘要：`1 单位抵 12 克碳水（早餐 9）· 降 2.5`，没设时和现在一样

- [ ] **Step 1: 写失败测试**

```ts
const none = { icr: 12, isf: 2.5, icrBreakfast: undefined }, nine = { ...none, icrBreakfast: 9 }
expect(breakfastLine(none, nine)).toBe('早餐碳水系数 12（和全天一样）→ 9')
expect(breakfastLine(nine, none)).toBe('早餐碳水系数 9 → 12（和全天一样）')
expect(breakfastDose(none, nine)).toBe('同样吃 45 克碳水，早餐短效从约 3.8 单位变成约 5 单位。')
expect(summarizePlan({ ...a, result: { ...ok, breakfastIcr: 9 } }).breakfastLine).toBe('早餐按 1 单位抵约 9 克碳水算')
expect(paramMeaning(nine).map(i => i.name)).toEqual(['碳水系数', '早餐碳水系数', '敏感系数'])
expect(paramMeaning(none)).toHaveLength(2)

// SettingsPage，估算为 12.5 / 2.5
// 填 icrBreakfast=9 → 确认框含「12.5（和全天一样）→ 9」「约 3.6 单位变成约 5 单位」；取消则不新建版本
// 填 8 → 确认框另含「比全天多打了四成以上，请再核对一遍」；填 9 不含
// 清空后保存 → params.icrBreakfast 为 undefined，确认框写「→ 12.5（和全天一样）」
// 只改 icr、早餐系数不动 → 保存后早餐系数仍为 9，确认框写「早餐碳水系数不变，仍是 9」
// 恢复没有早餐系数的旧版本 → 确认框写「早餐碳水系数 9 → 12.5（和全天一样）」，恢复后为 undefined
// SetupWizard：已有早餐系数时最后一步写「早餐碳水系数会清空，需要时再到复盘里看推荐」
```

- [ ] **Step 2:** 跑上面的测试文件，预期新测试失败。
- [ ] **Step 3: 实现。** 字段 `name="icrBreakfast"`，标签「早餐碳水系数（选填，04:00–10:59 吃的）」，下面写「留空就和全天一样。」和链接「不知道填多少？看推荐」（`/review?tab=params`，44px 高），再写「如果以前为了早餐把全天的数改小过，请和医生商量要不要改回去。」留空时 `parse('')` 是 `NaN`，要转成 `undefined`；填了非数字按超范围报错。没设也没填早餐系数时，保存流程和现在一样，不多弹窗。恢复确认框的「仅恢复这两个系数」改成「仅恢复系数」。候选面板和「观察候选」确认框加 `breakfastKept`。
- [ ] **Step 4:** 跑同一批测试加 `tests/pages/CalibratePage.test.ts tests/components`，预期通过。
- [ ] **Step 5:** `git commit -m "feat(settings): edit and show the breakfast carb ratio"`

### Task 5: 专项校准只测全天系数

**Files:**
- Modify: `src/engine/calibrate.ts`、`src/stores/calibrate.ts:50-68`、`src/ui/calibrate.ts`、`src/pages/CalibratePage.vue:160-170`
- Test: `tests/engine/calibrate.test.ts`、`tests/ui/calibrate.test.ts`、`tests/pages/CalibratePage.test.ts`

**Interfaces — Produces:** `CalibBlock` 加 `{ code: 'breakfast'; until: EpochMs }`；`startBlocks` 入参加 `breakfastSet?: boolean`；`CalibResult` 加 `skippedBreakfast: number`。

- [ ] **Step 1: 写失败测试**

```ts
// NOW 09:00，前两步条件都满足
expect(startBlocks({ ...base, kind: 'meal', breakfastSet: true })).toContainEqual({ code: 'breakfast', until: at(11) })
expect(startBlocks({ ...base, kind: 'meal', breakfastSet: false }).some(b => b.code === 'breakfast')).toBe(false)
expect(startBlocks({ ...base, kind: 'correction', breakfastSet: true }).some(b => b.code === 'breakfast')).toBe(false)
// 常规胰岛素 30 分钟后才吃：10:30 开始可以，until 为 10:30
expect(blockText({ code: 'breakfast', until: at(11) }, NOW)).toBe('早餐用的是单独的系数，测全天系数请等到 11:00 以后')
// 两次 08:00 的定量餐：设了早餐系数时 skippedBreakfast 为 2、icr.count 为 0；没设时照旧计入
// 08:00 偏低中止的定量餐：cautiousParams 仍按它放大系数，calibrate 仍不许 icr 变小
```

- [ ] **Step 2:** 跑这三个文件，预期新测试失败。
- [ ] **Step 3: 实现。** 是否早餐按开始时间加进餐延迟（常规胰岛素 30 分钟）判断。跳过时结果区写「早上的 2 次定量餐没有算进全天系数」，全部被跳过时结果区也要显示（`showResult` 加上 `skippedBreakfast > 0`）。
- [ ] **Step 4:** 跑同一批测试加 `tests/stores/calibrate.test.ts`，预期通过。
- [ ] **Step 5:** `git commit -m "feat(calibrate): keep breakfast meals out of the all-day carb ratio"`

### Task 6: 推荐规则和早餐样本

**Files:**
- Create: `src/engine/breakfastIcr.ts`、`src/ui/breakfast.ts`、`tests/engine/breakfastIcr.test.ts`、`tests/ui/breakfast.test.ts`
- Modify: `src/ui/dailyTrends.ts`（提出 `mealSample`）、`src/ui/reviewEvidence.ts`（长效时间）、`src/ui/reviewInsights.ts`（`factors`）、`src/components/ReviewInsights.vue:20`
- Test: `tests/ui/dailyTrends.test.ts`、`tests/ui/reviewEvidence.test.ts`、`tests/ui/reviewInsights.test.ts`

**Interfaces — Produces:**

```ts
// engine/breakfastIcr.ts
export const BREAKFAST_RULES = { days: 14, minDays: 5, minDaysLoosen: 3, minPeerDays: 3, minChange: 0.05,
  start: 1.15, maxStep: 1.15, maxTotal: 1.35, minAbsorbed: 0.9 } as const
export interface BreakfastInput {
  params: Params; safeLow: number
  breakfasts: { date: string; carbs: number; absorbed: number; error: number }[]  // error = 实测 − 预测
  peers: { date: string; error: number }[]                                        // 午餐、晚餐
  replays: { carbs: number; readings: { value: number; acted: number }[] }[]      // acted = 那时短效已起作用的比例
  recentLow: boolean; breakfastLows: number
}
export type BreakfastAdvice =
  | { kind: 'start' | 'loosen'; value: number; low: number; high: number }
  | { kind: 'tighten'; value: number; low: number; high: number; limited?: 'step' | 'total' | 'safety' }
  | { kind: 'reset'; value: number; lows: number }
  | { kind: 'keep'; reason: 'notHigh' | 'close' | 'atLimit' }
  | { kind: 'wait'; reason: 'recentLow' | 'few' | 'peers' | 'risk' }
export function adviseBreakfastIcr(a: BreakfastInput): BreakfastAdvice

// ui/dailyTrends.ts
export function mealSample(row: ReviewRow, profile: Profile, now: number):
  { label: '早餐' | '午餐' | '晚餐'; date: string; error: number; time: number; minutes: number } | undefined

// ui/reviewInsights.ts：最后加一个参数，factors 用它决定文案
export function reviewInsights(rows: ReviewRow[], profile: Profile, now: number, days: ReviewWindow, breakfastSet = false)

// ui/breakfast.ts
export interface BreakfastReport {
  advice: BreakfastAdvice; total: number; usable: number; days: number; meanError: number
  reasons: string[]   // 没用上的主要原因，最多 2 条，按次数从多到少
}
export function breakfastReport(a: { rows: ReviewRow[]; trials: TrialRecord[]; history: ReviewHistory
  profile: Profile; params: Params; targets: Targets; now: number }): BreakfastReport
```

- [ ] **Step 1: 写推荐规则的失败测试**（全天 12.5、敏感 2.5、安全下限 5.0；每次 45 克、已吸收 1；`errs` 每个数一天；午晚餐 3 天、误差 0）

| 场景 | 早餐系数 | 早餐误差 | 其他条件 | 预期 |
|---|---|---|---|---|
| 没记录 | 未设 | — | 无午晚餐 | `start` 10.9，范围 9.3–10.9 |
| 没记录，刚低血糖 | 未设 | — | `recentLow` | `wait recentLow` |
| 3 天都不高 | 未设 | −0.2, −0.4, 0 | — | `keep notHigh` |
| 起点通不过核对 | 未设 | — | 早餐后实测 6.0，`acted` 1 | `wait risk` |
| 自己的记录够 | 未设 | 0.6, 1, 1.4, 1, 1 | — | `tighten` 11.4 |
| 偏高 | 10.9 | 0.6, 1.4, 1, 1.2, 0.8 | — | `tighten` 10.1，范围 9.8–10.1 |
| 偏高很多 | 10.9 | 3, 3.4, 2.6, 3, 3 | — | `tighten` 9.5，`limited: 'step'` |
| 同上，只有 4 天 | 10.9 | 去掉最后一个 | — | `wait few` |
| 同上，午晚餐只有 2 天 | 10.9 | 同「偏高很多」 | — | `wait peers` |
| 三餐都高 1.2 | 10.9 | 1.2, 1, 1.4, 1.2, 1.2 | 午晚餐误差 1.2 | `keep shared` |
| 忽高忽低 | 10.9 | 4, −3, 3, −2, 1 | — | `keep close` |
| 接近总上限 | 9.9 | 同「偏高很多」 | — | `tighten` 9.3，`limited: 'total'` |
| 已到总上限 | 9.3 | 同「偏高很多」 | — | `keep atLimit` |
| 核对后少改 | 10.9 | 同「偏高很多」 | 早餐后实测 6.2 | `tighten` 9.8，`limited: 'safety'` |
| 核对不过 | 10.9 | 同「偏高很多」 | 早餐后实测 5.2 | `wait risk` |
| 偏低 | 10.9 | −1, −0.6, −0.8 | `recentLow` 也一样 | `loosen` 12 |
| 偏低很多 | 10.9 | −4, −4.2, −3.8 | — | `loosen` 12.5 |
| 早餐后低血糖 | 10.9 | 任意 | `breakfastLows: 1` | `reset` 12.5 |
| 早餐系数比全天大 | 14 | −1, −0.6, −0.8 | `breakfastLows: 1` | `keep notHigh`，不出现 `reset` |

- [ ] **Step 2:** `npm test -- tests/engine/breakfastIcr.test.ts`，预期失败。
- [ ] **Step 3: 实现 `adviseBreakfastIcr`**，按这个顺序判断：

```text
cur = icrBreakfast ?? icr；up1 = 向上取一位小数
1. breakfastLows > 0 且 cur < icr → reset
2. shared = 午晚餐满 3 个日期 ? max(0, 平均误差) : 0
   x_i = (error − shared) / (carbs × absorbed)；m = 平均；se = 样本标准差 / √n
   raw = up1(isf / (isf/cur + m − se))，分母 ≤ 0 时取无穷大；low = isf / (isf/cur + m + se)，取一位小数；high = raw
3. 满 3 天且 m < 0 → v = min(icr, raw)；cur < icr 且 v ≥ cur × 1.05 → loosen（low、high 不超过 v），否则 keep notHigh
4. recentLow → wait recentLow
5. 不满 5 天或午晚餐不满 3 天：已设 → wait few（天数优先）或 peers；未设 → v = up1(icr / 1.15)，
   通过核对 → start（low = icr / 1.35，high = v），否则 wait risk
6. raw > cur × 0.95 → keep close
   v = max(raw, up1(cur / 1.15), up1(icr / 1.35))；v > cur × 0.95 → keep atLimit
   核对不过就每次加 0.1，加到 v > cur × 0.95 → wait risk
核对：每条实测 value − isf × carbs × (1/v − 1/cur) × acted ≥ safeLow
```

**实现时的改动**（原因见设计第 4 节「写代码时补的规则」，和上面的步骤冲突时以这里为准）：

- `replays` 每条多一个 `icr`（那次试算用的早餐系数），多打的量按 `max(0, 1/v − 1/icr)` 算。回头核对看近 14 天所有版本的早餐，不只现用版本，所以 `breakfastReport` 多一个参数 `versions`。
- `BreakfastInput` 多一个 `lowRatios`：近 60 天早餐后低血糖过的那几次当时用的系数（`icrBreakfast ?? icr`）。`start` 和 `tighten` 的值必须比它们都大。
- 没设早餐系数、满 3 天时，起点取 `max(up1(icr / 1.15), up1(isf / (isf/icr + m)))`，大于 `icr × 0.95` 就是 `keep`。
- 第 3 步改用没扣 `shared` 的平均值和标准误差。
- 平均值和标准误差按碳水加权：`x = carbs × absorbed`，`m = Σ(error − shared) / Σx`，`se = √(Σ(error − shared − m·x)² / (n − 1)) · √n / Σx`。碳水都一样时和上面的公式相等。「打多了」统一成一个判断：满 3 天且误差合计小于 0。
- 近 60 天不分版本和设置已有 3 天以上可靠早餐、现用设置下不满 3 天时，不给研究起点，改给 `wait few`。
- `keep` 多两个原因 `shared` 和 `unclear`，分法见 Task 7。
- `BreakfastInput` 多一个 `tooStrong`：近 60 天里用过、最后那段时间（最多 14 天，取到最近一次为止的任一段，满 3 天）平均低于当时预计的系数，不分版本和设置；另外按版本、针型、设置、复盘时间分开再各查一遍，有一组偏低就算。比 `cur` 小的总是算数；`cur` 和更大的，在现用版本和设置有 3 天以上更新的早餐时不算。但现用版本在另一种设置（复盘时间、针型等）下，近 14 天有 3 天以上平均偏低时，`cur` 仍然算数。只要有一个算数，就不给 `start`，改给 `wait few` 或 `wait peers`；`tighten` 必须比它们都大。
- 低于安全下限的实测不受下一餐截断，只受下一针短效和 6 小时限制。
- 起点由他自己的平均值决定时，`low` 和 `high` 都等于 `value`。其他情况 `high` 等于 `value`；`low` 只到能通过同样核对的最小一位小数，没有就等于 `value`。
- `breakfastLows` 不分系数版本和针型；低血糖线取当时和现在较高的一个。

- [ ] **Step 4:** 重跑，预期通过。再加一个固定种子的随机测试（2000 组）：`tighten` 和 `start` 的值不小于 `icr / 1.35` 和 `cur / 1.15`，并通过核对。
- [ ] **Step 5: 写样本和长效规则的失败测试**

```ts
// reviewEvidence：习惯 11:00，种类剂量相同
// 实际 11:28 → strong；12:01 → excluded；同一习惯时间记两针 → excluded；剂量或种类不同 → excluded
// 习惯 23:30，实际次日 00:10 → strong
// breakfast.ts
expect(breakfastReport(fiveHighBreakfasts).advice.kind).toBe('tighten')
// 旧系数版本、其他针型、quality 不是 strong、吸收比例 < 0.9、快糖早餐：不计入 usable，仍计入 total
// 早餐试算没做复盘，但 2 小时后手记 3.5：advice.kind 为 'reset'（早餐系数 < 全天）
// 回头核对只取到下一餐或下一针那一刻（含）为止的手记，再晚的不用；最多看 6 小时
// 只有 CGM 读数时 replays 里没有读数
// reviewInsights.signals：早餐偏高写「早餐」「早餐碳水系数」，午晚餐写「其他餐」「全天碳水系数」；没设早餐系数时都写「碳水系数」
```

- [ ] **Step 6:** `npm test -- tests/ui`，预期新测试失败。
- [ ] **Step 7: 实现。** 窗口用 `reviewDates(now, 14)`。早餐样本 = `mealSample` 为早餐、吸收时间超过 60 分钟、`absorbedFraction(minutes − mealOffsetMin, absorptionMin) ≥ 0.9`，不看有没有设早餐系数。`breakfastReport` 只看现用系数版本；`recentLow` = 窗口内任一 `row.low` 或 `periodFacts(...).lowCount > 0`；`breakfastLows` 直接查试算（`firstLow`），不要求做过复盘。`dailyTrends` 改用 `mealSample`，去重和低血糖处理留在原处，输出不变。长效记录按「前一天、当天、后一天的习惯时间里最近的一个，相差不超过 60 分钟」匹配，每个习惯时间只能用一次。`tests/ui/reviewEvidence.test.ts:34` 里 28 分钟的旧断言改成 61 分钟。
- [ ] **Step 8:** `npm test -- tests/ui tests/engine/breakfastIcr.test.ts tests/stores/reviews.test.ts`，预期通过。
- [ ] **Step 9:** `git commit -m "feat(review): work out a cautious breakfast carb ratio from reviews"`

### Task 7: 复盘页的早餐系数卡片

**Files:**
- Create: `src/components/BreakfastPanel.vue`、`tests/components/BreakfastPanel.test.ts`
- Modify: `src/ui/breakfast.ts`（加文案函数）、`src/stores/calibrate.ts`、`src/pages/ReviewPage.vue`
- Test: `tests/ui/breakfast.test.ts`、`tests/stores/calibrate.test.ts`、`tests/pages/ReviewPage.test.ts`

**Interfaces — Produces:**
- `breakfastText(r: BreakfastReport, p: Params, safeLow: number): { title: string; lines: string[]; action?: string }`
- `useCalibrateStore().adoptBreakfast(shown: BreakfastAdvice, now: EpochMs): Promise<void>`
- `BreakfastPanel` props：`{ report: BreakfastReport; busy: boolean }`，事件 `adopt`

固定文案：

| 情况 | 标题 | 正文 | 按钮 |
|---|---|---|---|
| start | 推荐先用 10.9 | 范围约 9.3–10.9 克/单位，先从最保守的一头开始。这是按研究推的，不是按你的记录算的。 | 设为 10.9 |
| tighten | 建议改成 10.1 | 近 14 天有 5 天早餐能比较，实测平均比预计高约 1.0。算下来约 9.8–10.1 克/单位，取打得较少的一头。 | 改成 10.1 |
| ├ step | | 一次最多多打一成半，先改到这里，用几天再看。 | |
| ├ total | | 这是上限。还偏高请找医生，不要再改小。 | |
| └ safety | | 再改小，过去有早餐后可能低于 5.0，先改到这里。 | |
| loosen | 建议改成 12 | …实测平均比预计低约 0.8，早餐可能打多了。 | 改成 12 |
| reset | 建议先改回和全天一样 | 近 14 天早餐后有 1 次低血糖。 | 改回和全天一样 |
| keep notHigh | 先不用改 | 早餐实测没有高于预计，不用多打。 | — |
| keep close | 先不用改 | 早餐实测和预计接近。 | — |
| keep atLimit | 已经到上限 | 早餐比全天多打约三成半。还偏高请找医生，不要再改小。 | — |
| wait recentLow | 先不推荐多打 | 近 14 天出现过低血糖，请先和医生核对。 | — |
| wait few | 记录还不够 | 要有 5 天能比较的早餐，现在有 2 天。 | — |
| wait peers | 还缺午餐或晚餐 | 要有 3 天能比较的午餐或晚餐，才看得出是不是只有早餐偏高。 | — |
| wait risk | 先不推荐多打 | 再多打，过去有早餐后可能低于 5.0。 | — |

**实现时的改动**（和上表冲突时以这里为准）：

- `start` 由他自己的平均值决定时，正文是「这是按研究推的，又按你已有的早餐记录少加了一点。先用这个数，用几天再看。」
- 范围只有一个数时不写范围。`loosen` 也写范围。
- `safety`：「看过去的早餐记录，再改小可能就打多了，先改到这里。」`wait risk`：「看过去的早餐记录，再加量可能就打多了。请先和医生核对。」
- `keep atLimit` 按实际差距写：「早餐比全天多打约 34%，已经到推荐的上限。还偏高请找医生，不要再改小。」
- `keep` 的原因按平均值分：扣掉三餐共有的部分后仍值得改，是 `unclear`（「早餐平均偏高，但还看不准。先不改，再记几天。」）；扣掉前才值得改，是 `shared`（「午餐或晚餐平均也比预计高一些。去掉这部分，早餐多出来的不多，先不用单独改早餐。」）；都不值得，是 `close`（「早餐实测平均和预计接近。」）。
- 没设早餐系数时，最后的链接只写「自己填」。
- `breakfastText(r, p)` 没有 `safeLow` 参数。

- [ ] **Step 1: 写失败测试**

```ts
// breakfastText：上表每行一个断言；没设且 keep 时标题为「先不用设」
// BreakfastPanel：显示「现在 10.9」或「现在和全天一样」；有没用上的早餐时写「有 3 次早餐没用上，主要是：期间有额外进食」；
//   有「自己填，或停用」链接到 #/settings?section=params
// store
await store.adoptBreakfast(advice, NOW)
expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, icrBreakfast: 10.1, source: 'calibrated' })
// start、reset 的 source 为 'manual'；reset 和改到全天系数时 icrBreakfast 为 undefined
await repo.saveBg({ id: 'low', time: NOW - HOUR, value: 3.4, source: 'manual' })
await expect(store.adoptBreakfast(advice, NOW)).rejects.toThrow('记录已变化，请重新核对')
expect(profile.params!.id).toBe(before)
// ReviewPage：点按钮 → 确认框含新旧系数、45 克的单位数、「全天碳水系数和敏感系数不变」「请先和医生核对」；
//   有候选时含「会结束候选观察」；取消不保存；连点两下只存一个版本；保存后卡片变成「记录还不够」
// 每日复盘：tighten、loosen、reset 时有「早餐系数可以订正，去看看」链接到 #/review?tab=params；start 时没有
```

- [ ] **Step 2:** 跑这四个文件，预期失败。
- [ ] **Step 3: 实现。** `adoptBreakfast` 走 `exclusive`，在一个事务里 `readReviews(now)` 重算 `breakfastReport`，`advice` 和 `shown` 的 JSON 不同就抛错，再用 `writeVersion` 保存。只接受带 `value` 的建议。确认框正文用 `breakfastLine` 和 `breakfastDose`。卡片放在「现在用的系数」后、候选面板前。start 时加一句「先确认上午不吃不打时血糖稳」，链接 `/calibrate`。
- [ ] **Step 4:** 跑同一批测试加 `tests/components`，预期通过。
- [ ] **Step 5:** `git commit -m "feat(review): recommend and correct the breakfast carb ratio on its own"`

### Task 8: 说明文档和整体检查

**Files:**
- Modify: `docs/user-guide.md`（7、7.2、8.1、8.2、9、340 行）、`AGENTS.md`、`src/ui/pageGuides.ts:34`、`src/components/CandidatePanel.vue:90`、`src/pages/ReviewPage.vue:206`、`docs/superpowers/plans/2026-12-26-breakfast-icr.md`（验证记录）

- [ ] **Step 1: 改文案。** 三处「复盘不会改系数」改成「复盘不会自动改系数。早餐系数可以在『我的系数』里按建议订正，其他系数请和医生核对。」同步改断言了旧文案的测试。
- [ ] **Step 2: 改文档。** 使用说明写清：早餐系数是什么、推荐怎么来、怎么订正和停用、长效相差 1 小时内不算干扰、专项校准的定量餐选午餐或晚餐。`AGENTS.md`：`SCHEMA_VERSION` 改为 5；写明取系数用 `paramsOf`、按餐取系数用 `mealIcr`，不要手拼 `{ icr, isf }`；写明只有早餐系数能从日常复盘订正。
- [ ] **Step 3: 全量检查。** 同时跑 `npm test` 和 `npm run build`，再跑 `git diff --check`，预期全部通过。
- [ ] **Step 4: 界面检查。** 375px 宽，用隔离的测试数据，看设置页、复盘卡片（start、tighten、reset、wait）、计划卡片：无横向溢出，按钮和链接至少 44px 高。
- [ ] **Step 5:** 把检查结果写进本计划末尾，`git commit -m "docs: explain the breakfast carb ratio"`

### 整体检查后的修改

整个分支检查后一次改完，提交在 Task 8 之后：早餐按碳水加权；研究起点只给没有记录的人；低血糖时记的食物加选填标记，取较大的系数；没设早餐系数时，`tighten` 也显示「先确认上午不吃不打时血糖稳」；复盘时间太短时在卡片上说明；使用说明按检查结果订正。

### 验证记录（2026-12-26，提交 8f27220）

- `npm run build` 正常；`npm test` 68 个文件、1315 个测试全部通过；`git diff --check` 干净。没有部署。
- 界面用隔离的地址和测试数据看过，宽 375px，没有横向溢出，也没有报错：
  - 复盘卡片：起点、改小、改回全天、不推荐多打都显示正常，按钮和链接高 48px。没设早餐系数时，起点和改小都显示「先确认上午不吃不打时血糖稳」。
  - 保存后只有早餐系数变，全天 12.5 和敏感 2.5 不变。
  - 复盘时间设成 2 小时，卡片写明没法比较，建议改成 3 小时或更久。
  - 改长效剂量后，卡片写「记录还不够」，不再按研究给起点。
  - 设置页的输入框和链接高 44px；早上 7:30 试算时，计划卡片写「早餐按 1 单位抵约 10.9 克碳水算」。
- 用模拟数据重跑了推荐规则，结果在设计文档第 4 节。

# 胰岛素与血糖试算 H5 应用 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 做一个纯前端 PWA。打针前输入当前血糖、准备打的剂量和准备吃的东西，应用叠加此前所有未代谢完的胰岛素和食物，画出预测血糖曲线，并给出"吃多少 / 打多少"的区间建议。数据只存在手机本地。

**Architecture:** 纯 TS 计算引擎（`src/engine/`，不依赖 Vue、Dexie、浏览器 API，全部单元测试）+ 数据访问层（`src/data/`，Repository 接口 + Dexie 实现）+ Pinia stores + Vue 页面。页面只通过 store 读写，store 只通过 Repository 访问数据。

**Tech Stack:** Vite + Vue 3 + TypeScript, Vant 4, Pinia, Vue Router（hash 模式）, ECharts 5 + vue-echarts, Dexie 4, vite-plugin-pwa, Vitest + @vue/test-utils + happy-dom + fake-indexeddb。

**Spec:** `docs/superpowers/specs/2026-12-06-insulin-glucose-h5-design.md`（执行前必须通读；本计划中"§x"均指该文档的章节）

## Global Constraints

- 血糖单位 mmol/L；所有界面文案为中文；计算步长 5 分钟。
- 时间一律用 `EpochMs`（毫秒时间戳）；"HH:mm" 习惯时间和"按天分组"使用设备本地时区。
- 数据只存 IndexedDB，运行时不发任何网络请求（加载应用本身除外）。
- `src/engine/` 不得 import `vue`、`pinia`、`dexie`、`src/data/`、`src/stores/` 或任何浏览器 API。
- 每处显示建议的地方都固定显示：`预测仅供参考，不能替代医生建议`。
- 应用绝不自动修改参数；ICR/ISF、目标值、曲线参数的任何变更都由用户在界面上确认。
- 取整：碳水建议按 5 克（下界向上、上界向下）；剂量按笔刻度向下；份量按 0.5。
- 默认值：`DEFAULT_TARGETS`（引擎通用默认，引擎测试使用）为 目标血糖 6.5，餐后理想区间 5.5–7.8，低血糖线 3.9，安全下限 4.4，高血糖线 10.0；**应用首次设置写入 Profile 的 targets 为 `{ ...DEFAULT_TARGETS, safeLow: 5.0 }`**（使用者为脆性糖尿病，见 spec §7.3）；校准期偏移 目标 +0.5、区间下界 +0.5、区间上界 +0.7；笔刻度 1；单次短效上限 15；复盘 +180 分钟；备份提醒 7 天；常吃主食 `['rice','mantou']`。
- 路由用 hash 模式；构建产物 `base: './'`，可部署到任意 HTTPS 静态托管。
- 依赖使用安装时的当前稳定大版本（本机 Node 24.14 / npm 11.9 已验证可用）。

## Review Focus

1. **连点两次"确认并记录"**：只能生成一条打针记录，否则剩余胰岛素翻倍，下一次的建议就会错。测试在 Task 14。
2. **跨午夜**：23:30 的晚饭、00:10 的血糖要分到两个本地日期，预测曲线跨午夜也要连续。测试在 Task 2（`groupByLocalDay`）。
3. **补记、删除、修改过去的记录**：删掉一针之后，下一次试算的剩余量（IOB）和曲线要立刻跟着变；时间晚于"现在 + 5 分钟"的记录要拒绝。测试在 Task 13。
4. **输入填到一半**：血糖为空、正在输入"7."（解析出 NaN）、碳水为空时，不能出现 NaN 曲线或 NaN 建议。测试在 Task 9。
5. **导入坏的或来自新版本的备份**：现有数据必须原封不动。测试在 Task 12。

---

## 文件结构

```
src/
  engine/                      纯计算，无副作用
    types.ts                   共享类型
    time.ts                    本地时间工具
    insulins.ts                胰岛素目录（§8.1 表）
    insulinCurve.ts            作用曲线、IOB、校验、序列
    carbs.ts                   碳水吸收（§8.2）
    momentum.ts                CGM 趋势（§8.3）
    params.ts                  系数估算、目标值、习惯剂量（§7）
    basal.ts                   长效偏差、虚拟历史、漏记检查（§8.4）
    predict.ts                 预测血糖曲线（§8.5）
    safety.ts                  输入校验与安全规则（§8.7）
    advise.ts                  碳水/剂量建议（§8.6）
    portions.ts                克数 → 份量文案
    trial.ts                   试算编排 runTrial
    review.ts                  复盘统计
  data/
    schema.ts                  持久化记录类型
    db.ts                      Dexie 数据库
    repo.ts                    Repository 接口 + Dexie 实现 + 注入
    foods.ts                   内置食物 + 组餐
    backup.ts                  导出/导入/持久化/提醒
  assets/foods.json            内置食物库
  stores/profile.ts | records.ts | trial.ts
  components/                  TrendPicker, FoodPicker, BgChart, InsulinChart, AdviceCard, WarningList, Banners
  pages/                       SetupWizard, TrialPage, RecordsPage, ReviewPage, SettingsPage
  router.ts, App.vue, main.ts
tests/                         与 src 同构；tests/setup.ts 引入 fake-indexeddb
```

---

### Task 1: 项目脚手架

**Files:**
- Create: `package.json`, `vite.config.ts`, `tsconfig*.json`, `index.html`, `src/main.ts`, `src/App.vue`, `tests/setup.ts`, `tests/smoke.test.ts`, `.gitignore`

**Interfaces:**
- Produces: `npm test`（`vitest run`）、`npm run build`（`vue-tsc -b && vite build`）；测试默认 node 环境，UI 测试文件首行写 `// @vitest-environment happy-dom`。

- [ ] **Step 1: 初始化 git 并在临时目录生成 Vite 模板，再搬到根目录（根目录已有 `docs/`，不能用覆盖模式）**

```bash
git init
npm create vite@latest app-tmp -- --template vue-ts
rsync -a app-tmp/ ./ && rm -rf app-tmp
npm i vue-router pinia vant echarts vue-echarts dexie
npm i -D vitest @vue/test-utils happy-dom fake-indexeddb vite-plugin-pwa
```

- [ ] **Step 2: 配置 `vite.config.ts`**：`base: './'`；`test: { environment: 'node', setupFiles: ['tests/setup.ts'], include: ['tests/**/*.test.ts'] }`；`package.json` 加 `"test": "vitest run"`。`.gitignore` 含 `node_modules`、`dist`。`tests/setup.ts` 只有 `import 'fake-indexeddb/auto'`。

- [ ] **Step 3: 写冒烟测试 `tests/smoke.test.ts`**

```ts
it('fake-indexeddb is installed', () => {
  expect(typeof indexedDB.open).toBe('function')
})
```

- [ ] **Step 4: 运行** `npm test` → PASS；`npm run build` → 成功生成 `dist/`

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "chore: scaffold vite vue-ts project with vitest"
```

---

### Task 2: 引擎类型、时间工具、胰岛素目录与作用曲线

**Files:**
- Create: `src/engine/types.ts`, `src/engine/time.ts`, `src/engine/insulins.ts`, `src/engine/insulinCurve.ts`
- Test: `tests/engine/time.test.ts`, `tests/engine/insulinCurve.test.ts`

**Interfaces:**
- Produces（`types.ts`，后续所有任务共用）:

```ts
export type EpochMs = number
export type InsulinId = 'aspart' | 'lispro' | 'glulisine' | 'fasterAspart' | 'regular'
  | 'nph' | 'detemir' | 'glargineU100' | 'glargineU300' | 'degludec'
export type CurveModel =
  | { type: 'exponential'; tp: number; td: number }
  | { type: 'trapezoid'; r: number; p: number; e: number }
export interface InsulinDef {
  id: InsulinId; name: string; brands: string
  role: 'bolus' | 'basal'; family: 'rapid' | 'regular' | 'intermediate' | 'long'
  model: CurveModel
}
export type InsulinCatalog = Record<InsulinId, InsulinDef>
export interface DoseEvent { time: EpochMs; insulinId: InsulinId; units: number }
export interface MealEvent { time: EpochMs; carbs: number; absorptionMin: number }
export type Trend = 'upFast' | 'up' | 'flat' | 'down' | 'downFast'
export interface Params { icr: number; isf: number }
export interface Targets { target: number; bandLow: number; bandHigh: number; hypo: number; safeLow: number; high: number }
export interface BasalHabit { insulinId: InsulinId; times: string[]; unitsPerDose: number }
export interface BolusHabit { breakfast: number; lunch: number; dinner: number }
export interface PredictionPoint { t: EpochMs; bg: number }
export interface Prediction { points: PredictionPoint[]; min: PredictionPoint; max: PredictionPoint; eventual: number; horizonMin: number }
export interface FoodPortion { name: string; unit: string; carbsPerPortion: number }
```

- Produces（`time.ts`）: `localTimeOn(dayRef: EpochMs, hhmm: string): EpochMs`（dayRef 所在本地日期的 hh:mm）、`formatHHmm(t: EpochMs): string`、`localDateKey(t: EpochMs): string`（`YYYY-MM-DD`）、`groupByLocalDay<T extends { time: EpochMs }>(items: T[]): { date: string; items: T[] }[]`（日期倒序，组内时间倒序）
- Produces（`insulins.ts`）: `INSULINS: InsulinCatalog`，数值照抄 §8.1 表（名称如 `门冬胰岛素`、brands 如 `诺和锐`；门冬/赖脯/谷赖/超速效门冬 role bolus family rapid；常规 R role bolus family regular；NPH/地特 role basal family intermediate；甘精 U100/U300、德谷 role basal family long，梯形参数用 §8.1 修正后的值）
- Produces（`insulinCurve.ts`）:
  - `activity(model: CurveModel, tMin: number): number` — 单位 1/分钟，t<0 或 t≥结束时为 0
  - `iobFraction(model: CurveModel, tMin: number): number` — t≤0 为 1，t≥结束为 0；梯形用分段闭式
  - `durationMin(model: CurveModel): number`
  - `validateCurve(model: CurveModel): string | null`
  - `resolveCatalog(overrides?: Partial<Record<InsulinId, CurveModel>>): InsulinCatalog`
  - `bolusIob(doses: DoseEvent[], catalog: InsulinCatalog, now: EpochMs): number`
  - `activitySeries(doses: DoseEvent[], catalog: InsulinCatalog, from: EpochMs, to: EpochMs, stepMin: number): { t: EpochMs; basalUph: number; bolusUph: number }[]`

- [ ] **Step 1: 写失败测试**

```ts
// tests/engine/time.test.ts
const at = (d: number, h: number, m = 0) => new Date(2026, 11, 1 + d, h, m).getTime()
it('localTimeOn / formatHHmm', () => {
  expect(localTimeOn(at(0, 15, 20), '08:00')).toBe(at(0, 8))
  expect(formatHHmm(at(0, 13, 35))).toBe('13:35')
})
it('groupByLocalDay splits at local midnight', () => {
  const g = groupByLocalDay([{ time: at(0, 23, 30) }, { time: at(1, 0, 10) }])
  expect(g.map(x => x.date)).toEqual(['2026-12-02', '2026-12-01'])
})
```

```ts
// tests/engine/insulinCurve.test.ts
const integrate = (f: (t: number) => number, a: number, b: number, h = 0.1) => {
  let s = 0; for (let t = a; t < b; t += h) s += f(t + h / 2) * h; return s
}
for (const ins of Object.values(INSULINS)) {
  it(`${ins.id}: area 1, IOB 1→0 non-increasing and consistent, valid`, () => {
    const m = ins.model, end = durationMin(m)
    expect(integrate(t => activity(m, t), 0, end)).toBeCloseTo(1, 3)
    expect(iobFraction(m, 0)).toBe(1)
    expect(iobFraction(m, end)).toBeCloseTo(0, 6)
    for (let t = 5; t <= end; t += 5) expect(iobFraction(m, t)).toBeLessThanOrEqual(iobFraction(m, t - 5) + 1e-12)
    for (const t of [60, 120, 240]) expect(1 - iobFraction(m, t)).toBeCloseTo(integrate(x => activity(m, x), 0, t), 3)
    expect(validateCurve(m)).toBeNull()
  })
}
it('aspart reference values', () => {
  const m = INSULINS.aspart.model
  expect(iobFraction(m, 60)).toBeCloseTo(0.7640, 4)
  expect(iobFraction(m, 120)).toBeCloseTo(0.4106, 4)
  expect(activity(m, 75)).toBeGreaterThan(activity(m, 70))
  expect(activity(m, 75)).toBeGreaterThan(activity(m, 80))
})
it.each(['glargineU100', 'glargineU300', 'degludec'] as const)('%s daily doses sum to a flat steady state', id => {
  const m = INSULINS[id].model
  for (let t = 0; t < 1440; t += 5) {
    let s = 0; for (let k = 0; k < 5; k++) s += activity(m, t + k * 1440)
    expect(s).toBeCloseTo(1 / 1440, 9)
  }
})
it('validateCurve rejects bad shapes', () => {
  expect(validateCurve({ type: 'trapezoid', r: 180, p: 1080, e: 1260 })).not.toBeNull() // p ≠ 1440
  expect(validateCurve({ type: 'trapezoid', r: 180, p: 1440, e: 1700 })).not.toBeNull() // e−p ≠ r
  expect(validateCurve({ type: 'exponential', tp: 160, td: 300 })).not.toBeNull()       // tp ≥ td/2
})
it('resolveCatalog applies overrides', () => {
  const c = resolveCatalog({ aspart: { type: 'exponential', tp: 70, td: 300 } })
  expect(c.aspart.model).toEqual({ type: 'exponential', tp: 70, td: 300 })
  expect(c.lispro).toEqual(INSULINS.lispro)
})
it('bolusIob counts only bolus insulins', () => {
  const now = 10_000_000
  const iob = bolusIob([
    { time: now - 120 * 60000, insulinId: 'aspart', units: 4 },
    { time: now - 60 * 60000, insulinId: 'glargineU300', units: 20 },
  ], INSULINS, now)
  expect(iob).toBeCloseTo(4 * 0.4106, 3)
})
it('activitySeries reports U/h split by role', () => {
  const t0 = 10_000_000
  const s = activitySeries([{ time: t0, insulinId: 'aspart', units: 6 }], INSULINS, t0, t0 + 300 * 60000, 75)
  expect(s[1].bolusUph).toBeCloseTo(6 * activity(INSULINS.aspart.model, 75) * 60, 9)
  expect(s[1].basalUph).toBe(0)
})
```

- [ ] **Step 2: 运行** `npx vitest run tests/engine` → FAIL（模块不存在）

- [ ] **Step 3: 实现上述文件**。指数模型按 §8.1 公式。梯形：高度 h = 1/p（在 e − p = r 的约束下，面积 = h·p）。`iobFraction` 梯形分段：上升段 1 − h·t²/(2r)；平台段 1 − h·(r/2 + (t − r))；下降段 h·(e − t)²/(2r)。`validateCurve`：梯形要求 `p === 1440 && e - p === r && 0 < r && r <= p`；指数要求 `0 < tp && tp < td / 2`；返回中文错误信息。

- [ ] **Step 4: 运行** `npx vitest run tests/engine` → PASS

- [ ] **Step 5: Commit** `git commit -am "feat(engine): insulin catalog and action curves"`（新文件先 `git add src tests`）

---

### Task 3: 碳水吸收与 CGM 趋势

**Files:**
- Create: `src/engine/carbs.ts`, `src/engine/momentum.ts`
- Test: `tests/engine/carbs.test.ts`, `tests/engine/momentum.test.ts`

**Interfaces:**
- Produces: `ABSORPTION = { fast: 120, medium: 180, slow: 270 } as const`；`absorbedFraction(tMin: number, T: number): number`；`mealAbsorptionMin(items: { carbs: number; absorptionMin: number }[]): number`（按碳水加权；碳水总和为 0 时返回 180）
- Produces: `TREND_RATE: Record<Trend, number>`（upFast 0.15, up 0.08, flat 0, down −0.08, downFast −0.15）；`momentumEffect(trend: Trend, minutesAhead: number): number` = r·(m − m²/60)（m≤30），之后恒为 r·15

- [ ] **Step 1: 写失败测试**

```ts
it('absorbedFraction is the triangle-rate S curve', () => {
  expect(absorbedFraction(-5, 180)).toBe(0)
  expect(absorbedFraction(45, 180)).toBeCloseTo(0.125, 9)
  expect(absorbedFraction(90, 180)).toBeCloseTo(0.5, 9)
  expect(absorbedFraction(135, 180)).toBeCloseTo(0.875, 9)
  expect(absorbedFraction(200, 180)).toBe(1)
})
it('mealAbsorptionMin weights by carbs', () => {
  expect(mealAbsorptionMin([{ carbs: 40, absorptionMin: 180 }, { carbs: 20, absorptionMin: 120 }])).toBe(160)
  expect(mealAbsorptionMin([])).toBe(180)
})
it('momentumEffect decays over 30 minutes', () => {
  expect(momentumEffect('downFast', 10)).toBeCloseTo(-1.25, 9)
  expect(momentumEffect('downFast', 30)).toBeCloseTo(-2.25, 9)
  expect(momentumEffect('downFast', 120)).toBeCloseTo(-2.25, 9)
  expect(momentumEffect('up', 30)).toBeCloseTo(1.2, 9)
  expect(momentumEffect('flat', 60)).toBe(0)
})
```

- [ ] **Step 2: 运行** `npx vitest run tests/engine/carbs.test.ts tests/engine/momentum.test.ts` → FAIL
- [ ] **Step 3: 实现**（公式见 §8.2、§8.3）
- [ ] **Step 4: 运行同上** → PASS
- [ ] **Step 5: Commit** `feat(engine): carb absorption and CGM momentum`

---

### Task 4: 系数估算、目标值、按时段预填剂量

**Files:**
- Create: `src/engine/params.ts`
- Test: `tests/engine/params.test.ts`

**Interfaces:**
- Produces:
  - `interface ParamEstimate { tdd: number; icr: number; isf: number; csf: number; rule: '500/100' | '450/83' }`
  - `estimateParams(input: { bolusHabit: BolusHabit; basalHabit: BasalHabit; weightKg?: number; bolusFamily: 'rapid' | 'regular' }): ParamEstimate | null` — TDD = 长效每日总量（unitsPerDose × times.length）+ 三餐短效之和；为 0 时用 0.55 × 体重；都没有则返回 null。tdd、icr、isf 都保留 1 位小数（避免 0.55 × 60 的浮点误差）；csf = isf / icr（不取整）。
  - `DEFAULT_TARGETS: Targets`（见 Global Constraints）
  - `effectiveTargets(t: Targets, calibrationMode: boolean): Targets`
  - `habitDoseFor(now: EpochMs, habit: BolusHabit): number` — 本地 04:00–10:59 早餐，11:00–15:59 午餐，16:00–21:59 晚餐，其他时间 0

- [ ] **Step 1: 写失败测试**

```ts
const basal = { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 } as const
it('500/100 rule for rapid insulin', () => {
  expect(estimateParams({ bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, basalHabit: basal, bolusFamily: 'rapid' }))
    .toEqual({ tdd: 40, icr: 12.5, isf: 2.5, csf: 0.2, rule: '500/100' })
})
it('450/83 rule for regular insulin', () => {
  const e = estimateParams({ bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, basalHabit: basal, bolusFamily: 'regular' })!
  expect([e.icr, e.isf, e.rule]).toEqual([11.3, 2.1, '450/83'])
})
it('weight fallback and null', () => {
  const none = { breakfast: 0, lunch: 0, dinner: 0 }
  const zeroBasal = { ...basal, unitsPerDose: 0 }
  const e = estimateParams({ bolusHabit: none, basalHabit: zeroBasal, weightKg: 60, bolusFamily: 'rapid' })!
  expect([e.tdd, e.icr, e.isf]).toEqual([33, 15.2, 3.0])
  expect(estimateParams({ bolusHabit: none, basalHabit: zeroBasal, bolusFamily: 'rapid' })).toBeNull()
})
it('calibration targets', () => {
  expect(effectiveTargets(DEFAULT_TARGETS, true)).toEqual({ target: 7.0, bandLow: 6.0, bandHigh: 8.5, hypo: 3.9, safeLow: 4.4, high: 10.0 })
  expect(effectiveTargets(DEFAULT_TARGETS, false)).toEqual(DEFAULT_TARGETS)
})
it('habitDoseFor by local time of day', () => {
  const h = { breakfast: 6, lunch: 7, dinner: 8 }
  const at = (hh: number, mm = 0) => new Date(2026, 11, 1, hh, mm).getTime()
  expect([at(7, 30), at(12), at(18), at(23)].map(t => habitDoseFor(t, h))).toEqual([6, 7, 8, 0])
})
```

注意：`effectiveTargets` 的浮点加法要对结果做 1 位小数取整，否则 7.8 + 0.7 会不等于 8.5。

- [ ] **Step 2: 运行** `npx vitest run tests/engine/params.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS
- [ ] **Step 5: Commit** `feat(engine): parameter estimation and targets`

---

### Task 5: 长效偏差、虚拟历史、漏记检查

**Files:**
- Create: `src/engine/basal.ts`
- Test: `tests/engine/basal.test.ts`

**Interfaces:**
- Consumes: `activity`, `iobFraction`（Task 2）、`localTimeOn`
- Produces:
  - `withVirtualBasal(recorded: DoseEvent[], habit: BasalHabit, setupAt: EpochMs): DoseEvent[]` — coverBefore = min（最早的已记录长效时间, setupAt）；在 [coverBefore − 72h, coverBefore) 区间内，按习惯时间生成虚拟剂量；返回 已记录 + 虚拟，按时间升序
  - `basalDeviationEffect(doses: DoseEvent[], habit: BasalHabit, catalog: InsulinCatalog, isf: number, from: EpochMs, to: EpochMs): number` — = −isf × Σ units × [iob(from − tᵢ) − iob(to − tᵢ)] + isf × A_ss × (to − from)/60000，其中 A_ss = unitsPerDose × times.length / 1440
  - `basalReminderDue(habit: BasalHabit, recordedBasal: DoseEvent[], now: EpochMs): string | null` — 返回已到期（now ≥ 习惯时间 + 120 分钟）且在 [习惯时间 − 4h, now] 内没有长效记录的那个习惯时间 `'HH:mm'`；否则 null

- [ ] **Step 1: 写失败测试**

```ts
const at = (d: number, h: number, m = 0) => new Date(2026, 11, 10 + d, h, m).getTime()
const habit = { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 } as const
const dose = (t: number) => ({ time: t, insulinId: 'glargineU300' as const, units: 20 })

it('virtual history fills the 72h before setup', () => {
  expect(withVirtualBasal([], habit, at(0, 12)).map(d => d.time)).toEqual([at(-2, 8), at(-1, 8), at(0, 8)])
})
it('virtual history stops at the earliest recorded dose', () => {
  expect(withVirtualBasal([dose(at(-1, 8))], habit, at(0, 12)).map(d => d.time))
    .toEqual([at(-4, 8), at(-3, 8), at(-2, 8), at(-1, 8)])
})
it('on-time daily basal has ~zero effect', () => {
  const doses = [-4, -3, -2, -1, 0].map(d => dose(at(d, 8)))
  const now = at(0, 14)
  expect(Math.abs(basalDeviationEffect(doses, habit, INSULINS, 2.5, now, now + 360 * 60000))).toBeLessThan(0.2)
})
it('missed dose today raises glucose by isf × A_ss × minutes', () => {
  const doses = [-4, -3, -2, -1].map(d => dose(at(d, 8)))
  const now = at(0, 14)
  expect(basalDeviationEffect(doses, habit, INSULINS, 2.5, now, now + 360 * 60000)).toBeCloseTo(12.5, 2)
})
it('basalReminderDue', () => {
  expect(basalReminderDue(habit, [], at(0, 9, 59))).toBeNull()
  expect(basalReminderDue(habit, [], at(0, 10))).toBe('08:00')
  expect(basalReminderDue(habit, [dose(at(0, 7, 30))], at(0, 10))).toBeNull()
  expect(basalReminderDue(habit, [dose(at(-1, 8))], at(0, 10))).toBe('08:00')
})
```

- [ ] **Step 2: 运行** `npx vitest run tests/engine/basal.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS
- [ ] **Step 5: Commit** `feat(engine): basal deviation model`

---

### Task 6: 预测血糖曲线

**Files:**
- Create: `src/engine/predict.ts`
- Test: `tests/engine/predict.test.ts`

**Interfaces:**
- Consumes: Task 2、3、5
- Produces:

```ts
export interface PredictInput {
  now: EpochMs; bg: number; trend: Trend; params: Params; catalog: InsulinCatalog
  doses: DoseEvent[]          // 只计入 role === 'bolus' 的剂量（含计划中的这一针）
  meals: MealEvent[]          // 含计划中的这一餐
  basal?: { habit: BasalHabit; doses: DoseEvent[] }  // 已含虚拟历史；缺省时长效项为 0
}
export function predict(input: PredictInput): Prediction
```

- 公式按 §8.5。horizonMin = max(300, 各短效 tᵢ + 作用时长 − now, 各餐 tⱼ + T − now)，向上取整到 5；输出点从 now 到 max(horizonMin, display)，其中 display = 有剩余作用的 regular 剂量时 480，否则 360；eventual = horizonMin 处的值；min/max 取全部点。

- [ ] **Step 1: 写失败测试**（`NOW = new Date(2026, 11, 10, 12).getTime()`，`P = { icr: 10, isf: 2.5 }`，`base = { now: NOW, bg: 7, trend: 'flat', params: P, catalog: INSULINS, doses: [], meals: [] }`，`MIN = 60000`）

```ts
it('nothing happening → flat 7.0', () => {
  const p = predict(base)
  expect(p.points).toHaveLength(73); expect(p.horizonMin).toBe(300)
  p.points.forEach(x => expect(x.bg).toBeCloseTo(7, 9))
})
it('50 g medium meal now', () => {
  const p = predict({ ...base, meals: [{ time: NOW, carbs: 50, absorptionMin: 180 }] })
  expect(p.eventual).toBeCloseTo(19.5, 6)
  expect(p.points.find(x => x.t === NOW + 90 * MIN)!.bg).toBeCloseTo(13.25, 6)
})
it('2 U aspart now', () => {
  expect(predict({ ...base, doses: [{ time: NOW, insulinId: 'aspart', units: 2 }] }).eventual).toBeCloseTo(2.0, 6)
})
it('past dose only contributes its remaining insulin', () => {
  const p = predict({ ...base, doses: [{ time: NOW - 120 * MIN, insulinId: 'aspart', units: 4 }] })
  expect(p.eventual).toBeCloseTo(7 - 2.5 * 4 * iobFraction(INSULINS.aspart.model, 120), 6)
  expect(p.horizonMin).toBe(300)
})
it('regular insulin extends horizon and display', () => {
  const p = predict({ ...base, doses: [{ time: NOW, insulinId: 'regular', units: 2 }] })
  expect(p.horizonMin).toBe(420); expect(p.points).toHaveLength(97)
})
it('slow meal at +60 extends horizon to 330', () => {
  expect(predict({ ...base, meals: [{ time: NOW + 60 * MIN, carbs: 30, absorptionMin: 270 }] }).horizonMin).toBe(330)
})
it('momentum', () => {
  const p = predict({ ...base, trend: 'downFast' })
  expect(p.points.find(x => x.t === NOW + 30 * MIN)!.bg).toBeCloseTo(4.75, 6)
  expect(p.eventual).toBeCloseTo(4.75, 6)
})
it('missed basal shows up in the prediction', () => {
  const habit = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 }
  const doses = [-4, -3, -2, -1].map(d => ({ time: new Date(2026, 11, 10 + d, 8).getTime(), insulinId: 'glargineU300' as const, units: 20 }))
  const p = predict({ ...base, basal: { habit, doses } })
  expect(p.eventual).toBeCloseTo(7 + basalDeviationEffect(doses, habit, INSULINS, 2.5, NOW, NOW + 300 * MIN), 6)
})
```

- [ ] **Step 2: 运行** `npx vitest run tests/engine/predict.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS
- [ ] **Step 5: Commit** `feat(engine): glucose prediction`

---

### Task 7: 输入校验与安全规则

**Files:**
- Create: `src/engine/safety.ts`
- Test: `tests/engine/safety.test.ts`

**Interfaces:**
- Produces:

```ts
export type WarningCode = 'LOW_NOW' | 'LOW_FALLING' | 'PRED_HYPO' | 'PRED_LOW' | 'STACKING' | 'OVER_MAX'
export interface Warning { code: WarningCode; level: 'block' | 'red' | 'yellow' | 'confirm'; message: string }
export function validateInputs(i: { bg?: number; carbs?: number; units?: number }): string[]
export function assessSafety(a: { bg: number; trend: Trend; prediction?: Prediction; iob: number;
  plannedUnits: number; maxBolus: number; targets: Targets }): Warning[]
```

- 文案（逐字）：LOW_NOW `当前低血糖：先吃 15 克快糖，15 分钟后复测`（level block，出现时只返回这一条）；LOW_FALLING `血糖偏低且在下降，请优先补糖`（bg < safeLow 且趋势 down/downFast，red）；PRED_HYPO `预计 HH:mm 降到 X.X`（min < hypo，red）；PRED_LOW `预计 HH:mm 降到 X.X，接近低血糖`（hypo ≤ min < safeLow，yellow）；STACKING `上一针还有 X.X 单位没起完作用`（iob > 1，yellow）；OVER_MAX `剂量超过单次上限 N 单位，请再确认`（plannedUnits > maxBolus，confirm）。
- 校验文案：`血糖应在 1.1–33.3 之间`、`碳水应在 0–300 克之间`、`剂量应在 0–50 单位之间`。

- [ ] **Step 1: 写失败测试**

```ts
const T = DEFAULT_TARGETS
const pred = (minBg: number, at: number): Prediction =>
  ({ points: [], min: { t: at, bg: minBg }, max: { t: at, bg: 8 }, eventual: 6, horizonMin: 300 })
const t1335 = new Date(2026, 11, 10, 13, 35).getTime()
const base = { trend: 'flat' as const, iob: 0, plannedUnits: 0, maxBolus: 15, targets: T }

it('validateInputs', () => {
  expect(validateInputs({ bg: 0.9 })).toEqual(['血糖应在 1.1–33.3 之间'])
  expect(validateInputs({ carbs: 301, units: 51 })).toEqual(['碳水应在 0–300 克之间', '剂量应在 0–50 单位之间'])
  expect(validateInputs({ bg: 7, carbs: 60, units: 6 })).toEqual([])
})
it('LOW_NOW blocks and suppresses everything else', () => {
  expect(assessSafety({ ...base, bg: 3.8, iob: 3 }).map(w => [w.code, w.level])).toEqual([['LOW_NOW', 'block']])
})
it('LOW_FALLING only when falling', () => {
  expect(assessSafety({ ...base, bg: 4.3, trend: 'down' }).map(w => w.code)).toContain('LOW_FALLING')
  expect(assessSafety({ ...base, bg: 4.3 }).map(w => w.code)).not.toContain('LOW_FALLING')
})
it('predicted lows', () => {
  expect(assessSafety({ ...base, bg: 7, prediction: pred(3.5, t1335) })).toContainEqual({ code: 'PRED_HYPO', level: 'red', message: '预计 13:35 降到 3.5' })
  const w = assessSafety({ ...base, bg: 7, prediction: pred(4.2, t1335) }).map(x => x.code)
  expect(w).toContain('PRED_LOW'); expect(w).not.toContain('PRED_HYPO')
})
it('stacking and over-max', () => {
  expect(assessSafety({ ...base, bg: 7, iob: 1.2 })).toContainEqual({ code: 'STACKING', level: 'yellow', message: '上一针还有 1.2 单位没起完作用' })
  expect(assessSafety({ ...base, bg: 7, iob: 1.0 }).map(w => w.code)).not.toContain('STACKING')
  expect(assessSafety({ ...base, bg: 7, plannedUnits: 16 }).find(w => w.code === 'OVER_MAX')!.level).toBe('confirm')
})
```

- [ ] **Step 2: 运行** `npx vitest run tests/engine/safety.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS
- [ ] **Step 5: Commit** `feat(engine): input validation and safety rules`

---

### Task 8: 建议（碳水 / 剂量）与份量文案

**Files:**
- Create: `src/engine/advise.ts`, `src/engine/portions.ts`
- Test: `tests/engine/advise.test.ts`, `tests/engine/portions.test.ts`

**Interfaces:**
- Consumes: `predict`, `PredictInput`（Task 6）
- Produces:

```ts
export type CarbFlag = 'safetyRaisedLow' | 'safetyOverBand' | 'peakHigh' | 'noCarbsNeeded' | 'doseLarge'
export type CarbAdvice = { kind: 'range'; low: number; high: number; flags: CarbFlag[] }
  | { kind: 'none'; reason: 'timingMismatch' | 'cannotAvoidHypo' }
export type DoseAdvice = { kind: 'range'; low: number; high: number; flags: ('safetyLowered' | 'overMax')[] }
  | { kind: 'none'; reason: 'hypoEvenAtZero' }
// base 不含计划中的这一针/这一餐
export function adviseCarbs(base: PredictInput, plannedDose: DoseEvent,
  meal: { time: EpochMs; absorptionMin: number }, targets: Targets): CarbAdvice
export function adviseDose(base: PredictInput, meal: MealEvent,
  dose: { time: EpochMs; insulinId: InsulinId }, targets: Targets, penStep: number, maxBolus: number): DoseAdvice
export function portionText(carbs: number, staples: FoodPortion[]): string   // portions.ts
```

- `adviseCarbs` 算法（§8.6A + 安全优先原则，含写计划时补充的"时机问题"规则）：
  1. ev0 = 加入 plannedDose 和 0 克的这一餐后，预测的 eventual；csf = isf / icr。
  2. low = max(0, ceil5((bandLow − ev0)/csf))，high = floor5((bandHigh − ev0)/csf)。若 high ≤ 0：返回 `{range, 0, 0, ['noCarbsNeeded']}`。
  3. 从 low 开始每次 +5 克，直到预测 min ≥ safeLow；超过 300 克仍不满足则返回 `{none, 'cannotAvoidHypo'}`；如果上调过，加 `safetyRaisedLow`。
  4. 若 low > high：当 low 处的 eventual > targets.high 时返回 `{none, 'timingMismatch'}`；否则 high = low，加 `safetyOverBand`。
  5. high 处的预测 max > targets.high 时加 `peakHigh`；low > 150 时加 `doseLarge`。
- `adviseDose`：ev0 = 不打计划剂量时的 eventual；low = max(0, floorStep((ev0 − bandHigh)/isf))，high = max(0, floorStep((ev0 − bandLow)/isf))；high 处预测 min < safeLow 时按笔刻度逐级下调（加 `safetyLowered`），low = min(low, high)；剂量为 0 时仍不满足则返回 `{none, 'hypoEvenAtZero'}`；high > maxBolus 时加 `overMax`。
- `portionText`：每个主食的份量 = 四舍五入到 0.5（碳水 / 每份碳水）；为 0 的略去；格式 `≈ 1.5 碗米饭 / 1 个馒头`（整数不带 `.0`）；全部为 0 时返回 `''`。

- [ ] **Step 1: 写失败测试**（数值已用参考实现算过；`NOW`、`P`、`INSULINS` 同 Task 6，`base(bg, trend = 'flat')` 构造不含事件的 PredictInput，`asp = (u: number) => ({ time: NOW, insulinId: 'aspart' as const, units: u })`）

```ts
const T = DEFAULT_TARGETS
it('typical meal: 7.0, 6 U, medium meal', () => {
  expect(adviseCarbs(base(7), asp(6), { time: NOW, absorptionMin: 180 }, T)).toEqual({ kind: 'range', low: 55, high: 60, flags: ['peakHigh'] })
})
it('calibration targets shift the range up', () => {
  expect(adviseCarbs(base(7), asp(6), { time: NOW, absorptionMin: 180 }, effectiveTargets(T, true)))
    .toEqual({ kind: 'range', low: 60, high: 65, flags: ['peakHigh'] })
})
it('safety beats the band (ends ≤ 10)', () => {
  expect(adviseCarbs(base(5.5), asp(3), { time: NOW, absorptionMin: 270 }, T))
    .toEqual({ kind: 'range', low: 40, high: 40, flags: ['safetyRaisedLow', 'safetyOverBand'] })
})
it('slow meal + rapid insulin → timing problem, not a carb amount', () => {
  expect(adviseCarbs(base(5), asp(5), { time: NOW, absorptionMin: 270 }, T)).toEqual({ kind: 'none', reason: 'timingMismatch' })
})
it('dose too small to need food', () => {
  expect(adviseCarbs(base(15), asp(1), { time: NOW, absorptionMin: 180 }, T)).toEqual({ kind: 'range', low: 0, high: 0, flags: ['noCarbsNeeded'] })
})
it('large dose', () => {
  const a = adviseCarbs(base(7), asp(20), { time: NOW, absorptionMin: 180 }, T)
  expect(a).toMatchObject({ kind: 'range', low: 195, high: 200 })
  expect((a as any).flags).toEqual(expect.arrayContaining(['doseLarge', 'peakHigh']))
})
it('dose advice for a 60 g medium meal at 9.0', () => {
  const meal = { time: NOW, carbs: 60, absorptionMin: 180 }
  expect(adviseDose(base(9), meal, { time: NOW, insulinId: 'aspart' }, T, 1, 15)).toEqual({ kind: 'range', low: 6, high: 7, flags: [] })
  expect(adviseDose(base(9), meal, { time: NOW, insulinId: 'aspart' }, T, 1, 6)).toEqual({ kind: 'range', low: 6, high: 7, flags: ['overMax'] })
})
it('dose advice lowered for a slow meal', () => {
  expect(adviseDose(base(6), { time: NOW, carbs: 50, absorptionMin: 270 }, { time: NOW, insulinId: 'aspart' }, T, 1, 15))
    .toEqual({ kind: 'range', low: 4, high: 4, flags: ['safetyLowered'] })
})
it('no dose when already falling low', () => {
  expect(adviseDose(base(4.5, 'downFast'), { time: NOW, carbs: 10, absorptionMin: 270 }, { time: NOW, insulinId: 'aspart' }, T, 1, 15))
    .toEqual({ kind: 'none', reason: 'hypoEvenAtZero' })
})
```

```ts
// tests/engine/portions.test.ts
const staples = [{ name: '米饭', unit: '碗', carbsPerPortion: 50 }, { name: '馒头', unit: '个', carbsPerPortion: 50 }]
it('portionText', () => {
  expect(portionText(75, staples)).toBe('≈ 1.5 碗米饭 / 1.5 个馒头')
  expect(portionText(50, staples)).toBe('≈ 1 碗米饭 / 1 个馒头')
  expect(portionText(10, staples)).toBe('')
})
```

- [ ] **Step 2: 运行** `npx vitest run tests/engine/advise.test.ts tests/engine/portions.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS
- [ ] **Step 5: Commit** `feat(engine): carb and dose advice`

---

### Task 9: 试算编排 runTrial

**Files:**
- Create: `src/engine/trial.ts`
- Test: `tests/engine/trial.test.ts`

**Interfaces:**
- Consumes: Task 2–8
- Produces:

```ts
export interface TrialForm {
  bg?: number; trend: Trend; insulinId: InsulinId; units: number
  mealOffsetMin: 0 | 15 | 30; carbs?: number; absorptionMin: number
}
export interface TrialContext {
  now: EpochMs; params: Params; catalog: InsulinCatalog; targets: Targets   // targets 已经过 effectiveTargets
  basalHabit: BasalHabit; setupAt: EpochMs; penStep: number; maxBolus: number
  history: { doses: DoseEvent[]; meals: MealEvent[] }                       // 仅已记录的，两种角色都有
}
export type TrialResult =
  | { status: 'needBg' }
  | { status: 'invalid'; errors: string[] }
  | { status: 'blocked'; warnings: Warning[] }
  | { status: 'ok'; prediction: Prediction; iob: number; warnings: Warning[]; basalDeviation: number
      insulinSeries: { t: EpochMs; basalUph: number; bolusUph: number }[]
      carbAdvice?: CarbAdvice; doseAdvice?: DoseAdvice }
export function runTrial(form: TrialForm, ctx: TrialContext): TrialResult
```

- 规则：bg 为 undefined 或 NaN → `needBg`；units 为 NaN 视为 0，carbs 为 NaN 视为 undefined；`validateInputs` 有错 → `invalid`；`LOW_NOW` → `blocked`。计划剂量（units > 0）时间 = now；计划餐时间 = now + mealOffsetMin。长效剂量经过 `withVirtualBasal` 后放进 `basal`；如果选的胰岛素是长效，计划剂量也加进 basal，此时不给碳水/剂量建议。短效时：units > 0 → `carbAdvice`；carbs > 0 → `doseAdvice`。iob 只算计划剂量以外的。insulinSeries 取 now − 12h 到 now + 12h、步长 15 分钟（含计划剂量和虚拟长效）。basalDeviation = 长效偏差在 [now, now + horizonMin] 上的影响。

- [ ] **Step 1: 写失败测试**。夹具：`form = { trend: 'flat', insulinId: 'aspart', units: 0, mealOffsetMin: 0, absorptionMin: 180 }`；`ctx = { now: NOW, params: { icr: 10, isf: 2.5 }, catalog: INSULINS, targets: DEFAULT_TARGETS, basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 }, setupAt: NOW - 3 * 86_400_000, penStep: 1, maxBolus: 15, history: { doses: [], meals: [] } }`

```ts
it('needBg for blank or half-typed glucose', () => {
  expect(runTrial({ ...form, bg: undefined }, ctx)).toEqual({ status: 'needBg' })
  expect(runTrial({ ...form, bg: NaN }, ctx)).toEqual({ status: 'needBg' })
})
it('NaN carbs/units never leak into the result', () => {
  const r = runTrial({ ...form, bg: 7, units: NaN, carbs: NaN }, ctx)
  expect(r.status).toBe('ok')
  if (r.status === 'ok') { r.prediction.points.forEach(p => expect(Number.isFinite(p.bg)).toBe(true)); expect(r.carbAdvice).toBeUndefined() }
})
it('invalid and blocked', () => {
  expect(runTrial({ ...form, bg: 40 }, ctx).status).toBe('invalid')
  expect(runTrial({ ...form, bg: 3.5 }, ctx).status).toBe('blocked')
})
it('bolus trial returns both advices', () => {
  const r = runTrial({ ...form, bg: 7, units: 6, carbs: 60 }, ctx)
  expect(r.status === 'ok' && r.carbAdvice && r.doseAdvice).toBeTruthy()
})
it('basal trial gives no advice', () => {
  const r = runTrial({ ...form, bg: 7, insulinId: 'glargineU300', units: 20 }, ctx)
  expect(r.status === 'ok' && r.carbAdvice === undefined && r.doseAdvice === undefined).toBe(true)
})
it('iob excludes the planned dose', () => {
  const r = runTrial({ ...form, bg: 7, units: 6 }, { ...ctx, history: { doses: [{ time: ctx.now - 120 * 60000, insulinId: 'aspart', units: 4 }], meals: [] } })
  expect(r.status === 'ok' && r.iob).toBeCloseTo(4 * 0.4106, 3)
})
```

- [ ] **Step 2: 运行** `npx vitest run tests/engine/trial.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行** `npx vitest run tests/engine` → 全部 PASS
- [ ] **Step 5: Commit** `feat(engine): trial orchestration`

---

### Task 10: 数据层（schema、Dexie、Repository）

**Files:**
- Create: `src/data/schema.ts`, `src/data/db.ts`, `src/data/repo.ts`, `tests/helpers.ts`
- Test: `tests/data/repo.test.ts`

**Interfaces:**
- Produces（`schema.ts`）:

```ts
export const SCHEMA_VERSION = 1
export interface Profile {
  id: 'me'; setupAt: EpochMs; disclaimerAcceptedAt: EpochMs
  bolusInsulinId: InsulinId; basalHabit: BasalHabit; bolusHabit: BolusHabit; weightKg?: number
  penStep: 1 | 0.5; maxBolus: number; targets: Targets; calibrationMode: boolean
  stapleFoodIds: string[]; reviewDelayMin: number; backupIntervalDays: number
  curveOverrides: Partial<Record<InsulinId, CurveModel>>; currentParamVersionId: string
}
export interface ParamVersion { id: string; createdAt: EpochMs; icr: number; isf: number; source: 'estimated' | 'manual' | 'calibrated' }
export interface DoseRecord extends DoseEvent { id: string; role: 'bolus' | 'basal'; source: 'trial' | 'manual'; note?: string }
export interface MealItem { foodId?: string; name: string; portions: number; carbs: number }
export interface MealRecord { id: string; time: EpochMs; items: MealItem[]; totalCarbs: number; absorptionMin: number; note?: string }
export interface BgReading { id: string; time: EpochMs; value: number; trend?: Trend; source: 'trial' | 'review' | 'manual' }
export interface TrialRecord {
  id: string; createdAt: EpochMs; form: TrialForm; paramVersionId: string; targets: Targets
  prediction: PredictionPoint[]; carbAdvice?: CarbAdvice; doseAdvice?: DoseAdvice; warnings: WarningCode[]
  doseId?: string; mealId?: string; bgId?: string
  review?: { dueAt: EpochMs; actualBg?: number; interfered?: boolean; filledAt?: EpochMs }
}
export interface Food extends FoodPortion { id: string; portionDesc: string; absorptionMin: 120 | 180 | 270; builtin: boolean; source?: string }
export interface Meta { key: 'meta'; schemaVersion: number; lastBackupAt?: EpochMs; basalReminderDismissedOn?: string }
export interface BackupData { profile?: Profile; paramVersions: ParamVersion[]; doses: DoseRecord[]; meals: MealRecord[]; bgReadings: BgReading[]; trials: TrialRecord[]; foods: Food[] }
```

- Produces（`repo.ts`）:

```ts
export interface Repository {
  getProfile(): Promise<Profile | undefined>; saveProfile(p: Profile): Promise<void>
  addParamVersion(v: Omit<ParamVersion, 'id'>): Promise<ParamVersion>
  getParamVersion(id: string): Promise<ParamVersion | undefined>; listParamVersions(): Promise<ParamVersion[]> // 新→旧
  saveDose(d: DoseRecord): Promise<void>; deleteDose(id: string): Promise<void>; listDoses(from: EpochMs, to: EpochMs): Promise<DoseRecord[]>
  saveMeal(m: MealRecord): Promise<void>; deleteMeal(id: string): Promise<void>; listMeals(from: EpochMs, to: EpochMs): Promise<MealRecord[]>
  saveBg(b: BgReading): Promise<void>; deleteBg(id: string): Promise<void>; listBg(from: EpochMs, to: EpochMs): Promise<BgReading[]>
  saveTrial(t: TrialRecord): Promise<void>; getTrial(id: string): Promise<TrialRecord | undefined>
  listTrials(): Promise<TrialRecord[]>; listDueReviews(now: EpochMs): Promise<TrialRecord[]> // dueAt ≤ now 且未填
  listCustomFoods(): Promise<Food[]>; saveFood(f: Food): Promise<void>; deleteFood(id: string): Promise<void>
  getMeta(): Promise<Meta>; saveMeta(m: Meta): Promise<void>      // 不存在时返回 { key:'meta', schemaVersion: 1 }
  exportAll(): Promise<BackupData>; importAll(d: BackupData, mode: 'replace' | 'merge'): Promise<void> // 单事务
  transaction<T>(fn: () => Promise<T>): Promise<T>                   // 覆盖所有表的 rw 事务
}
export class DexieRepository implements Repository { constructor(db: AppDB) }
export function setRepository(r: Repository): void
export function useRepository(): Repository
export const newId: () => string   // crypto.randomUUID()
```

- `db.ts`：`class AppDB extends Dexie { constructor(name = 'bg-trial') }`，表和索引：profile `id`、paramVersions `id, createdAt`、doses `id, time`、meals `id, time`、bgReadings `id, time`、trials `id, createdAt, review.dueAt`、foods `id`、meta `key`。

- [ ] **Step 1: 写测试辅助 `tests/helpers.ts`**（后续任务共用）：`freshRepo(): DexieRepository`（`new DexieRepository(new AppDB('t-' + crypto.randomUUID()))`）；`dose(id: string, time = 1000): DoseRecord`（aspart 4 单位，role bolus，source manual）；`emptyData: BackupData`（全部为空数组、无 profile）。

- [ ] **Step 2: 写失败测试**（每个测试用 `freshRepo()`）

```ts
it('lists doses in a time range, ascending', async () => { /* 3 doses, range covers 2 → 2 results ordered by time */ })
it('param versions newest first', async () => { /* add two → list[0] is the later one */ })
it('listDueReviews returns only due and unfilled', async () => { /* dueAt past+unfilled, past+filled, future → 1 */ })
it('importAll merge dedups by id; replace clears first', async () => {
  await repo.saveDose(dose('a')); await repo.saveDose(dose('b'))
  await repo.importAll({ ...emptyData, doses: [{ ...dose('b'), units: 9 }, dose('c')] }, 'merge')
  const merged = await repo.listDoses(0, Infinity)
  expect(merged.map(d => d.id).sort()).toEqual(['a', 'b', 'c']); expect(merged.find(d => d.id === 'b')!.units).toBe(9)
  await repo.importAll({ ...emptyData, doses: [dose('c')] }, 'replace')
  expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['c'])
})
it('importAll is atomic', async () => {
  await repo.saveDose(dose('a'))
  const bad = { ...emptyData, doses: [dose('b'), { id: 'c' } as any] }   // 第二条在 Dexie 层写入失败
  await expect(repo.importAll(bad, 'replace')).rejects.toThrow()
  expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['a'])
})
```

让 `importAll` 中的坏记录触发失败：写入前用 `isDoseRecord` 等类型守卫逐条检查，不通过就在事务里抛错。每条测试的断言写成具体值。

- [ ] **Step 3: 运行** `npx vitest run tests/data/repo.test.ts` → FAIL
- [ ] **Step 4: 实现**
- [ ] **Step 5: 运行同上** → PASS
- [ ] **Step 6: Commit** `feat(data): dexie repository`

---

### Task 11: 内置食物库

**Files:**
- Create: `src/assets/foods.json`, `src/data/foods.ts`
- Test: `tests/data/foods.test.ts`

**Interfaces:**
- Produces: `BUILTIN_FOODS: Food[]`；`mealFromItems(items: { food: Food; portions: number }[]): { items: MealItem[]; totalCarbs: number; absorptionMin: number }`（absorptionMin 用 `mealAbsorptionMin`，totalCarbs 保留 1 位小数）

- [ ] **Step 1: 整理数据**：30–50 种常见中式主食和食物（米饭、馒头、面条、粥、包子、饺子、花卷、油条、面包、燕麦、玉米、红薯、土豆、常见水果、牛奶、酸奶等）。每项必须给出 `id`（英文 kebab，米饭为 `rice`、馒头为 `mantou`）、`name`、`unit`（碗/个/片/杯…）、`portionDesc`（如 `1 碗，约 150 克熟重`）、`carbsPerPortion`、`absorptionMin`（按 §8.2 三档）、`builtin: true`、`source`（`中国食物成分表 第6版` 加条目名）。**数值要按《中国食物成分表》每 100 克碳水 × 份量克数计算，不得凭空编造**；查不到可靠来源的条目宁可不收。
- [ ] **Step 2: 写失败测试**

```ts
it('builtin food library is sane', () => {
  expect(BUILTIN_FOODS.length).toBeGreaterThanOrEqual(30)
  expect(new Set(BUILTIN_FOODS.map(f => f.id)).size).toBe(BUILTIN_FOODS.length)
  for (const f of BUILTIN_FOODS) {
    expect(f.carbsPerPortion).toBeGreaterThan(0); expect([120, 180, 270]).toContain(f.absorptionMin)
    expect(f.source).toMatch(/中国食物成分表/)
  }
  const rice = BUILTIN_FOODS.find(f => f.id === 'rice')!; expect(rice.carbsPerPortion).toBeGreaterThan(30); expect(rice.carbsPerPortion).toBeLessThan(50)
  expect(BUILTIN_FOODS.find(f => f.id === 'mantou')).toBeDefined()
})
it('mealFromItems', () => {
  const a = { id: 'a', name: 'A', unit: '碗', portionDesc: '', carbsPerPortion: 40, absorptionMin: 180, builtin: false } as const
  const b = { ...a, id: 'b', name: 'B', carbsPerPortion: 20, absorptionMin: 120 } as const
  expect(mealFromItems([{ food: a, portions: 1 }, { food: b, portions: 1 }])).toEqual({
    items: [{ foodId: 'a', name: 'A', portions: 1, carbs: 40 }, { foodId: 'b', name: 'B', portions: 1, carbs: 20 }],
    totalCarbs: 60, absorptionMin: 160 })
})
```

- [ ] **Step 3: 运行** `npx vitest run tests/data/foods.test.ts` → 先 FAIL，实现后 PASS
- [ ] **Step 4: Commit** `feat(data): builtin food library`

---

### Task 12: 备份导出/导入、持久化存储、备份提醒

**Files:**
- Create: `src/data/backup.ts`
- Test: `tests/data/backup.test.ts`

**Interfaces:**
- Consumes: `Repository.exportAll/importAll/getMeta/saveMeta`
- Produces:

```ts
export interface BackupFile { app: 'bg-trial'; schemaVersion: number; exportedAt: EpochMs; data: BackupData }
export class BackupError extends Error {}
export async function exportBackup(repo: Repository, now: EpochMs): Promise<BackupFile>   // 同时写 meta.lastBackupAt = now
export function parseBackup(text: string): BackupFile   // 文案：'不是有效的备份文件' / '备份来自更新版本的应用，请先升级'
export async function importBackup(repo: Repository, file: BackupFile, mode: 'replace' | 'merge'): Promise<void>
export function needsBackupReminder(lastBackupAt: EpochMs | undefined, setupAt: EpochMs, intervalDays: number, now: EpochMs): boolean
export async function downloadBackup(file: BackupFile): Promise<void>  // 优先 navigator.share({ files })，否则 <a download>；文件名 血糖试算备份-YYYYMMDD.json
export async function requestPersistentStorage(): Promise<boolean>     // navigator.storage?.persist?.() ?? false
```

- [ ] **Step 1: 写失败测试**

```ts
it('round-trips through JSON', async () => { /* seed → exportBackup → parseBackup(JSON.stringify) → import replace into fresh repo → exportAll deep-equals */ })
it('rejects garbage and newer schema without touching data', async () => {
  await repo.saveDose(dose('keep'))
  expect(() => parseBackup('{oops')).toThrow('不是有效的备份文件')
  expect(() => parseBackup(JSON.stringify({ app: 'other' }))).toThrow('不是有效的备份文件')
  expect(() => parseBackup(JSON.stringify({ app: 'bg-trial', schemaVersion: 2, exportedAt: 0, data: emptyData }))).toThrow('备份来自更新版本的应用，请先升级')
  expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['keep'])
})
it('records lastBackupAt', async () => { await exportBackup(repo, 123); expect((await repo.getMeta()).lastBackupAt).toBe(123) })
it('needsBackupReminder', () => {
  const day = 86_400_000
  expect(needsBackupReminder(undefined, 0, 7, 7 * day - 1)).toBe(false)
  expect(needsBackupReminder(undefined, 0, 7, 7 * day)).toBe(true)
  expect(needsBackupReminder(5 * day, 0, 7, 11 * day)).toBe(false)
})
```

- [ ] **Step 2: 运行** `npx vitest run tests/data/backup.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS
- [ ] **Step 5: Commit** `feat(data): backup export/import`

---

### Task 13: Stores、应用外壳、首次设置向导

**Files:**
- Create: `src/stores/profile.ts`, `src/stores/records.ts`, `src/router.ts`, `src/pages/SetupWizard.vue`
- Modify: `src/main.ts`（Pinia、Router、`app.use(Vant)`、`import 'vant/lib/index.css'`、`setRepository(new DexieRepository(new AppDB()))`）、`src/App.vue`（`<router-view>` + 底部 `van-tabbar`：试算 / 记录 / 复盘（徽标 = 待复盘数）/ 设置；设置向导页不显示 tabbar）
- Test: `tests/stores/profile.test.ts`, `tests/stores/records.test.ts`, `tests/pages/SetupWizard.test.ts`, `tests/router.test.ts`

**Interfaces:**
- Produces（`useProfileStore`）: state `{ profile?: Profile; params?: ParamVersion; customFoods: Food[]; loaded: boolean }`；getters `isSetup`、`catalog`（`resolveCatalog(profile.curveOverrides)`）、`targets`（`effectiveTargets(profile.targets, profile.calibrationMode)`）、`allFoods: Food[]`（`BUILTIN_FOODS` + customFoods）、`staples: Food[]`（按 `stapleFoodIds` 从 allFoods 取）；actions `load()`（同时加载 customFoods）、`reloadFoods()`、`completeSetup(input: SetupInput, now: EpochMs)`、`updateProfile(patch: Partial<Profile>)`、`setParams(icr: number, isf: number, source: ParamVersion['source'], now: EpochMs)`（新增版本并更新 currentParamVersionId，旧版本保留）

```ts
export interface SetupInput { bolusInsulinId: InsulinId; basalHabit: BasalHabit; bolusHabit: BolusHabit
  weightKg?: number; penStep: 1 | 0.5; icr?: number; isf?: number }  // icr/isf 都给 → source 'manual'，否则用估算值、source 'estimated'
```

  `completeSetup` 写入 Profile 默认值（见 Global Constraints），`disclaimerAcceptedAt = setupAt = now`，然后调用 `requestPersistentStorage()`。
- Produces（`useRecordsStore`）: state `{ doses: DoseRecord[]; meals: MealRecord[]; bg: BgReading[] }`（最近 72 小时）；getter `history: { doses: DoseEvent[]; meals: MealEvent[] }`；actions `loadRecent(now)`、`addDose(d: Omit<DoseRecord,'id'>, now)`、`updateDose(d: DoseRecord, now)`、`deleteDose(id)`，meals/bg 同名同形（`addMeal`/`updateMeal`/`deleteMeal`、`addBg`/`updateBg`/`deleteBg`）。所有 add/update 在 `time > now + 5 分钟` 时抛 `Error('时间不能晚于现在')`；每次写入后刷新 state。
- 路由：hash 模式，`/setup`、`/trial`（默认）、`/records`、`/review`、`/settings`；全局守卫：profile 未完成设置时，除 `/setup` 外都重定向到 `/setup`。
- 设置向导（§9.1）共 5 步：① 免责声明（文案见下，勾选"我已阅读并理解"后"下一步"才可点）→ ② 选短效、长效（列表来自 `INSULINS` 按 role 过滤，显示 `name（brands）`）→ ③ 长效时间/单位、三餐短效、体重（选填）、笔刻度 → ④ 显示 `estimateParams` 结果（ICR、ISF，可改；改了就走 manual）→ ⑤ 目标值说明（默认、校准期说明）和"添加到主屏幕"引导（iOS 且非 standalone 时显示：Safari 分享按钮 → 添加到主屏幕）→ 完成后跳 `/trial`。
- 免责声明文案：`本应用是个人参考工具，不是医疗器械。所有预测和建议都来自估算模型，可能与实际有较大差异，不能替代医生的诊断和治疗建议。调整胰岛素剂量（尤其是长效）请遵医嘱。出现低血糖症状时请立即按低血糖处理，不要等待应用提示。`

- [ ] **Step 1: 写失败测试**

```ts
// tests/stores/profile.test.ts
it('completeSetup estimates params and applies defaults', async () => {
  await store.completeSetup({ bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1 }, 1000)
  expect(store.params).toMatchObject({ icr: 12.5, isf: 2.5, source: 'estimated' })
  expect(store.profile).toMatchObject({ maxBolus: 15, calibrationMode: true, reviewDelayMin: 180, backupIntervalDays: 7, stapleFoodIds: ['rice', 'mantou'], setupAt: 1000 })
  expect(store.targets.target).toBe(7.0)
  expect(store.profile!.targets.safeLow).toBe(5.0)
})
it('setParams keeps history', async () => {
  /* after setup: setParams(11, 2.8, 'manual', 2000) → params.icr 11, listParamVersions length 2 */
})
// tests/stores/records.test.ts
it('rejects future times', async () => {
  await expect(records.addDose({ time: 10 * 60000, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }, 0)).rejects.toThrow('时间不能晚于现在')
})
it('deleting a dose updates history immediately', async () => {
  /* addDose → history.doses length 1 → deleteDose → history.doses length 0 */
})
// tests/pages/SetupWizard.test.ts   (// @vitest-environment happy-dom)
it('next is disabled until the disclaimer is accepted', async () => { /* mount with pinia+router+Vant; find 下一步 button disabled; click checkbox; enabled */ })
// tests/router.test.ts
it('redirects to /setup without a profile', async () => { /* router.push('/trial') → currentRoute.path === '/setup' */ })
```

- [ ] **Step 2: 运行** `npx vitest run tests/stores tests/pages/SetupWizard.test.ts tests/router.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS；`npm run dev` 手动走一遍向导
- [ ] **Step 5: Commit** `feat(app): stores, shell and setup wizard`

---

### Task 14: 试算页

**Files:**
- Create: `src/stores/trial.ts`, `src/pages/TrialPage.vue`, `src/components/TrendPicker.vue`, `src/components/FoodPicker.vue`, `src/components/BgChart.vue`, `src/components/InsulinChart.vue`, `src/components/AdviceCard.vue`, `src/components/WarningList.vue`, `src/components/Banners.vue`
- Test: `tests/stores/trial.test.ts`, `tests/pages/TrialPage.test.ts`

**Interfaces:**
- Consumes: `runTrial`（Task 9）、`portionText`（Task 8）、`mealFromItems`（Task 11）、profile/records stores（Task 13）、`basalReminderDue`（Task 5）、`needsBackupReminder`（Task 12）
- Produces（`useTrialStore`）: state `form: TrialForm`、`mealItems: { food: Food; portions: number }[]`、`confirming: boolean`；getter `result: TrialResult`（ctx 从 profile + records 组装，`now` 取自每 60 秒刷新一次的响应式时钟）；actions `resetForm(now)`（insulinId = profile.bolusInsulinId，units = `habitDoseFor`，mealOffsetMin = 选 regular 时 30、否则 0，trend `'flat'`，absorptionMin 180）、`confirm(now): Promise<string | undefined>`（`confirming` 为 true 时直接返回 undefined；否则在一个 `repo.transaction` 里写 DoseRecord（units > 0）、MealRecord（carbs > 0）、BgReading（source `'trial'`）、TrialRecord（短效时带 `review.dueAt = now + reviewDelayMin × 60000`，长效时不带 review），然后刷新 records，返回 trialId）。
- 页面布局按 §9.2 草图。当前血糖用数字键盘输入；趋势五档按钮（↑↑ ↑ → ↓ ↓↓）；胰岛素下拉（短效 + 长效）；剂量步进器（步长 = penStep）；吃饭时间分段（现在 / 15 分 / 30 分）；"准备吃"可以选食物（FoodPicker：按名称搜索，份量 0.5 步进）或直接填克数（二选一，选了食物就由 `mealFromItems` 算出 carbs 和 absorptionMin）。
- BgChart：未来时段的折线；3.9–10.0 为浅色带，3.9 以下为红色区域，标出最低点（用 markPoint）。InsulinChart：堆叠面积图，长效在下、短效在上，单位 U/h，竖线标"现在"，计划中的这一针用虚线（以"含计划"和"不含计划"两条序列的差值绘制）。两张图用分段控件切换。图表组件在测试里用 stub 替换。
- AdviceCard 文案（逐字）：
  - 碳水区间：`建议吃 {low}–{high} 克碳水`（low = high 时 `建议吃 {low} 克碳水`），下一行为 `portionText((low + high) / 2, staples)`
  - flags：safetyRaisedLow `为避免低血糖，已提高最少碳水量`；safetyOverBand `餐后可能偏高一些，但先避免低血糖`；peakHigh `餐后可能偏高，可换慢一点的食物或提前打针`；noCarbsNeeded `按这个剂量，不吃也不会降到目标，剂量可能偏少`；doseLarge `这个剂量对一餐来说偏大，请再确认`
  - none：timingMismatch `这餐吸收较慢，打完马上吃会先降后升。可以考虑饭后再打、减少剂量，或换吸收快一点的食物`；cannotAvoidHypo `按这个剂量，吃多少都难以避免低血糖，建议减少剂量`
  - 剂量：`想吃 {carbs} 克的话，参考 {low}–{high} 单位`（相等时 `参考 {low} 单位`）；safetyLowered `为避免低血糖，已下调参考剂量`；overMax `参考剂量超过单次上限，请再确认`；hypoEvenAtZero `血糖可能会偏低，先不要打短效，按低血糖处理`
  - 卡片底部固定：`预测仅供参考，不能替代医生建议`
- 顶部：校准期时显示 `校准期` 标签；短效剩余 `短效剩余 {iob} 单位`。Banners：长效漏记（`今天 {HH:mm} 的长效打了吗？`，按钮 `打了，按习惯补记`（在当天该时间按习惯剂量写一条 DoseRecord）/ `还没打`（把 `meta.basalReminderDismissedOn` 设为今天））；备份提醒（`已经 {n} 天没有备份了`，按钮 `立即备份`）。
- 状态处理：`needBg` 显示 `先填当前血糖`；`blocked` 只显示低血糖处理卡片并禁用确认；有 `OVER_MAX` 时点确认先弹二次确认框；确认按钮在 `confirming` 时 loading 并禁用。

- [ ] **Step 1: 写失败测试**

```ts
// tests/stores/trial.test.ts
it('double confirm records exactly one dose', async () => {
  trial.form = { ...trial.form, bg: 7, units: 6, carbs: 60 }
  const [a, b] = await Promise.all([trial.confirm(NOW), trial.confirm(NOW)])
  expect([a, b].filter(Boolean)).toHaveLength(1)
  expect(await repo.listDoses(0, Infinity)).toHaveLength(1)
})
it('bolus confirm schedules a review; basal does not', async () => {
  /* bolus → trial.review.dueAt === NOW + 180*60000; then basal form (glargineU300) → review undefined */
})
it('confirm writes dose, meal and glucose reading linked to the trial', async () => { /* ids match */ })
// tests/pages/TrialPage.test.ts   (// @vitest-environment happy-dom; stub BgChart/InsulinChart)
it('shows the fixed disclaimer with advice', async () => { /* fill bg 7, units 6 → text contains '预测仅供参考，不能替代医生建议' and '建议吃' */ })
it('shows the calibration tag', async () => { /* calibrationMode true → '校准期' */ })
it('blocked state hides advice and disables confirm', async () => { /* bg 3.5 → '先吃 15 克快糖' visible, confirm disabled */ })
```

- [ ] **Step 2: 运行** `npx vitest run tests/stores/trial.test.ts tests/pages/TrialPage.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS；`npm run dev`，用浏览器手机尺寸（375×812）试一次完整试算并确认
- [ ] **Step 5: Commit** `feat(app): trial page`

---

### Task 15: 记录页与复盘页

**Files:**
- Create: `src/engine/review.ts`, `src/pages/RecordsPage.vue`, `src/pages/ReviewPage.vue`
- Test: `tests/engine/review.test.ts`, `tests/pages/ReviewPage.test.ts`

**Interfaces:**
- Produces（`review.ts`）:

```ts
export function predictedAt(points: PredictionPoint[], t: EpochMs): number   // 线性插值，超出范围取端点
export function reviewStats(trials: Pick<TrialRecord, 'prediction' | 'review'>[]): {
  filled: number; clean: number; meanError: number; mae: number; pairs: { predicted: number; actual: number }[] } // 只用"已填且无干扰"的，error = actual − predicted
export function shouldOfferExitCalibration(calibrationMode: boolean, clean: number): boolean   // calibrationMode && clean >= 10
```

- RecordsPage（§9.3）：用 `groupByLocalDay` 按天分组，显示打针、吃饭、血糖三类（图标 + 时间 + 内容）；右上角"补记"弹出表单（类型 / 时间 / 数值）；点条目可以编辑；左滑删除，删除前用 `showConfirmDialog` 确认。往前翻页时按天从 repo 加载（`listDoses(from, to)` 等）。
- ReviewPage（§9.4）：待复盘列表（`listDueReviews(now)`），每条显示试算时间、当时的输入、`预测 {HH:mm} 约 {x.x}`；填写框 `对照微泰 App 的历史曲线，填 {HH:mm} 的实际血糖` + 勾选 `有干扰（运动/加餐/漏记/生病）`；保存后写 `review.actualBg/interfered/filledAt`，并新增一条 BgReading（source `'review'`，time = dueAt）。下方显示统计：已复盘 N 次、有效 N 次、平均误差、平均绝对误差、预测与实际的散点图（ECharts scatter）。`shouldOfferExitCalibration` 为 true 时显示 `已有 {n} 次有效复盘，可以切换到正常目标值` + 按钮 `切换`（调 `updateProfile({ calibrationMode: false })`，需要确认框）。

- [ ] **Step 1: 写失败测试**

```ts
it('predictedAt interpolates', () => {
  const pts = [{ t: 0, bg: 6 }, { t: 300000, bg: 8 }]
  expect(predictedAt(pts, 150000)).toBeCloseTo(7, 9); expect(predictedAt(pts, 999999)).toBe(8)
})
it('reviewStats ignores interfered and unfilled', () => {
  const pts = [{ t: 0, bg: 6 }, { t: 600000, bg: 6 }]
  const s = reviewStats([
    { prediction: pts, review: { dueAt: 300000, actualBg: 7 } },
    { prediction: pts, review: { dueAt: 300000, actualBg: 4 } },
    { prediction: pts, review: { dueAt: 300000, actualBg: 15, interfered: true } },
    { prediction: pts, review: { dueAt: 300000 } },
  ])
  expect(s).toMatchObject({ filled: 3, clean: 2, meanError: -0.5, mae: 1.5 })
})
it('offer to exit calibration at 10 clean reviews', () => {
  expect(shouldOfferExitCalibration(true, 9)).toBe(false); expect(shouldOfferExitCalibration(true, 10)).toBe(true)
  expect(shouldOfferExitCalibration(false, 20)).toBe(false)
})
// tests/pages/ReviewPage.test.ts (happy-dom): saving a review writes actualBg and a 'review' BgReading at dueAt
```

- [ ] **Step 2: 运行** `npx vitest run tests/engine/review.test.ts tests/pages/ReviewPage.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS；`npm run dev` 手动补记一条、编辑、删除、填一次复盘
- [ ] **Step 5: Commit** `feat(app): records and review pages`

---

### Task 16: 设置页、PWA、最终验证

**Files:**
- Create: `src/pages/SettingsPage.vue`, `public/icon.svg`, `public/icon-192.png`, `public/icon-512.png`
- Modify: `vite.config.ts`（vite-plugin-pwa）
- Test: `tests/pages/SettingsPage.test.ts`

**Interfaces:**
- Consumes: profile store（`setParams`、`updateProfile`）、`validateCurve`、backup 模块、`Repository.saveFood/deleteFood/listCustomFoods`
- 设置页（§9.5）分组：
  - **系数**：ICR、ISF 可编辑（保存时调 `setParams(..., 'manual', now)`），旁边显示来源和"按习惯估算：ICR x / ISF y"；版本历史列表（时间、数值、来源）。
  - **目标值**：六个目标值；校准期开关（关闭时需要确认）。
  - **用药与习惯**：短效种类、长效时间/单位、三餐习惯、笔刻度、单次上限。
  - **胰岛素曲线**：只列出正在用的两种；可改指数模型的 tp/td、梯形的 r（p 固定 1440，e 自动 = p + r）；保存前用 `validateCurve`，有错就显示错误信息、不保存；"恢复默认"会删除 override。
  - **食物**：常吃主食（多选）；自定义食物的增、改、删（内置食物只读）。
  - **复盘与备份**：复盘延迟（120–240 分钟，步长 30）、备份提醒间隔、`导出备份`（`exportBackup` + `downloadBackup`）、`导入备份`（文件选择 → `parseBackup` → 选"覆盖"或"合并" → 确认 → `importBackup`；任何错误都用 toast 显示 BackupError 的文案）。
  - **其他**：查看免责声明、重新运行设置向导。
- PWA：`VitePWA({ registerType: 'autoUpdate', manifest: { name: '血糖试算', short_name: '血糖试算', lang: 'zh-CN', display: 'standalone', start_url: './', theme_color: '#1989fa', background_color: '#ffffff', icons: [192, 512 PNG] }, workbox: { globPatterns: ['**/*.{js,css,html,svg,png,json}'] } })`。图标用简单的 SVG（一滴血 + 曲线）导出成两张 PNG。

- [ ] **Step 1: 写失败测试**（happy-dom）

```ts
it('editing ICR creates a manual param version', async () => { /* change ICR to 11 → save → listParamVersions()[0] matches { icr: 11, source: 'manual' } */ })
it('invalid curve tweak is rejected with the validator message', async () => { /* aspart tp 160 → error text shown, profile.curveOverrides unchanged */ })
it('importing a bad file shows the error and keeps data', async () => { /* feed '{oops' → toast '不是有效的备份文件'; doses unchanged */ })
```

- [ ] **Step 2: 运行** `npx vitest run tests/pages/SettingsPage.test.ts` → FAIL
- [ ] **Step 3: 实现设置页和 PWA 配置**
- [ ] **Step 4: 运行全部测试** `npm test` → 全部 PASS
- [ ] **Step 5: 构建验证** `npm run build` → 成功；`ls dist` 能看到 `manifest.webmanifest` 和 `sw.js`
- [ ] **Step 6: 手动验收**（`npm run preview`，浏览器切到 375×812）：完成向导 → 试算（血糖 7.0、门冬 6 单位、米饭 1.5 碗）→ 看到曲线和建议 → 确认 → 记录页能看到三条记录 → 设置里导出备份 → 清空站点数据 → 导入备份 → 记录恢复；断网刷新，应用仍能打开。
- [ ] **Step 7: Commit** `feat(app): settings page and PWA`

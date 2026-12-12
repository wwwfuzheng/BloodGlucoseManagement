# 记录按次分组 + 家常菜与调料 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 记录页按"每一次试算"分组显示；食物库增加家常菜和调料，并让含高油高蛋白菜的一餐按慢吸收计算。

**Architecture:** 纯函数 `src/ui/occasions.ts` 把当天的记录和试算记录组成"次"；记录页渲染卡片。食物增加可选字段 `category/rich/hint`，`mealFromItems`（src/data/foods.ts）实现慢吸收规则；选食物组件按分类分组。

**Tech Stack:** 现有（Vue 3.5, Vant 4, Pinia 4, Dexie 4, Vitest 5 + happy-dom）。

**Spec:** `docs/superpowers/specs/2026-12-12-occasions-and-dishes-design.md`

## Global Constraints
- 不改 `src/engine/`；不加依赖；颜色用 `src/style.css` 变量；375px 无横向滚动；可点区域 ≥ 44px。
- 旧数据/旧备份没有新字段时行为不变（字段全部可选）。
- 食物数值必须有来源：原料与调料取《中国食物成分表》（nlc.chinanutri.cn 平台），菜为按常见做法估算并在 `source` 写明配方克数；不得凭空编造。
- 提交信息不加任何署名/协作者行。
- Vitest globals 关闭；UI 测试首行 `// @vitest-environment happy-dom`。

## Review Focus
1. 计划 30 分钟后吃的饭仍归到同一次（按 mealId 关联，不按时间）。测试在 Task 1。
2. 试算记录里某条记录已被删除时，那一次卡片只显示剩下的项，不报错。测试在 Task 1。
3. 旧备份（没有 category/rich/hint 的自定义食物）能导入，选食物时归到"其他"。测试在 Task 2。
4. 只有低碳水的 rich 菜（几乎 0 克碳水）+ 一碗米饭：整餐吸收 270。测试在 Task 2。
5. 菜的"1 人份"份量清楚写在 portionDesc 里（克数），否则用户无法估量。测试在 Task 3（每条 portionDesc 含"克"）。

---

### Task 1: 记录按次分组

**Files:** Create `src/ui/occasions.ts`；Modify `src/pages/RecordsPage.vue`；Test `tests/ui/occasions.test.ts`, `tests/pages/RecordsPage.test.ts`

**Interfaces:**
```ts
export type Slot = '早餐' | '午餐' | '晚餐' | '加餐' | '长效'
export interface Occasion {
  kind: 'occasion'; time: EpochMs; slot: Slot; trialId: string
  dose?: DoseRecord; meal?: MealRecord; bg?: BgReading
  review?: { actualBg?: number; predicted?: number; dueAt: EpochMs; due: boolean }   // due = 到期未填
}
export interface Single { kind: 'single'; time: EpochMs; rec: DoseRecord | MealRecord | BgReading; type: 'dose' | 'meal' | 'bg' }
export function mealSlot(t: EpochMs): Exclude<Slot, '长效'>      // 本地时：4–10 早餐, 11–15 午餐, 16–21 晚餐, 其余 加餐
export function buildOccasions(a: {
  doses: DoseRecord[]; meals: MealRecord[]; bgs: BgReading[]; trials: TrialRecord[]; now: EpochMs
  isBasal: (d: DoseRecord) => boolean
}): (Occasion | Single)[]   // 按 time 倒序
```
- 规则：每个 trial（createdAt 在传入记录的日期范围内）成为一次；其 doseId/mealId/bgId 在列表里找到的记录归入，找不到的省略；slot = 只有长效剂量且无 meal → `长效`，否则 mealSlot(createdAt)。复盘：`review.actualBg` 存在 → 显示实际与 `predictedAt(prediction, dueAt)`；`dueAt ≤ now` 且未填 → due。被归入某次的记录、以及 source 为 'review' 且 time 等于某次 dueAt 的血糖读数，不再作为 Single 出现；其余记录为 Single。
- 页面：每天分组仍用现有逻辑；卡片标题 `{slot} {HH:mm}`，内容 `血糖 {x.x} {趋势中文} · {短名} {u} 单位 · {carbs} 克（{名称、}）`（缺项省略），复盘行 `3 小时后实际 {a}（预测 {p}）`（小时 = reviewDelayMin/60）或标签 `待复盘`。点内容中的项打开原编辑弹窗；编辑弹窗增加 `删除` 按钮（沿用原删除确认文案 `确定删除这条记录吗？`）。复盘读数仍只读。Single 行保持现有样式与左滑删除。页面需要 `repo.listTrials()`（按已加载日期范围过滤）。

- [ ] **Step 1: 失败测试**
```ts
it('groups a trial’s dose, meal and bg into one occasion', () => { /* trial at 13:09 linking 3 records → one Occasion slot '午餐' with all three; no Singles */ })
it('a meal planned 30 min later stays in the same occasion', () => { /* meal.time = createdAt + 30 min, linked by mealId → in the occasion */ })
it('missing linked record is simply omitted', () => { /* trial references a deleted doseId → occasion without dose, no throw */ })
it('basal-only trial is labelled 长效', () => {})
it('manual records stay single and review readings are folded into their occasion', () => {})
it('mealSlot bands', () => { /* 07:30 早餐, 12:00 午餐, 18:00 晚餐, 23:00 加餐 */ })
// RecordsPage.test.ts
it('renders one card per occasion with slot title and items', async () => { /* text contains '午餐 13:09' and '门冬 5 单位' within the same .occasion */ })
it('editing from a card opens the editor; delete button removes the record after confirm', async () => {})
```
- [ ] **Step 2: 运行** `npx vitest run tests/ui/occasions.test.ts tests/pages/RecordsPage.test.ts` → FAIL
- [ ] **Step 3: 实现**
- [ ] **Step 4: 运行同上** → PASS；`npm test`、`npx vue-tsc -b`、`npm run build` 通过
- [ ] **Step 5: Commit** `feat(records): group records by occasion`

---

### Task 2: 食物分类、慢吸收规则、选食物分组与提示

**Files:** Modify `src/data/schema.ts`（Food 增加 `category?: FoodCategory; rich?: boolean; hint?: string`，`FoodCategory = '主食' | '菜' | '水果' | '奶' | '零食' | '调料'`）、`src/data/repo.ts`（isFood 接受这三个可选字段：类型不对则拒绝，缺失则通过）、`src/data/foods.ts`（mealFromItems 规则）、`src/assets/foods.json`（现有 50 条补 `category`；油条、肉馅包子/饺子、春卷等现有慢吸收高油项可标 `rich: true`）、`src/components/FoodPicker.vue`、`src/pages/settings/FoodsSection.vue`（常吃主食弹窗只列 `category === '主食'`；自定义食物表单可选分类）
**Test:** `tests/data/foods.test.ts`, `tests/data/repo.test.ts`, `tests/components/FoodPicker.test.ts`（新）

- 规则：`absorptionMin = items.some(i => i.food.rich) ? Math.max(weighted, 270) : weighted`。
- FoodPicker：搜索结果按分类分组（顺序 主食、菜、调料、水果、奶、零食、其他），每组一个小标题；已加入的食物若有 `hint`，在该行下方显示提示文字（`--c-high-text`）。

- [ ] **Step 1: 失败测试**
```ts
it('a rich dish makes the whole meal slow', () => { /* rice 1 (180) + rich dish with 2 g carbs → absorptionMin 270 */ })
it('without rich items the weighted rule is unchanged', () => { /* existing case stays 160 */ })
it('every builtin food has a category', () => {})
it('old custom foods without the new fields import fine; wrong types are rejected', async () => {})
it('FoodPicker groups results by category and shows a hint under a sweet dish', async () => {})
it('staples popup lists only 主食', async () => {})
```
- [ ] **Step 2: 运行** → FAIL；**Step 3: 实现**；**Step 4:** 相关测试 + 全量检查通过
- [ ] **Step 5: Commit** `feat(foods): categories, rich-dish slow absorption, grouped picker`

---

### Task 3: 家常菜与调料数据

**Files:** Modify `src/assets/foods.json`；Test `tests/data/foods.test.ts`

- 新增约 30 道家常菜（category 菜）与调料（category 调料），每条：id（英文 kebab）、name、unit（份/勺/块/汤匙）、portionDesc（含克数，如 `1 人份，约 200 克` / `1 小勺，约 5 克`）、carbsPerPortion（1 位小数）、absorptionMin（菜一般 180；rich 菜标 `rich: true`；纯糖调料 120）、`builtin: true`、source。
- 菜：`source` 写 `按常见做法估算：{原料 克数 …}；原料碳水来自中国食物成分表（nlc.chinanutri.cn）`；甜口菜（糖醋、鱼香、红烧、可乐鸡翅、拔丝等）加 `hint: 做得偏甜，可以另外加"白糖 1 勺"`；勾芡多的菜在 source 里写明淀粉克数。
- 调料：白糖（小勺 5 克）、白糖（汤匙 15 克）、冰糖（1 块约 10 克）、勾芡淀粉（1 汤匙约 10 克）、番茄酱（1 汤匙约 15 克）、蚝油（1 汤匙约 15 克）、甜面酱（1 汤匙约 15 克）、老抽（1 汤匙约 15 克）——每 100 克碳水取自平台条目并写进 source。
- 查不到可靠原料数值的菜宁可不收。

- [ ] **Step 1: 失败测试**
```ts
it('dishes and condiments are present and well-formed', () => {
  // ≥ 25 items with category '菜', ≥ 6 with category '调料'; ids unique; every portionDesc contains '克';
  // every 菜 source contains '按常见做法估算'; sugar small spoon ≈ 5 g carbs (4.5–5.1)
})
it('sweet dishes carry the sugar hint', () => { /* e.g. 糖醋排骨 hint contains '白糖' */ })
```
- [ ] **Step 2: 运行** → FAIL；**Step 3: 研究并填数据**；**Step 4:** 测试 + 全量检查通过
- [ ] **Step 5: Commit** `feat(foods): home-style dishes and condiments`

## 追加任务（用户要求："家常菜可以考虑再加入一些，希望可以包括日常所有蔬菜"）

### Task 4: 食物别名搜索

**Files:** Modify `src/data/schema.ts`, `src/data/repo.ts` (isFood), `src/components/FoodPicker.vue`, `src/pages/settings/FoodsSection.vue` (custom food form, optional)；Test `tests/data/repo.test.ts`, `tests/components/FoodPicker.test.ts`

- Food 增加可选字段 `aliases?: string[]`（其他叫法 + 菜里的主要原料，如 地三鲜 → ["土豆","茄子","青椒"]；西红柿炒蛋 → ["番茄","鸡蛋"]）。
- `isFood`：缺省可导入；存在时必须是字符串数组，否则拒绝。
- FoodPicker 搜索：名称包含关键字 **或** 任一别名包含关键字即匹配；名称命中的排在别名命中之前（同组内），分组与每组 6 条上限不变。
- 自定义食物表单增加一个可选"其他叫法"输入（用空格或逗号分隔），保存为 aliases（空则 undefined），编辑时回填。
- 不改 src/engine。

- [ ] Step 1 失败测试：isFood 接受无 aliases / 字符串数组，拒绝 `aliases: "土豆"`、`aliases: [1]`；FoodPicker 搜"茄子"能找到 name 不含茄子但 aliases 含茄子的条目，且 name 命中的排在前面；自定义食物表单保存与回填 aliases。
- [ ] Step 2 运行 → FAIL；Step 3 实现；Step 4 全量检查通过
- [ ] Step 5 Commit `feat(foods): search foods by aliases`

### Task 5: 补充覆盖日常蔬菜的家常菜 + 别名数据

**Files:** Modify `src/assets/foods.json`；Test `tests/data/foods.test.ts`

用户要求："家常菜可以考虑再加入一些，希望可以包括日常所有蔬菜"。

- 每种日常蔬菜至少有一道常见做法的家常菜（category 菜），沿用 Task 3 的全部规则（"1 人份，约 X 克"、配方克数、成分表页面 id 与数值、rich 规则：按标注份量（熟重）肉/蛋占比 ≥ 40%，或每份总脂肪（烹调油 + 原料脂肪，原料脂肪取成分表数值，蛋的脂肪不计）≥ 15 克、加糖的菜带白糖提示、碳水保留 1 位小数、查不到可靠数值宁可不收）。source 的配方里要写明烹调油克数，让 rich 判断可以从数据本身核对。
- 目标蔬菜（已有菜覆盖的跳过；每种一道，名字用最常见的家常叫法）：
  - 叶菜：菠菜、生菜、油麦菜、空心菜、娃娃菜、小白菜/油菜、菜心、茼蒿、苋菜、芥蓝、芹菜、卷心菜（包菜）、紫甘蓝、菜花（花菜）、莴笋、蒜薹
  - 瓜类：西葫芦、冬瓜、南瓜、苦瓜、丝瓜
  - 根茎：胡萝卜、白萝卜、莲藕、芋头、洋葱
  - 豆类：荷兰豆、毛豆、豇豆
  - 菌藻：香菇、金针菇、平菇、杏鲍菇、木耳、海带
  - 其他：秋葵、芦笋、竹笋、虎皮青椒（尖椒）、豆皮/千张、腐竹
  - 淀粉多的菜（南瓜、莲藕、芋头、胡萝卜、毛豆等）尤其要准，它们对血糖影响大。
- 给全部"菜"（含 Task 3 已有的 31 道）补 `aliases`：主要原料名 + 常见别称（西红柿/番茄、土豆/马铃薯、包菜/卷心菜/圆白菜、豆角/四季豆、花菜/菜花、小白菜/青菜/油菜 等）。也给主食里的 土豆（马铃薯）、红薯（地瓜、番薯）、玉米（苞米）、山药 补别名。
- 不改已有条目的 id、名称、数值（只加 aliases）。

- [ ] Step 1 失败测试：菜 ≥ 70；每道菜都有 aliases 且非空；搜索覆盖——下面每个蔬菜名至少命中一道菜（name 或 aliases 包含）：菠菜 生菜 油麦菜 空心菜 娃娃菜 小白菜 菜心 茼蒿 芹菜 包菜 西兰花 菜花 莴笋 蒜薹 西葫芦 冬瓜 南瓜 苦瓜 丝瓜 黄瓜 茄子 番茄 西红柿 土豆 胡萝卜 白萝卜 莲藕 芋头 洋葱 青椒 豆角 四季豆 荷兰豆 毛豆 豇豆 豆芽 香菇 金针菇 木耳 海带 秋葵 芦笋 竹笋 韭菜 山药 豆腐；新增菜同样满足 Task 3 的格式测试。
- [ ] Step 2 运行 → FAIL；Step 3 研究并填数据；Step 4 全量检查通过
- [ ] Step 5 Commit `feat(foods): everyday vegetable dishes and aliases`

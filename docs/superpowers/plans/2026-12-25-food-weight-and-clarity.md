# 食物填克重、系数说明、校准文案和曲线窗口 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 食物可按克重填写，系数和专项校准讲得清楚，曲线页把宽度留给预测。

**Architecture:** 克重只是「份数」的另一种填法：`PickedFood.portions` 始终是唯一的计算依据，`grams` 只记住用户填的数。系数说明和校准步骤是 `src/ui` 里的纯函数，页面只负责摆放。曲线窗口由页面选范围，引擎只接受未来时长。

**Tech Stack:** Vue 3、Vant 4、Pinia、Dexie、ECharts、Vitest

**Spec:** [2026-12-25-food-weight-and-clarity-design.md](../specs/2026-12-25-food-weight-and-clarity-design.md)

## Global Constraints

- 测试条件、剂量算法、低血糖校验、系数计算不变。
- 食物数值必须有出处，不能编；每份克数取自已有的 `portionDesc` / `source`。
- 旧记录、旧备份没有新字段也必须能用；`SCHEMA_VERSION` 和 Dexie 版本不变。
- 375px 宽可用，可点区域至少 44px 高，文案全中文、简单直白。
- 推算出来的数写「约」「估计」「预计」。

## Review Focus

- 称的重量和库里的口径不一致（煮好的面按生重填）：输入框下必须有提示 → Task 1、2
- 清空克数或只打了「0.」：行不消失，不写入 NaN，碳水按 0 → Task 2
- 自定义食物后来删掉了每份克数，再改旧记录：按原来的份数打开，不报错 → Task 1
- 近 7 天没有低血糖、近 14 天有：提醒跟着所选天数，提醒里写明是哪段时间 → Task 4
- 未来 8 小时只给 R：速效仍是 6 小时，预测线要画到窗口右边 → Task 6

---

### Task 1: 食物克重的数据和换算

**Files:** Modify `src/data/schema.ts`、`src/data/foods.ts`、`src/assets/foods.json`、`src/data/repo.ts`、`src/stores/records.ts`、`src/stores/trial.ts`；Test `tests/data/foods.test.ts`、`tests/data/repo.test.ts`、`tests/stores/trial.test.ts`

**Produces（`src/data/foods.ts`）:**
- `interface PickedFood { food: Food; portions: number; grams?: number }`（取代 `MealItemInput` 和各处内联类型）
- `byGrams(food: Food, grams: number): PickedFood`
- `byPortions(food: Food, portions: number): PickedFood`（一位小数，去掉 `grams`）
- `addPortion(item: PickedFood): PickedFood`
- `pickedFromMeal(items: MealItem[], foods: Food[]): PickedFood[] | undefined`（有找不到的食物时 `undefined`）
- `mealItemText(i: MealItem): string`（`米饭 200 克` / `米饭`）
- `Food.gramsPerPortion?: number`、`Food.weighNote?: string`、`MealItem.grams?: number`

- [ ] 写失败的测试：米饭 `byGrams(rice, 200)` 经 `mealFromItems` 得 51.9 克、`grams: 200`；140 种都有 `gramsPerPortion > 0`，且等于 `source` 的「份量按 N g 计」（有这句的）或出现在 `portionDesc` 里；面条、挂面的 `weighNote` 含「没煮」和「别直接填」，玉米含「不算棒子」；`pickedFromMeal` 在食物没有每份克数时退回份数；备份里 `grams` / `gramsPerPortion` 不是正数时拒绝，没有时接受；试算按克重确认后餐记录带 `grams`
- [ ] 跑测试，确认失败
- [ ] 实现；`foods.json` 用脚本补字段，改写后除新字段外逐字节不变
- [ ] 跑测试，确认通过

### Task 2: 选食物时切换份 / 克，自定义食物的每份克数

**Files:** Modify `src/components/FoodPicker.vue`、`src/pages/settings/FoodsSection.vue`、`src/pages/RecordsPage.vue`；Test `tests/components/FoodPicker.test.ts`、`tests/pages/SettingsPage.test.ts`、`tests/pages/RecordsPage.test.ts`

**Consumes:** Task 1 的函数。**Produces:** `FoodPicker` 的 `below-search` 插槽（搜索框为空时才显示）

- [ ] 写失败的测试：点「克」后输入框为 150；填 200 发出 `grams: 200`；清空后行还在、`portions: 0`；依次输入 `0`、`0.`、`0.5` 得到 0.5；切回「份」去掉 `grams`；没有每份克数的食物没有切换；面条按克时显示提示；自定义食物每份碳水大于每份克数时拒绝；记录页显示「51.9 克碳水（米饭 200 克）」，再打开是按克
- [ ] 确认失败 → 实现 → 确认通过

### Task 3: 「直接填碳水克数」缩小

**Files:** Modify `src/components/EatForm.vue`、`src/pages/TrialPage.vue`、`src/style.css`；Test `tests/components/EatForm.test.ts`、`tests/pages/TrialPage.test.ts`、`tests/pages/RecordsPage.test.ts`

**Produces:** 按钮 `.to-grams`「知道碳水克数？直接填」、`.to-food`「改回选食物」，全局样式 `.text-link`

- [ ] 改测试：默认没有并排按钮；点 `.to-grams` 后出现碳水输入框和「不要填食物总重量」；点 `.to-food` 回来；按建议改克数后直接是碳水输入框
- [ ] 确认失败 → 实现 → 确认通过

### Task 4: 系数提前并说明意思

**Files:** Create `src/ui/paramMeaning.ts`、`src/components/ParamMeaning.vue`；Modify `src/components/ReviewInsights.vue`、`src/pages/ReviewPage.vue`、`src/pages/settings/ParamsSection.vue`、`src/components/CandidatePanel.vue`；Test `tests/ui/paramMeaning.test.ts`、`tests/pages/ReviewPage.test.ts`、`tests/pages/SettingsPage.test.ts`、`tests/components/ReviewInsights.test.ts`、`tests/pages/CalibratePage.test.ts`

**Produces:** `paramMeaning(p: { icr: number; isf: number }): { name: string; value: string; unit: string; means: string; example: string; direction: string }[]`；`ReviewInsights` 默认插槽放在低血糖提醒和统计之间

- [ ] 写失败的测试：10 / 2.5 时例子是「吃 40 克碳水，算出来约 4 单位」「从 12.5 降到 7.5，约 2 单位」；12.5 时 37.5 克约 3 单位；ICR 2–50、ISF 0.5–10 的边界都是至少 1 的整数单位；「我的系数」里系数在统计之前，有低血糖时提醒在系数之前，提醒写明近几天；确认启用的文字含真正的换行、不含 `\n` 字样
- [ ] 确认失败 → 实现 → 确认通过

### Task 5: 专项校准文案

**Files:** Modify `src/ui/calibrate.ts`、`src/pages/CalibratePage.vue`、`src/components/calibrate/*.vue`、`src/components/Banners.vue`、`src/components/CandidatePanel.vue`、`src/pages/settings/ParamsSection.vue`、`src/pages/settings/LocalDataSection.vue`、`src/stores/calibrate.ts`、`src/ui/pageGuides.ts`；Test `tests/ui/calibrate.test.ts`、`tests/pages/CalibratePage.test.ts`、`tests/stores/calibrate.test.ts`

**Produces:** `guide(kind: CalibKind, a: { hours: number; bolusHours: number; mealDelay: number; targets: Targets }): { why: string; steps: string[]; result: string; stop: string }`

- [ ] 写失败的测试：速效定量餐含「12:00 开始，17:00」和「打完马上吃」，R 含「19:00」和「等 30 分钟再吃」；5.5 小时写成 17:30；长效含「8:00 开始，12:00」；血糖范围取自 `startRange`；每步都有停止条件且不提长效该打多少；锁住的步骤也能看到怎么测但没有开始按钮；`src` 里不再有「快速校准」字样（注释除外）
- [ ] 确认失败 → 实现 → 确认通过

### Task 6: 曲线窗口

**Files:** Modify `src/engine/timeline.ts`、`src/pages/CurvePage.vue`；Test `tests/engine/timeline.test.ts`、`tests/pages/CurvePage.test.ts`

**Produces:** `TIMELINE.recentMin = 180`、`TIMELINE.futureRegularMin = 480`、`TimelineInput.futureMin?: number`（默认 360）

- [ ] 写失败的测试：默认 `from = 现在 − 180 分钟`、`to = 现在 + 360 分钟`；点「看过去 12 小时」变成 −720，再点回来；R 时 `to = +480` 且最后一段到 +480；胰岛素图的数据同样从所选范围开始
- [ ] 确认失败 → 实现 → 确认通过

### Task 7: 说明文档和总检查

**Files:** Modify `docs/user-guide.md`、`README.md`、`AGENTS.md`、`src/ui/pageGuides.ts`

- [ ] 更新 4.3、5.2、6、7.2、8.1、8.2、8.5 和两处「过去 12 小时」
- [ ] `npm test` 全过，`npm run build` 通过
- [ ] 375px 宽在浏览器里走一遍五处改动，并截图核对

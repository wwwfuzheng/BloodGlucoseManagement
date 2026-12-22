# 持续复盘与校准实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal**　手记可复用，原预测能追溯，专项候选按后续数据独立比较。

**Architecture**　复用 Repository 事务、现有试算模型和版本表，纯函数清洗及汇总，页面只负责交互。新增字段可选，旧备份兼容。

**Tech Stack**　Vue、Vant、Pinia、Dexie、ECharts、Vitest。
**Spec**　[持续复盘与校准设计](../specs/2026-12-22-continuous-calibration-design.md)

## Global Constraints

一次只用一套生效系数，CGM 只在曲线显示，候选不参与用药建议，保留原低血糖拦截和人工确认。375px 中文、44px 触控。只用隔离数据，不部署。

### 1. 数据契约及复盘

- [x] 在 tests/data/repo.test.ts、tests/pages/ReviewPage.test.ts、tests/ui/reviewEvidence.test.ts 测试真实时刻、唯一引用、变更检测、旧备份、批量录入。例 `expect(await repo.listBg(0, now)).toHaveLength(1)`。先执行对应 npm test 观察缺失行为。
- [x] 在 src/data/schema.ts、repo.ts 增加字段检查及清理，在 src/ui/reviewEvidence.ts 生成 ReviewRow，在 src/stores/reviews.ts 同事务核验并写入。src/pages/ReviewPage.vue 提供确认与多点补记。重复执行以上测试。

### 2. 记血糖与原预测

- [x] tests/pages/CurvePage.test.ts 和 TrialPage 入口测试先验证取消、复用、时间及回看，运行 npm test -- tests/pages/CurvePage.test.ts tests/pages/TrialPage.test.ts。
- [x] 共用 src/components/LogBg.vue，src/pages/CurvePage.vue 和 TrialPage.vue 提供入口。按 `/review?trial=<id>` 跳转，原预测和最新推算分开。复跑并在窄屏看交互。

### 3. 专项候选与版本

- [x] 在 tests/stores/ 和 tests/pages/ 下先验证候选未激活、设置变化、恢复、空试算、保存失败，运行对应 vitest。
- [x] src/stores/{trial,profile,calibrate}.ts、src/pages/CalibratePage.vue、src/pages/settings/ParamsSection.vue 保存候选、生成独立对照、新版确认和恢复。示例 `runTrial(form, { ...ctx, params: candidate })`，仅存 prediction。验证 `expect(profile.params?.id).toBe(original.id)`。

### 4. 持续分析

- [x] tests/ui/ 和 tests/components/ 先写 7、14、30 天、时间、餐次、风险与候选隔离测试，再实现 src/ui 下的分析与 src/components/ReviewInsights.vue。按当前版本、候选和确认的样本聚合，逐组验证。
- [x] 复核边界和安全规则，更新 docs/user-guide.md，运行 npm test、npm run build、git diff --check，生产预览验证手填、复用、复盘和删除。

## 验证记录

- 2026-12-22，58 个文件共 891 项测试通过。生产构建、类型检查、PWA 生成、差异检查通过。Vite 提示两个分包在 gzip 前超过 500 kB。
- 独立 Chromium 在 320、375、430px 手机视口分别检查首次设置、试算、表单、风险提醒、曲线与复盘等页面。实测晚 3 分钟，复用原读数后再补记，刷新仍按实际时间显示。未见所查页面横向溢出、按钮过小或文字横向截断。
- 375px 用模拟数据走通清理待办、取消清空、两种清空、备份恢复。另用模拟的专项记录验证观察候选、后续 3 次独立试算与复盘、确认前取消、确认后保存新版本、恢复历史系数和刷新。
- 修复了只补其他时点丢失干扰标记、已完成后重复提交主读数、原始时间被抹去秒数、未完成或结束时点附近低血糖漏计、候选验证不涉及变化的系数、取整越过 25% 下限等边界问题。
- 界面和计算流程仅以合成数据验证，未使用真实个人数据，未进行临床验证或真机测试。见[手机界面示例](../../images/continuous-calibration.png)。

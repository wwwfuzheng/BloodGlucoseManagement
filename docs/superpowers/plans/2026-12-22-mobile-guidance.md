# 手机操作指引与数据清理实施计划

> 采用 Superpowers 的测试驱动开发和分任务审查，按下列清单执行。

**目标**　让使用者在手机上独立完成设置、试算、核对和数据清理。

**结构**　沿用 Vue 3、Vant 4、Pinia、Dexie 和 Vitest。帮助内容用纯展示数据，交互在页面层，数据操作经 Repository。
**设计**　[手机操作指引和数据清理](../specs/2026-12-22-mobile-guidance-design.md)

## 共同约束

不改变预测、建议、安全校验和用户确认规则。不增加依赖。375px 无横向滚动，触控区域高至少 44px。中文指引不代替医嘱。仅在 freshRepo 和隔离浏览器上下文试删数据。

### 1. 复盘和本机管理

- [x] 在 tests/data/repo.test.ts 写入已填、未到期、到期和关联记录，验证批量清除只改目标试算。分别验证保留设置及全清，模拟事务失败。运行 npm test -- tests/data/repo.test.ts 确认缺少操作。
- [x] 在 src/data/repo.ts 实现删除待办与两种清理。复用 review 可选结构，如下核对数据状态，保留试算的其余字段。清理所有表用一个写事务。

```ts
if (t.review && t.review.actualBg === undefined && t.review.dueAt <= now
    && t.review.dueAt === selected.get(t.id)) delete t.review
```

- [x] 在 tests/pages/ReviewPage.test.ts 和 tests/pages/SettingsPage.test.ts 写取消、清理、刷新、二次确认和回到首次设置测试。先运行看失败，再改 src/pages/ReviewPage.vue、src/App.vue、src/pages/SettingsPage.vue 和 src/pages/settings/ 下的数据管理组件。复盘按到期日展示，核对时刻和笔数，旧草稿不能覆盖已删除或已填写的任务。清理成功后清缓存和角标。复跑上述三组测试。

### 2. 手机基础样式、操作说明和首次设置

- [x] 在 tests/pages/SetupWizard.test.ts、tests/pages/TrialPage.test.ts 验证勾选前的引导、进度、末步核对、帮助开关保留输入。运行 npm test -- tests/pages/SetupWizard.test.ts tests/pages/TrialPage.test.ts，确认未实现。
- [x] 修改 src/style.css、src/components/ui/PageHeader.vue、src/pages/SetupWizard.vue。单独在 src/ui/ 下存每页帮助内容，用同一个「怎么用」控件展示。首次设置逐步给出说明、进度和错误文字。复跑上述测试，并在浏览器检查系统缩放和文字换行。

### 3. 试算和日常操作

- [x] 在 tests/pages/TrialPage.test.ts、tests/components/FoodPicker.test.ts 测低血糖时隐藏剂量、恢复表单、无结果提示、常吃食物和保存前核对。运行 npm test -- tests/pages/TrialPage.test.ts tests/components/FoodPicker.test.ts 看失败。
- [x] 修改 src/pages/TrialPage.vue 和 src/components/ 下的血糖、趋势、食物、计划和警告组件。按步骤分区，预填值提供用途说明，核对信息来源于 trial.effectiveForm，查看结果不保存。复跑上述测试。
- [x] 优化 src/pages/RecordsPage.vue、CurvePage.vue、CalibratePage.vue 及设置表单。检查小屏的弹窗、选中状态、长文案和空状态。确认页内帮助、记录补记和导出入口可用。

### 4. 回归验证

- [x] 更新 docs/user-guide.md。运行 npm test、npm run build、git diff --check。使用独立浏览器在 375px 和较窄手机视口检查设置到记录、复盘到清理，验证警告、弹窗可退出及无横向滚动。

## 验证记录

- 2026-12-22，`npm test` 通过 52 个文件、826 项测试。`npm run build` 完成类型检查、生产构建及 PWA 生成。Vite 提示两个分包压缩前超过 500 kB。`git diff --check` 通过。
- 隔离的 Chromium 手机模拟环境在 320、375、430px 三种宽度各检查 25 个页面状态，包括首次设置、帮助、低血糖记录、试算、记录、复盘、设置各组和快速校准。被测控件无小于 44px 高、文字横向截断或整页横向溢出。另测 375px 页面可放大至 200%。未用真机测试。
- 在生产预览中用模拟记录逐一检查删除单条、清理今天以前、取消清空、两种清空、导出、首次恢复及刷新后状态。另建 7 次试算，完成 1 次复盘，清理剩余 6 条待办（含未展开项）后刷新，7 次原试算和 1 次有效复盘仍保留。

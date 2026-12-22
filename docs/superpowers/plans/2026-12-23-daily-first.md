# 日常复盘优先实施计划

> 使用 Superpowers subagent-driven-development。以 [设计](../specs/2026-12-23-daily-first-design.md) 为准。Vue + Pinia + Dexie，沿用现有模型与事务，不部署。

### 1. 记一次，确认一次

- [x] 在 tests/pages/CurvePage.test.ts 等覆盖唯一、冲突、已使用、低血糖、记录变化、跳过。先运行 npm test -- tests/pages/CurvePage.test.ts 观察失败。基于 src/components/LogBg.vue 和 src/stores/quickReview.ts 实现唯一匹配后确认及事务复核，复跑。

### 2. 三餐及趋势

- [x] 在 tests/ui/dailyTrends.test.ts 先测试餐次、版本、天数、样本量和前后两段，再在 src/ui/dailyTrends.ts 实现描述性统计，复跑对应 npm test。低血糖不被平均值掩盖。

### 3. 每日入口和我的系数

- [x] 在 tests/pages/ReviewPage.test.ts、tests/components/ReviewInsights.test.ts 测试下一步、可复用、风险优先和数据联动。扩展 src/stores/reviews.ts 返回全部试算与最近手记。在 ReviewPage.vue 和 ReviewInsights.vue 展示简明状态和下一步，专项按需进入。复跑测试。

### 4. 交付验证

- [x] 更新页内帮助和 docs/user-guide.md，核对设计和规则，运行 npm test、npm run build、git diff --check，以隔离数据验证窄屏操作和关键交互。

## 验收结果

- 62 个测试文件的 960 项测试通过。生产构建和差异空白检查通过。构建仍有两个 JavaScript 分包超过 500 kB 的提示。
- 使用全新浏览器环境和示例数据，分别在 320、375、430 像素屏宽验证手记、快捷和详细复盘、跨期三餐、专项入口和返回、低血糖优先提示、历史定位以及新读数与旧试算冲突。所检界面无横向溢出，按钮和输入区高度不低于 44 像素。
- 在 375 像素模拟手机中验证候选观察、核对与恢复版本，以及待办清理、导出、两种清空范围和备份恢复。没有修改本人数据或部署应用。上述结果只验证软件行为，未做临床验证。

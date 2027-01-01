# 血糖试算开发指南

本指南适用于整个仓库。Codex 直接读取本文件，Claude Code 通过 `CLAUDE.md` 引入。修改共同约定时只更新这里。

## 项目是什么

「血糖试算」：给一位 LADA（1.5 型、脆性）使用者自用的胰岛素与血糖试算 H5 / PWA。打针前输入当前血糖、准备打的剂量、准备吃的和运动，预测未来几小时的血糖并给出吃多少、打多少的参考。纯前端：数据只存在本机 IndexedDB，没有服务器、没有账号。界面全中文，血糖单位 mmol/L。这不是医疗器械。

面向使用者的功能说明见 [docs/user-guide.md](docs/user-guide.md)。

## 常用命令

在仓库根目录使用 npm。推荐 Node.js 24 LTS（24.15.0 或更高的 24.x 版本）。新工作区用 `npm ci --cache .npm-cache` 按锁文件安装依赖，避免全局缓存的权限问题。已有可用依赖时可直接运行下列命令。

```bash
npm run dev                                   # 开发服务器（Vite）
npm test                                      # 全部测试（vitest run）
npm test -- tests/engine/predict.test.ts      # 跑单个文件
npm test -- -t "部分测试名"                    # 按名字筛选
npm run build                                 # vue-tsc -b 类型检查 + vite build（含 PWA service worker）
npm run preview                               # 本地预览已构建的 dist/，默认端口 4173
```

- 改代码时先跑相关测试，交付前运行 `npm test` 和 `npm run build`。没有 lint 脚本。`vue-tsc -b` 检查 `src/` 和 `vite.config.ts`，**不检查 `tests/`**。
- 仅在用户要求部署时运行 `npm run deploy`。它会先清空 `~/static/bg/` 再复制构建结果。部署和手机局域网预览见 [README.md](README.md)。
- 旧的 spec / plan 里提到的 `npm run build:html`（单文件 HTML 打包）已经弃用。
- spec / plan 里写的「现有 N 个测试保持通过」是当时的数字，以 `npm test` 实际结果为准。

## 架构

分层，依赖只能往下走：

```
pages/ components/   Vue 页面和组件（Vant 4 + ECharts）
ui/                  纯函数的展示逻辑：文案拼装、图表 option、分组（可单测，不碰数据库）
stores/              Pinia：profile、records、trial、cgm、calibrate
data/                Repository 接口 + Dexie 实现、备份、内置食物库
engine/              纯 TS 计算引擎：无 Vue、无 IO、无 Date.now()，时间一律从参数传入
```

### 计算引擎（src/engine）

- **`predict()` 是唯一的血糖模型**。BG(t) = 起点 + 趋势动量 + 碳水吸收 − 短效作用 + 长效偏差 + 运动影响 + 早上会升。试算页、建议搜索、曲线页都调用它，不要另写一套模型。
- **判断会不会低血糖一律用 `lowestPoint(prediction)`**（predict.ts），不要直接用 `prediction.min`：启用「早上会升」后，`prediction.withoutDawn` 是按「今早没升」重算的一条曲线（趋势向上又在会升的时段里时，箭头也去掉），`lowestPoint` 返回的就是它的最低点。剂量建议、碳水建议、运动前补糖、低血糖提示都按它判断；看会不会偏高、终点落在哪，仍用含这一项的曲线；只有 `adviseCarbs` 判断 `timingMismatch`（这餐是不是吸收太慢）时看没升的终点，早上自己升的不算。
- **`runTrial()`**（trial.ts）负责编排试算：校验输入 → 区分历史和计划的剂量、餐、运动 → `predict` → `assessSafety` → 建议。返回值有 `needBg` / `invalid` / `blocked`（当前已低血糖）/ `ok` 四种状态。
- **建议是反复跑 `predict` 搜出来的**（advise.ts）：碳水每步 5 克，剂量每步一个笔刻度。所以 `predict` 的性能很重要：试算页每次输入变化都会重算几十次。运动部分用预先建好的累计表（`exerciseEffectFn`）。
- **长效是「偏差模型」**（basal.ts）：按时打的长效对预测的影响为 0，只有漏打、晚打、多打才让曲线偏移。没记录的长效默认按习惯时间打过（`withAssumedBasal`）。只有用户当天点了「还没打」（`meta.basalReminderDismissedOn`）才按漏打计算。
- **运动 = 胰岛素作用放大**（exercise.ts）：运动期间和结束后，把身上胰岛素的作用乘上一个倍率，倍率随时间衰减。没有「消耗了多少克糖」这种模型。
- **timeline.ts** 给曲线页用：最近 24 小时里每条血糖记录都是一个锚点，从每个锚点用 `predict` 推到下一个锚点，再拿推算值和实际值比误差。窗口内最新的动态血糖仪（CGM）读数只在没有手记血糖或比最后一条手记更新时成为最后一个锚点，不参与手记血糖的误差统计。
- **每一餐的碳水系数用 `mealIcr(meal, params)` 取**（params.ts）：吃饭时间在 04:00–10:59 的用 `icrBreakfast`，没设就用 `icr`；早餐时间的快糖（吸收不超过 60 分钟）和低血糖时记下的食物（餐记录上的 `forLow`，由 `logTreatment` 写入）取两个里较大的，免得高估补糖后的回升。从系数版本取 `Params` 用 `paramsOf`，不要手拼 `{ icr, isf }`，会丢掉早餐系数和「早上会升」。
- **「早上会升」（`dawn`）是早上不吃不打也会升的那部分**（dawn.ts、dawnTest.ts、dawnReview.ts，[设计](docs/superpowers/specs/2026-12-27-dawn-rise-design.md)）。存的是「从某个时刻起到测完还会升多少」（`DawnRise.points`，只会越来越少，最后是 0，合起来最多按 4.0 算），`dawnRiseFn` 把它加进 `predict`，趋势向上时前 30 分钟不加（箭头已经算过）。几条硬规矩：
  - **只能测出来，不能手填。** 专项校准第 2 步测两个早上（`mergeDawn` 按升得少的合起来），条件都满足才出现「启用」按钮（`dawnState`）。
  - **日常复盘只能改小或停用**（`adviseDawn`），永远不会往上加；要改大只能重新测、重新满足全部启用条件。
  - **改长效习惯（种类、时间、单位）和重新走首次设置会停用它，恢复历史版本不带回它**，否则绕过启用条件。
  - **一个版本里不能同时有 `dawn` 和 `icrBreakfast`**，保存和导入备份都查（`checkDawn`）。启用后早餐和全天用同一个碳水系数。
  - 照第 2 步或复盘的建议启用、改大、改小、停用，走 `calibrate` store 的 `saveDawn`（`stores/dawn.ts` 的 `writeDawn`），在事务里按最新记录重算，和他确认的不一样就不存。设置里点「停用」走 `profile` store 的 `setParams`（只能原样带着或停用，不能改数），改长效习惯走 `updateProfile`，重新设置走 `completeSetup`。
- **breakfastIcr.ts** 是早餐系数的推荐规则（`adviseBreakfastIcr`，限制都在 `BREAKFAST_RULES`）。从复盘记录里挑样本、写卡片文案在 `src/ui/breakfast.ts`（`breakfastReport`、`breakfastText`）。保存走 `calibrate` store 的 `adoptBreakfast`，在事务里按最新记录重算，不一样就不存。
- **calibrate.ts** 是专项校准（`/calibrate`）的计算：看长效稳不稳、看早上会升多少（dawnTest.ts）、测碳水系数、测敏感系数四种测试，算出系数的范围和建议值。第 1 步改在下午测（11:00 以后开始，`CALIB.afternoonHour`），上午升高解释不了长效；启用「早上会升」只认下午通过的那次（`afternoonBasal`）。第 3、4 步可以直接测，不用先过第 1 步（使用者的选择）；只有第 1 步测过、没通过时才挡（`basalFailed`），也不给建议。这两步要避开会升的时段（`riseWindow`），没测过早上会不会升的，11:00 以前都不能测、测了也不算（`riseBefore`）：早上升了会把系数算小，变成建议多打。测试剂量要先在两个系数都放大 1.5 倍的假设下通过 `predict` 的低血糖校验。系数往小改（多打胰岛素）一次最多 25%，幅度以这批测试开始前的版本为准，之后调大过的按调大后的算。测的是全天系数：设了早餐系数时，早餐时间的定量餐不算进去，候选也沿用现在的早餐系数。
- 胰岛素目录在 insulins.ts，用户在设置里改的曲线参数通过 `resolveCatalog(overrides)` 叠加上去。判断一针是短效还是长效，一律看 `catalog[id].role`。

### 数据层（src/data）

- 页面和 store 只通过 `useRepository()` 访问数据。`main.ts` 用 `setRepository(new DexieRepository(new AppDB()))` 注入，测试里注入 `freshRepo()`。不要在页面里直接 import Dexie 表。
- 有两套版本号，别混：Dexie 的 `this.version(n)`（db.ts，目前到 4）管 IndexedDB 结构；`SCHEMA_VERSION`（schema.ts，目前是 6）管备份文件格式。
- 给记录加字段时，要一起改：`schema.ts` 的类型、需要索引时 `db.ts` 加新 version、`repo.ts` 里导入备份用的 `isXxxRecord` 校验（旧备份没有这个字段也必须能导入）、对应的备份测试。
- CGM 读数（`cgm` 表）**不进备份**，也不出现在记录页、复盘、试算里，只在曲线页用。早餐系数和「早上会升」的推荐也不能用它。
- 一次「确认并记录」会在一个 `repo.transaction` 里写入剂量、餐、运动、血糖和试算快照（TrialRecord）。TrialRecord 用 doseId / mealId / bgId / exerciseId 关联这几条记录，记录页靠这些 id 把同一次试算的记录归成一张卡片。
- 选好的食物用 `PickedFood`（`src/data/foods.ts`）：碳水只按 `portions` 算，`grams` 只记住用户按克填的数。改 `gramsPerPortion` 时要同时核对 `weighNote`（称的是生重还是熟重、去不去皮），填错会让碳水差几倍。
- 内置食物在 `src/assets/foods.json`。数值必须有出处（《中国食物成分表》等，写在 `source` 字段），不能编。吸收速度怎么分档写在 `src/data/foods.ts` 顶部的注释里。

### Store 与路由

- `profile`：设置、当前系数版本、胰岛素目录。预测用 `useProfileStore().targets`，它已计入校准期的上浮。不要直接读取 `useProfileStore().profile.targets`。
- `records`：只加载 [now − 72h, now + 60min] 的记录，作为预测的历史输入。往后 60 分钟是为了包含「15/30 分钟后吃」的计划餐。
- `calibrate`：专项校准的测试记录（`calibTests` 表，进备份）。开始一次测试时，血糖、剂量、餐和测试在一个事务里写入。
- `trial`：试算表单。`result` getter 实时调用 `runTrial`。血糖填了超过 15 分钟（`BG_STALE_MS`）后整张表单清空。
- 路由用 hash 模式，页面懒加载。`beforeEach` 在用户还没完成设置时跳到 `/setup`。分包加载失败时自动刷新一次（为了部署新版本后旧页面还能用）。

## 改代码时必须守住的规则

这些来自 `docs/superpowers/specs/` 里的设计文档，是使用者确认过的产品决定：

- **避免低血糖永远优先于落在理想区间。** 任何建议都必须先通过低血糖校验，校验不过就明说，不给数字。
- **建议一律给范围**（「70–80 克」「4–5 单位」），不给单个看起来很精确的数。推算出来的数都写「约」「估计」「预计」。早餐系数卡片还会给一个可以直接保存的数，取打得较少的一头，有范围时一起写出来（[设计](docs/superpowers/specs/2026-12-26-breakfast-icr-design.md)第 5 节，使用者确认过）。
- **应用不能自己改系数。** ICR/ISF、早餐系数和「早上会升」只在用户确认后保存为新的 `ParamVersion`，每次试算快照记下当时用的版本。只有早餐系数和「早上会升」能从日常复盘订正（「早上会升」只能改小或停用），全天系数和敏感系数不能。
- **早餐系数说过「少打」或「不用多打」之后，同一批记录不能再得出多打的建议**，换系数版本、改设置再换回来也一样（`ratiosToAvoid`）。说过「先不用设 / 先不用改」之后，只改一样设置也不能又按研究给起点，研究的起点只给近 60 天没有早餐记录的人（`recordedDays`），或者现用设置下已有 3 天以上记录、而且明显偏高的人。改推荐规则时要守住这两条，并补测试。
- 不给长效剂量调整建议。
- 曲线页的推算值不能传给试算页用来算剂量；CGM 读数不能混进用户自己记的血糖。
- 文案用简单直白的中文。计划卡片的文案集中在 `src/ui/planSummary.ts`（`ADVICE_COPY` 等），早餐系数卡片的在 `src/ui/breakfast.ts`，「早上会升」在专项校准页的文字在 `src/ui/dawnText.ts`、复盘卡片的在 `src/ui/dawn.ts`，免责声明在 `src/copy.ts`。
- 布局要在 375px 宽的屏幕上能用，可点区域至少 44px 高。
- iOS 上 Safari 和「添加到主屏幕」打开的应用数据各存一份（`src/platform.ts`），涉及存储或安装引导时要考虑这一点。

## 测试约定

- `engine/` 每个函数都要有单元测试，安全规则每条都要有。
- 页面和组件测试在文件第一行写 `// @vitest-environment happy-dom`（默认环境是 node）。`tests/setup.ts` 加载了 fake-indexeddb。每个测试用 `setRepository(freshRepo())` 换一个新数据库。
- 时间用 `vi.useFakeTimers({ toFake: ['Date'] })` 加 `vi.setSystemTime(...)` 固定住，日期都用本地时间构造。
- Vant 的弹窗和 toast 用 `vi.mock('vant', ...)` 替换成 `vi.fn()`（写法见 `tests/pages/RecordsPage.test.ts`）。
- 测试大量断言界面上的中文原文。改文案时要同步改测试。

## 工作流程

- 新功能先在 `docs/superpowers/specs/` 写设计文档（中文：为什么、目标、不做、反目标、方案对比、使用者的选择），再在 `docs/superpowers/plans/` 写实现计划，然后用 TDD 实现。
- 提交信息用英文 conventional commits，例如 `feat(records): ...`、`fix(cgm): ...`、`test(cgm): ...`。

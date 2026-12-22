# 血糖试算

个人使用的胰岛素与血糖试算 H5 / PWA。打短效之前，输入当前血糖、准备打的剂量、准备吃的东西和运动，预测未来几小时的血糖曲线，并给出「这个剂量吃多少碳水」「这顿饭打几个单位」的参考范围。

> ⚠️ 本应用是个人参考工具，**不是医疗器械**。预测和建议来自估算模型，可能与实际有较大差异，不能替代医生的诊断和治疗建议。调整胰岛素剂量（尤其是长效）请遵医嘱。

📖 **使用说明：[docs/user-guide.md](docs/user-guide.md)**

## 功能

| 页面 | 做什么 |
|---|---|
| **试算** | 填血糖、趋势、剂量、食物、运动，实时看预测曲线、安全提示和调整建议，确认后一次记下所有记录 |
| **曲线** | 按记录推算过去 12 小时到未来 6 小时的血糖，标出每个读数和推算的落差；可以订正，也可以粘贴导入动态血糖仪数据来对比 |
| **记录** | 按天、按「次」查看打针、吃饭、运动、血糖，可以补记、修改、删除 |
| **复盘** | 试算约 3 小时后填实际血糖，统计预测的平均误差 |
| **设置** | 系数（带版本历史）、快速校准、目标值、用药习惯、食物库、胰岛素曲线、备份导入导出 |

计算时会考虑：

- **短效**：之前打的、还没起完作用的剂量都会叠加进来
- **长效**：按时打的对预测没有影响，漏打、晚打、多打会让曲线偏移
- **食物**：内置 140 种中式食物，数据依据《中国食物成分表》，按吸收速度分四档；油多、肉多的菜会让整餐吸收变慢
- **运动**：走路、慢跑、擦地、椭圆机。运动期间和之后十几个小时，胰岛素作用会变强
- **趋势**：动态血糖仪的升降箭头会影响接下来约 30 分钟的预测

设计上的原则：

- **避免低血糖优先于落在理想区间**：任何建议都要先通过低血糖校验，校验不过就明说，不给数字
- **只给范围**：建议一律是范围（如「70–80 克」「4–5 单位」），不给一个看起来很精确的单个数
- **应用不会自己改系数**：系数只能由用户确认修改，每次修改都保存为新版本
- **不建议调整长效剂量**

## 数据与隐私

- 纯前端，没有服务器、没有账号。所有数据存在本机浏览器的 IndexedDB 里，不会上传。
- 换手机、清除浏览器数据会丢失数据，请在「设置 → 复盘与备份」里定期导出 JSON 备份。
- iPhone 上 Safari 和「添加到主屏幕」打开的应用各存一份数据，互不相通，请固定用一个入口。

## 快速开始

需要 Node.js 22.12 或更高版本。

```bash
npm install
npm run dev        # 开发服务器
npm test           # 运行全部测试
npm run build      # 类型检查 + 构建到 dist/
npm run preview    # 预览构建结果（端口 4173）
```

想在手机上试用：运行 `npm run preview -- --host`，然后在同一 Wi-Fi 下的手机浏览器里打开 `http://电脑的局域网IP:4173`。

只跑一部分测试：

```bash
npx vitest run tests/engine/predict.test.ts   # 单个文件
npx vitest run -t "测试名里的关键词"            # 按名字筛选
```

## 部署

`npm run build` 生成的 `dist/` 是纯静态文件，上传到任何支持 HTTPS 的静态托管即可（GitHub Pages、Cloudflare Pages、Netlify、对象存储等）。

### 部署到自己的服务器

把代码放到服务器上，在项目目录里执行（第一次先 `npm install`）：

```bash
npm run deploy                  # 构建，清空 ~/static/bg/，再把 dist/ 里的文件复制进去
SKIP_BUILD=1 npm run deploy     # 不重新构建，直接复制现有的 dist/
```

- 脚本在 [scripts/deploy.sh](scripts/deploy.sh)，`~/static/bg/` 不存在会自动创建。
- **复制前会删掉 `~/static/bg/` 里原有的全部文件**，不要在这个目录里放别的东西。
- 部署时还开着的旧页面如果要加载已被删掉的分包，会自动刷新一次换成新版本。
- 让 Web 服务器（nginx 等）把 `~/static/bg/` 用 HTTPS 对外提供即可。

### 注意事项

- 用的是相对路径（`base: './'`）和 hash 路由，部署在子目录下也能用，不需要配置服务器重写规则。
- **必须是 HTTPS**（`localhost` 除外），浏览器才会启用 Service Worker，离线缓存和「添加到主屏幕」才能完整生效。
- 发布新版本后，Service Worker 会在后台自动更新，下次打开就是新版本。如果还开着的旧页面要加载的文件已经不存在，会自动刷新一次。

## 技术栈

Vue 3 · TypeScript · Vite · Vant 4 · Pinia · Vue Router · ECharts（vue-echarts）· Dexie（IndexedDB）· vite-plugin-pwa · Vitest + happy-dom + fake-indexeddb

## 项目结构

```
src/
  engine/      纯 TypeScript 计算引擎：胰岛素作用曲线、碳水吸收、预测、建议、安全规则、运动、长效偏差
  data/        数据访问层（Repository 接口 + Dexie 实现）、备份、食物库
  stores/      Pinia：profile（设置与系数）、records（记录）、trial（试算）、cgm（血糖仪数据）
  ui/          纯函数的展示逻辑：卡片文案、图表配置、记录分组
  pages/       五个页面 + 首次设置向导
  components/  图表、食物选择、输入组件
  assets/foods.json  内置食物库（每条都有数据来源）
tests/         与 src 对应的单元测试和页面测试
docs/
  user-guide.md          使用说明
  superpowers/specs/     各功能的设计文档
  superpowers/plans/     各功能的实现计划
```

页面和 store 只通过 Repository 接口读写数据，不直接访问 IndexedDB。计算引擎是纯函数，不依赖 Vue，也不读当前时间，所以每个函数都可以单独测试。

## 预测模型

```
血糖(t) = 当前血糖
        + 趋势动量（30 分钟内）
        + 碳水升糖系数 × Σ 每餐碳水 × 吸收比例的变化
        − 敏感系数 × Σ 每针短效 × 剩余作用比例的变化
        + 长效相对平时的偏差
        + 运动带来的额外降糖
```

- 碳水系数（ICR）和敏感系数（ISF）默认按每日胰岛素总量估算：速效用 500 / 100 规则，常规胰岛素 R 用 450 / 83 规则。可以改成医生给的数值。
- 碳水升糖系数 = ISF / ICR。
- 建议的计算方法：反复调整碳水量（每次 5 克）或剂量（每次一个笔刻度）重新预测，直到预测终点落进理想区间、最低点不低于安全下限为止。

完整的设计和取舍见 [docs/superpowers/specs/](docs/superpowers/specs/)，最早的一份是 [2026-12-06-insulin-glucose-h5-design.md](docs/superpowers/specs/2026-12-06-insulin-glucose-h5-design.md)。

## 开发约定

- 新功能先在 `docs/superpowers/specs/` 写设计文档，再在 `docs/superpowers/plans/` 写实现计划，然后测试先行实现。
- `src/engine/` 的每个函数、每条安全规则都要有单元测试。
- 界面文案用简单直白的中文，推算出来的数一律写「约」「估计」。
- 提交信息用英文 conventional commits，例如 `feat(records): ...`、`fix(cgm): ...`。
- 给 Claude Code 的项目说明在 [CLAUDE.md](CLAUDE.md)。

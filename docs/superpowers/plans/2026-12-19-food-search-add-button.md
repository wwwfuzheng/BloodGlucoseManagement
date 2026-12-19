# 选食物「＋ 加入」Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 选食物的每条搜索结果（和低血糖弹窗的快速升糖列表）右边显示一个蓝色胶囊「＋ 加入」，让人一眼看出要点。

**Architecture:** 只改 `FoodPicker.vue` 的结果按钮模板和样式；加号图标加进现有的 `ActionIcon.vue`（新名字 `add`）。行为、数据、搜索逻辑都不动。

**Tech Stack:** Vue 3 + Vant 4，vitest + @vue/test-utils（happy-dom）。

**Spec:** `docs/superpowers/specs/2026-12-19-food-search-add-button-design.md`

## Global Constraints

- 不加「下面是搜索结果……」这类提示文字。
- 整条 `.match` 仍是一个 `<button>`，至少 44px 高；`.add-tag` 只是按钮里的视觉部分，不是单独的按钮。
- 375px 宽下长名字在左边换行，`.add-tag` 不换行、不被压缩（`white-space: nowrap; flex-shrink: 0`）。
- 颜色只用 `src/style.css` 里已有的变量：`--c-primary`、`--c-primary-bg`、`--c-primary-text`、`--c-card`。
- 图标画法和 `ActionIcon` 里的铅笔、垃圾桶一致：24 的 viewBox、`stroke="currentColor"`、线宽 1.8、圆头、`aria-hidden="true"`。

## Review Focus

- 名字很长（如「番茄酱（瓶装挤的，番茄沙司）」）加上别名提示时，375px 下「＋ 加入」仍完整显示在右边，不被挤出卡片：靠 flex 布局，实现后在 375px 实际看一眼。
- 点名字区域（不是标签）也能加入：测试点 `.match` 本身。
- 快速升糖列表（不打字）也有「加入」：测试覆盖。
- 已有测试用 `text().startsWith(名字)` 找结果：「加入」要放在名字后面，不能放前面。
- 读屏读出的是「名字 份量 加入」：图标 `aria-hidden`，不加 aria-label。

---

### Task 1: 结果按钮加「＋ 加入」

**Files:**
- Modify: `src/components/ui/ActionIcon.vue`（`name` 加 `'add'`）
- Modify: `src/components/FoodPicker.vue`（结果按钮模板和样式）
- Modify: `docs/user-guide.md:153`
- Test: `tests/components/ui.test.ts`、`tests/components/FoodPicker.test.ts`

**Interfaces:**
- Produces: `ActionIcon` 的 `name` 类型变成 `'edit' | 'delete' | 'add'`；`add` 画一个加号（`M12 5v14M5 12h14`）。

- [ ] **Step 1: 写失败的测试**

`tests/components/ui.test.ts` 里把现有 ActionIcon 测试的循环改成 `['edit', 'delete', 'add']`，并断言三者 html 两两不同。

`tests/components/FoodPicker.test.ts` 新增：

```ts
it('every search result shows a 加入 tag, and tapping anywhere on the row adds it', async () => {
  const w = mount_()
  await w.find('input').setValue('甲')
  const rows = w.findAll('.match')
  expect(rows.length).toBe(4)
  for (const r of rows) {
    expect(r.element.tagName).toBe('BUTTON')
    const tag = r.find('.add-tag')
    expect(tag.text()).toBe('加入')
    expect(tag.find('svg.action-icon').attributes('aria-hidden')).toBe('true')
    expect(r.text().endsWith('加入')).toBe(true)
  }
  await rows[0].find('.match-main').trigger('click')
  expect((w.emitted('update:modelValue')![0][0] as { food: Food }[]).map(i => i.food.id)).toEqual(['b'])
})
it('quick foods also show the 加入 tag', () => {
  const cola = mk('cola', '可乐', { category: '快速升糖' })
  const w = mount(FoodPicker, { props: { foods: [cola], quick: [cola], modelValue: [] }, global: { plugins: [Vant] } })
  expect(w.find('.match .add-tag').text()).toBe('加入')
})
```

（`'甲'` 搜出的第一条是主食组的「甲主食」，id `b`。）

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run tests/components/FoodPicker.test.ts tests/components/ui.test.ts`
Expected: 新测试 FAIL（找不到 `.add-tag` / ActionIcon 没有 `add`）。

- [ ] **Step 3: 实现**

- `ActionIcon.vue`：加 `add` 分支。
- `FoodPicker.vue`：`.match` 里分成 `<span class="match-main">`（名字、份量 small、别名 small，原样）和 `<span class="add-tag"><ActionIcon name="add" />加入</span>`。
- 样式：`.match` 改为 `display: flex; align-items: center; gap: 8px`；`.match-main { flex: 1; min-width: 0 }`；`.add-tag` 胶囊（`border-radius: 999px`、`padding: 4px 10px 4px 8px`、`background: var(--c-primary-bg)`、`color: var(--c-primary-text)`、14px、`font-weight: 500`、`display: inline-flex; align-items: center; gap: 2px`、`white-space: nowrap; flex-shrink: 0`）；`.add-tag .action-icon { width: 16px; height: 16px }`；`.match:active { border-color: var(--c-primary); background: var(--c-primary-bg) }`、`.match:active .add-tag { background: var(--c-primary); color: var(--c-card) }`；`transition` 120ms。
- `docs/user-guide.md:153`：「选食物」一句改为写明搜出来后点那一条（右边有「＋ 加入」）才会加进去，再调整份数。

- [ ] **Step 4: 跑测试确认通过，全量和类型检查**

Run: `npm test` → 全部 PASS
Run: `npm run build` → 无类型错误

- [ ] **Step 5: 375px 实际看一眼**

开发服务器下用 375px 宽打开试算页「选食物」，搜「番茄酱」和「饭」，截图确认标签在右边、长名字换行、按下有反馈。

- [ ] **Step 6: Commit**

```bash
git add src/components/ui/ActionIcon.vue src/components/FoodPicker.vue docs/user-guide.md tests/components/ui.test.ts tests/components/FoodPicker.test.ts docs/superpowers/specs/2026-12-19-food-search-add-button-design.md docs/superpowers/plans/2026-12-19-food-search-add-button.md
git commit -m "feat(foods): a ＋ 加入 tag on every food search result"
```

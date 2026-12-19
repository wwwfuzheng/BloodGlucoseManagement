# 记录页修改、删除图标 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every record line on the 记录 page gets two hand-drawn line icons on the right: ✎ opens the editor for that record, 🗑 deletes it after the existing confirm dialog.

**Architecture:** A small presentational SVG component `ActionIcon.vue` (same drawing style as `TabIcon.vue`). `RecordsPage.vue` replaces each text 「删除」 button with an icon-only `.item-delete` button and adds an icon-only `.item-edit` button before it. Both buttons carry an `aria-label`. Clicking the line's text still opens the editor. No change to data, stores or the edit form.

**Tech Stack:** Vue 3.5 + TypeScript, Vant 4, Vitest + @vue/test-utils (UI tests start with `// @vitest-environment happy-dom`).

**Spec:** `docs/superpowers/specs/2026-12-19-record-edit-icons-design.md`

## Global Constraints

- Icons: `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="1.8"`, `stroke-linecap="round"`, `stroke-linejoin="round"`, `aria-hidden="true"` (same as `TabIcon.vue`). Rendered at 20×20.
- Each icon button is at least 44×44 and coloured `var(--c-text-3)`.
- Buttons contain only the icon, with no visible text. `aria-label` is `'修改 ' + label(row)` / `'删除 ' + label(row)`.
- Review-source glucose (`source === 'review'`) shows neither button. Tapping it still toasts `复盘记录请在复盘页查看`.
- The edit sheet's full-width text 「删除」 button (`.form-delete`) stays as it is.
- At 375px wide there is no horizontal scroll: the text side shrinks and wraps (`min-width: 0`), and the buttons never shrink (`flex: none`).

## Review Focus

- A card's ✎ opens the editor for *its own* line (meal line → meal form), not the first record in the card. The test is in Task 2.
- ✎ and 🗑 on the same line must be distinguishable for screen readers, and both names must include the record text. The test is in Task 2.
- A review-source single row must show neither icon, so it cannot be deleted by mistake. The test is in Task 2.
- A long meal line such as 「40 克（米饭、苹果、牛奶、面包）」 at 375px must wrap the text, not push the icons off-screen. This is a manual check in Task 2, Step 6, because happy-dom does not lay out.
- The 🗑 on a card still removes only that line's record. The existing test `every item in a card has its own 删除…` covers this; adjust only its selectors.

---

### Task 1: ActionIcon component

**Files:**
- Create: `src/components/ui/ActionIcon.vue`
- Test: `tests/components/ui.test.ts`

**Interfaces:**
- Produces: `<ActionIcon name="edit" | "delete" />`, which renders one `<svg class="action-icon">` (20×20, attributes as in Global Constraints). Props: `{ name: 'edit' | 'delete' }`.

- [ ] **Step 1: Write the failing test** in `tests/components/ui.test.ts`:

```ts
it('ActionIcon draws a hidden line icon for edit and delete', () => {
  for (const name of ['edit', 'delete'] as const) {
    const svg = mount(ActionIcon, { props: { name } }).find('svg.action-icon')
    expect(svg.attributes('aria-hidden')).toBe('true')
    expect(svg.attributes('stroke')).toBe('currentColor')
    expect(svg.attributes('width')).toBe('20')
    expect(svg.findAll('path').length).toBeGreaterThan(0)
  }
  const edit = mount(ActionIcon, { props: { name: 'edit' } }).html()
  const del = mount(ActionIcon, { props: { name: 'delete' } }).html()
  expect(edit).not.toBe(del)
})
```

- [ ] **Step 2: Run it.** `npx vitest run tests/components/ui.test.ts -t ActionIcon`. It should FAIL because it cannot resolve `ActionIcon.vue`.

- [ ] **Step 3: Implement `ActionIcon.vue`** following the pattern of `TabIcon.vue`. `edit` is a pencil: a slanted body with a tip at the bottom-left, plus a short line across the top for the eraser end. `delete` is a trash can: a lid line, a small handle, a body that narrows slightly toward the bottom, and two vertical lines inside.

- [ ] **Step 4: Run the test again.** Same command; it should PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/ui/ActionIcon.vue tests/components/ui.test.ts
git commit -m "feat(ui): edit and delete line icons"
```

### Task 2: Icon buttons on every record line

**Files:**
- Modify: `src/pages/RecordsPage.vue`. In the template, change the two `.item-delete` buttons (the occasion `item-line` and the `single-card`) and add `.item-edit` next to each. In the styles, change `.item-delete` and add `.item-edit`.
- Modify: `tests/pages/RecordsPage.test.ts`
- Modify: `docs/user-guide.md` §6.3

**Interfaces:**
- Consumes: `ActionIcon` from Task 1. Also the existing `openEdit(r: Row)`, `remove(r: Row)`, `label(r: Row)`, `readOnly(r: Row)` and `singleRow(s: Single)` in `RecordsPage.vue`.

- [ ] **Step 1: Write the failing tests and update the old ones** in `tests/pages/RecordsPage.test.ts`. Add a helper next to `btn`:

```ts
const byLabel = (w: ReturnType<typeof mount>, label: string) => w.find(`button[aria-label="${label}"]`)
```

New tests:

```ts
it('a single row has 修改 and 删除 icon buttons named after the record', async () => {
  // saveDose d1 08:05 aspart 6 units (as in 'a single row shows 删除 next to it')
  const card = w.find('.single-card')
  expect(card.find('.item-edit').attributes('aria-label')).toBe('修改 08:05 门冬 6 单位')
  expect(card.find('.item-delete').attributes('aria-label')).toBe('删除 08:05 门冬 6 单位')
  expect(card.find('.item-edit svg.action-icon').exists()).toBe(true)
  expect(card.find('.item-delete svg.action-icon').exists()).toBe(true)
  expect(card.find('.item-edit').text()).toBe('')
  expect(card.find('.item-delete').text()).toBe('')
  await card.find('.item-edit').trigger('click')
  expect(w.find('.record-form h3').text()).toBe('编辑记录')
  expect((w.find('.f-units').element as HTMLInputElement).value).toBe('6')
})

it("a card line's 修改 opens the editor for that line's record", async () => {
  // seedOccasion(): bg + dose 5 units + meal 40 g 米饭
  const mealLine = w.findAll('.occasion .item-line').find(l => l.find('.item-meal').exists())!
  await mealLine.find('.item-edit').trigger('click')
  expect(w.find('.f-units').exists()).toBe(false)
  expect(w.find('.record-form').text()).toContain('米饭')
})
```

Update the existing tests:
- `deletes after confirmation…`: replace `btn(w, '删除')` with `byLabel(w, '删除 09:00 7.2 mmol/L')`. The dialog assertions stay unchanged.
- `adds, edits and deletes an exercise via 补记` (line ~165): find the delete button by its `aria-label` (`'删除 ' + the exercise row label`), or by `.single-card .item-delete`.
- `review-source glucose rows are read-only`: assert `w.find('.item-edit').exists()` and `w.find('.item-delete').exists()` are both `false`. This replaces `btn(w, '删除')`.
- `every item in a card has its own 删除…`: replace the `.text()` map of `['删除', '删除', '删除']` with an `aria-label` check. Each line's `.item-delete` label starts with `删除 `, and its `.item-edit` label starts with `修改 `.
- `a single row shows 删除 next to it`: fold it into the new single-row test above, or drop it.

- [ ] **Step 2: Run the tests.** `npx vitest run tests/pages/RecordsPage.test.ts`. The new and updated tests should FAIL because `.item-edit` is missing and `.item-delete` still has the text 删除.

- [ ] **Step 3: Implement the buttons in `RecordsPage.vue`.**
  - On each line, put `<button type="button" class="item-edit" :aria-label="'修改 ' + label(row)" @click="openEdit(row)"><ActionIcon name="edit" /></button>` before the delete button. The delete button's content becomes `<ActionIcon name="delete" />`.
  - In the single card, render both buttons only when `!readOnly(singleRow(it))`.
  - Styles: `.item-edit` and `.item-delete` get `flex: none; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; padding: 0; border: 0; background: none; color: var(--c-text-3)`. Add a few px of gap between the two, so the text side (`.occ-item` / `.record-row`, already `min-width: 0`) is what shrinks.

- [ ] **Step 4: Run the whole suite.** `npx vitest run tests/pages/RecordsPage.test.ts tests/components/ui.test.ts`, then `npm test`. Everything should PASS.

- [ ] **Step 5: Update `docs/user-guide.md` §6.3.** Replace the 「每一项右边有「删除」…」 bullet with one saying that each item has two icons on its right: a pencil (修改), which opens the same edit sheet as tapping the item, and a trash can (删除), which first asks to confirm and names the record. Change 「复盘时填的实际血糖标「复盘」，在记录页不能修改或删除。」 to say that those rows have no icons.

- [ ] **Step 6: Type-check and check by eye.** Run `npm run build`; it should end with no `vue-tsc` errors. Then run `npm run dev`, open `#/records` at 375×740, and add a meal of 4 foods through 补记. The text should wrap, both icons should stay fully visible, and there should be no horizontal scroll.

- [ ] **Step 7: Commit**

```bash
git add src/pages/RecordsPage.vue tests/pages/RecordsPage.test.ts docs/user-guide.md
git commit -m "feat(records): edit and delete icon buttons on every record"
```

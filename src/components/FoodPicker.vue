<script setup lang="ts">
import { computed, ref } from 'vue'
import { addPortion, byGrams, byPortions, type PickedFood } from '../data/foods'
import type { Food } from '../data/schema'
import { cleanDecimal } from '../ui/decimal'
import { vStepperLabel } from './ui/stepperLabel'
import ActionIcon from './ui/ActionIcon.vue'

// quick：搜索框为空时直接列出这些食物（低血糖时不用打字就能点选）
const props = defineProps<{ foods: Food[]; modelValue: PickedFood[]; quick?: Food[]; staples?: Food[] }>()
const emit = defineEmits<{ 'update:modelValue': [PickedFood[]] }>()

const query = ref('')
const matches = computed(() => {
  const q = query.value.trim()
  if (!q) return []
  const byName = props.foods.filter(f => f.name.includes(q))
  const byAlias = props.foods.filter(f => !f.name.includes(q) && (f.aliases ?? []).some(a => a.includes(q)))
  const customFirst = (list: Food[]) => [...list.filter(f => !f.builtin), ...list.filter(f => f.builtin)]
  return [...customFirst(byName), ...customFirst(byAlias)] // 名称命中在前，别名命中在后；各自内部自己加的食物在前
})
const ORDER = ['快速升糖', '主食', '菜', '调料', '水果', '奶', '零食', '其他']
const groups = computed(() => {
  if (!query.value.trim()) return props.quick?.length ? [{ name: '快速升糖', foods: props.quick, more: 0 }] : []
  const map = new Map<string, Food[]>()
  for (const f of matches.value) {
    const c = f.category ?? '其他'
    map.set(c, [...(map.get(c) ?? []), f])
  }
  // 每组最多 6 条，避免某一类把其他类挤掉
  return ORDER.filter(c => map.has(c)).map(c => ({ name: c, foods: map.get(c)!.slice(0, 6), more: Math.max(0, map.get(c)!.length - 6) }))
})
// 有快速列表时（低血糖弹窗），已选的放在列表上面：点了之后马上看得到，不用滚到十几个按钮下面
const sections = computed<('picked' | 'matches')[]>(() => (props.quick?.length ? ['picked', 'matches'] : ['matches', 'picked']))
function aliasHit(f: Food): string | undefined {
  const q = query.value.trim()
  return f.name.includes(q) ? undefined : (f.aliases ?? []).find(a => a.includes(q))
}
function add(food: Food) {
  const existing = props.modelValue.find(i => i.food.id === food.id)
  delete gramsText.value[food.id]
  emit('update:modelValue', existing
    ? props.modelValue.map(i => i === existing ? addPortion(i) : i)
    : [...props.modelValue, { food, portions: 1 }])
  query.value = ''
}
// 改数量永远不删整条，减到 0 也留着（按没吃算），要去掉点「移除」。
// 键盘输入时步进器会先给出 ''、'0.' 这类还没打完的值：先不改数量，否则步进器会把框里改成「0.0」，接着打不了字；
// 离开输入框时步进器自己补成数字（清空的补成 0），那时再更新。
function setPortions(index: number, v: number | string) {
  const n = typeof v === 'number' ? v : /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN
  // 步进器挂载时会把 1.333 这样的份数自己取整发一次，不是用户改的
  if (!(n >= 0) || n === byPortions(props.modelValue[index]!.food, props.modelValue[index]!.portions).portions) return
  replace(index, { ...props.modelValue[index]!, portions: n })
}
// 正在打的克数原样留着（''、'0.' 这类还没打完的值），否则输入框会被改写，接着打不了字
const gramsText = ref<Record<string, string>>({})
function replace(index: number, item: PickedFood) {
  emit('update:modelValue', props.modelValue.map((i, k) => k === index ? item : i))
}
function toGrams(index: number) {
  const { food, portions } = props.modelValue[index]!
  delete gramsText.value[food.id]
  replace(index, byGrams(food, Math.round(portions * food.gramsPerPortion!)))
}
function toPortions(index: number) {
  const { food, portions } = props.modelValue[index]!
  replace(index, byPortions(food, portions))
}
/** 称的是什么；自己加的食物没有写，就提醒和设置里填的一致 */
function weighNote(f: Food): string | undefined {
  return f.weighNote ?? (f.builtin ? undefined : `每${f.unit}按 ${f.gramsPerPortion} 克算，称法要和设置里填的一样，比如都按没煮的重量`)
}
function onGrams(index: number, e: Event) {
  const el = e.target as HTMLInputElement
  const text = cleanDecimal(el.value)
  if (el.value !== text) el.value = text
  const { food } = props.modelValue[index]!
  gramsText.value[food.id] = text
  replace(index, byGrams(food, Number(text) || 0)) // 清空按没吃算，这一行留着
}
// iOS 只有元素或祖先上有 touchstart 监听时才应用 :active。试算页的选食物不在弹窗里，挂个空监听，按下时的变色在 iPhone 上才出得来
function noop() {}
function remove(index: number) {
  delete gramsText.value[props.modelValue[index]!.food.id]
  emit('update:modelValue', props.modelValue.filter((_, k) => k !== index))
}
</script>

<template>
  <div class="food-picker" @touchstart.passive="noop">
    <van-search v-model="query" aria-label="搜索食物" placeholder="搜索食物，如 米饭" :clearable="true" />
    <slot v-if="!query.trim()" name="below-search" />
    <div v-if="query.trim() && !matches.length" class="more" role="status">没找到这种食物，换个名字或少输几个字试试。</div>
    <div v-if="!query.trim() && staples?.length" class="staples">
      <span>常吃</span>
      <button v-for="f in staples" :key="f.id" type="button" @click="add(f)">＋ {{ f.name }}</button>
    </div>
    <template v-for="sec in sections" :key="sec">
      <div v-if="sec === 'matches' && groups.length" class="matches">
        <template v-for="g in groups" :key="g.name">
          <div class="group-head" role="heading" aria-level="3">{{ g.name }}</div>
          <button v-for="f in g.foods" :key="f.id" type="button" class="match" @click="add(f)">
            <span class="match-main">
              {{ f.name }}<small>{{ f.portionDesc }}</small>
              <small v-if="aliasHit(f)" class="alias-note">含 {{ aliasHit(f) }}</small>
            </span>
            <span class="add-tag"><ActionIcon name="add" />加入</span>
          </button>
          <div v-if="g.more > 0" class="more">还有 {{ g.more }} 个，输入更具体的名字</div>
        </template>
      </div>
      <template v-if="sec === 'picked'">
        <div v-for="(it, i) in modelValue" :key="it.food.id" class="picked">
          <div class="name">
            {{ it.food.name }}
            <div class="portion">{{ it.food.portionDesc }}</div>
            <div v-if="it.food.hint" class="hint">{{ it.food.hint }}</div>
          </div>
          <button type="button" class="del" :aria-label="'移除' + it.food.name" @click="remove(i)">移除</button>
          <div class="amount">
            <div v-if="it.food.gramsPerPortion" class="unit-toggle" role="group" :aria-label="it.food.name + '按份还是按克'">
              <button type="button" :class="{ on: it.grams === undefined }" :aria-pressed="it.grams === undefined"
                @click="it.grams !== undefined && toPortions(i)">份</button>
              <button type="button" :class="{ on: it.grams !== undefined }" :aria-pressed="it.grams !== undefined"
                @click="it.grams === undefined && toGrams(i)">克</button>
            </div>
            <label v-if="it.grams !== undefined" class="grams">
              <input class="f-grams" type="text" inputmode="decimal" autocomplete="off" :aria-label="it.food.name + '重量（克）'"
                :value="gramsText[it.food.id] ?? it.grams" @input="onGrams(i, $event)">克
            </label>
            <template v-else>
              <van-stepper
                v-stepper-label="it.food.name + '份数'" :aria-label="it.food.name + '份数'" :long-press="false" :model-value="it.portions" :step="0.5" :min="0" :decimal-length="1" :integer="false"
                @update:model-value="(v: number | string) => setPortions(i, v)"
              />
              <span v-if="!it.food.gramsPerPortion">份</span>
            </template>
          </div>
          <div v-if="it.grams !== undefined && weighNote(it.food)" class="weigh-note">{{ weighNote(it.food) }}</div>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.food-picker :deep(.van-search) { padding: 6px 0 8px; --van-search-input-height: 48px; }
.food-picker :deep(.van-search__content) { border: 1px solid var(--c-field); background: white; border-radius: 10px; align-items: center; }
.food-picker :deep(.van-field__clear) { padding: 12px; margin: -10px; }
.staples { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 4px; }
.staples span { font-size: 16px; color: var(--c-text-2); }
.staples button { min-height: 46px; border: none; border-radius: 10px; color: var(--c-primary-text); background: var(--c-primary-bg); font-size: 17px; padding: 6px 12px; font-weight: 600; }
.matches { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }
/* 每条结果整条都是按钮；右边的「＋ 加入」只是让人看出这一条要点 */
.match {
  display: flex; align-items: center; gap: 8px; text-align: left; min-height: 44px; padding: 8px 8px 8px 12px;
  border: 1px solid var(--c-border); border-radius: 8px; background: var(--c-card); color: var(--c-text); font-size: 17px;
  transition: background-color 120ms, border-color 120ms; -webkit-tap-highlight-color: transparent;
}
.match-main { flex: 1; min-width: 0; }
.add-tag {
  display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; white-space: nowrap;
  padding: 4px 10px 4px 8px; border-radius: 999px; background: var(--c-primary-bg); color: var(--c-primary-text);
  font-size: 16px; font-weight: 500; line-height: 20px; transition: background-color 120ms, color 120ms;
}
.add-tag .action-icon { width: 16px; height: 16px; }
.match:active { border-color: var(--c-primary); background: var(--c-primary-bg); }
.match:active .add-tag { background: var(--c-primary); color: var(--c-card); }
.group-head { margin-top: 4px; font-size: 16px; color: var(--c-text-2); }
.hint { margin-top: 2px; font-size: 16px; color: var(--c-high-text); }
.more { font-size: 16px; color: var(--c-text-3); padding: 2px 4px; }
.portion { margin-top: 2px; font-size: 16px; color: var(--c-text-2); }
.match small { margin-left: 8px; color: var(--c-text-2); font-size: 16px; }
.match small.alias-note { color: var(--c-text-3); }
.picked { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; padding: 12px 0; border-bottom: 1px solid var(--c-border); }
.name { font-size: 18px; font-weight: 600; }
.amount, .weigh-note { grid-column: 1 / -1; }
.amount { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.unit-toggle { display: flex; }
.unit-toggle button { min-width: 46px; min-height: 46px; border: 1px solid var(--c-field); background: white; color: var(--c-text); font-size: 17px; }
.unit-toggle button:first-child { border-radius: 10px 0 0 10px; }
.unit-toggle button:last-child { border-radius: 0 10px 10px 0; border-left: 0; }
.unit-toggle button.on { background: var(--c-primary); border-color: var(--c-primary); color: white; font-weight: 600; }
.grams { display: flex; align-items: center; gap: 6px; }
.f-grams { width: 110px; min-height: 46px; padding: 6px 10px; border: 1px solid var(--c-field); border-radius: 10px; background: white; font-size: 21px; font-weight: 600; font-variant-numeric: tabular-nums; }
.weigh-note { font-size: 16px; color: var(--c-high-text); }
.portion, .hint { font-weight: 400; }
.del { align-self: start; border: 0; background: none; font-size: 16px; color: var(--c-hypo-text); min-width: 44px; min-height: 44px; }
</style>

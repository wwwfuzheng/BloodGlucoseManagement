<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Food, MealItem } from '../data/schema'
import { mealFromItems, type PickedFood } from '../data/foods'
import FoodPicker from './FoodPicker.vue'

export interface EatValue { items: MealItem[]; totalCarbs: number; absorptionMin: number }

const props = defineProps<{
  foods: Food[]; quick?: Food[]
  gramsAbsorptionMin?: number // 缺省 180
  initial?: { items: PickedFood[] } | { grams: number }
  hideTotal?: boolean // 总克数由外面显示（低血糖弹窗放在固定的底部）
}>()
const emit = defineEmits<{ change: [EatValue | undefined] }>()

const init = props.initial
const mode = ref<'food' | 'grams'>(init && 'grams' in init ? 'grams' : 'food') // 默认选食物；改按碳水克数记的那餐才直接打开碳水输入框
const picked = ref<PickedFood[]>(init && 'items' in init ? init.items : [])
const gramsText = ref(init && 'grams' in init ? String(init.grams) : '')

const value = computed<EatValue | undefined>(() => {
  if (mode.value === 'food') {
    const items = picked.value.filter(i => i.portions > 0)
    return items.length ? mealFromItems(items) : undefined
  }
  const t = gramsText.value.trim()
  const g = t === '' ? NaN : Number(t)
  if (!Number.isFinite(g) || g <= 0) return undefined
  return { items: [{ name: '手动记录', portions: 1, carbs: g }], totalCarbs: g, absorptionMin: props.gramsAbsorptionMin ?? 180 }
})
watch(value, v => emit('change', v), { immediate: true })
</script>

<template>
  <div class="eat-form">
    <template v-if="mode === 'grams'">
      <label class="line">碳水
        <span class="field"><input v-model="gramsText" class="f-carbs" inputmode="decimal" placeholder="克"><span class="suffix">克</span></span>
      </label>
      <div class="hint">填食物里含的碳水克数，不要填食物总重量。</div>
      <button type="button" class="text-link to-food" @click="mode = 'food'">改回选食物</button>
    </template>
    <template v-else>
      <FoodPicker v-model="picked" :foods="foods" :quick="quick">
        <template #below-search>
          <button type="button" class="text-link to-grams" @click="mode = 'grams'">知道碳水克数？直接填</button>
        </template>
      </FoodPicker>
      <div v-if="value && !hideTotal" class="hint">约 {{ value.totalCarbs }} 克碳水</div>
    </template>
  </div>
</template>

<style scoped>
.line { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin: 10px 0; font-size: 17px; color: var(--c-text); }
.line input { flex: 1; min-width: 0; min-height: 44px; box-sizing: border-box; padding: 6px 8px; font-size: 16px; border: 1px solid var(--c-border); border-radius: 8px; background: var(--c-card); color: var(--c-text); }
.field { flex: 1; display: flex; align-items: center; gap: 6px; min-width: 0; }
.suffix { font-size: 16px; color: var(--c-text-2); white-space: nowrap; }
.hint { padding: 4px 0 8px; color: var(--c-text-2); }
</style>

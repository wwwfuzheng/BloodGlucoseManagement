<script setup lang="ts">
import type { Trend } from '../engine/types'

/** 不传 modelValue 表示没记过趋势，一个都不选中 */
defineProps<{ modelValue?: Trend }>()
const emit = defineEmits<{ 'update:modelValue': [Trend] }>()
const OPTIONS: { value: Trend; arrow: string; word: string; text: string }[] = [
  { value: 'upFast', arrow: '↑↑', word: '快升', text: '快速上升' },
  { value: 'up', arrow: '↑', word: '上升', text: '上升' },
  { value: 'flat', arrow: '→', word: '平稳', text: '平稳' },
  { value: 'down', arrow: '↓', word: '下降', text: '下降' },
  { value: 'downFast', arrow: '↓↓', word: '快降', text: '快速下降' },
]
</script>

<template>
  <div class="trend" role="group" aria-label="血糖趋势">
    <button
      v-for="o in OPTIONS" :key="o.value" type="button" class="trend-btn"
      :class="{ active: modelValue === o.value }" :aria-label="o.text" :aria-pressed="modelValue === o.value"
      @click="emit('update:modelValue', o.value)"
    ><span class="arrow">{{ o.arrow }}</span><span class="word">{{ o.word }}</span></button>
  </div>
</template>

<style scoped>
.trend { display: flex; gap: 6px; width: 100%; }
.trend-btn {
  flex: 1 1 0; min-width: 0; min-height: 62px; gap: 4px; padding: 4px 0; border: 1px solid var(--c-field); border-radius: 10px;
  background: var(--c-card); color: var(--c-text); display: flex; flex-direction: column; align-items: center; justify-content: center;
}
.arrow { font-size: 21px; line-height: 1.2; }
.word { font-size: 16px; line-height: 1.2; }
.trend-btn.active { font-weight: 600; background: var(--c-primary); border-color: var(--c-primary); color: var(--c-card); }
</style>

<script setup lang="ts">
import type { Trend } from '../engine/types'

defineProps<{ modelValue: Trend }>()
const emit = defineEmits<{ 'update:modelValue': [Trend] }>()
const OPTIONS: { value: Trend; label: string; text: string }[] = [
  { value: 'upFast', label: '↑↑', text: '快速上升' },
  { value: 'up', label: '↑', text: '上升' },
  { value: 'flat', label: '→', text: '平稳' },
  { value: 'down', label: '↓', text: '下降' },
  { value: 'downFast', label: '↓↓', text: '快速下降' },
]
</script>

<template>
  <div class="trend" role="group" aria-label="血糖趋势">
    <button
      v-for="o in OPTIONS" :key="o.value" type="button" class="trend-btn"
      :class="{ active: modelValue === o.value }" :aria-label="o.text" :aria-pressed="modelValue === o.value"
      @click="emit('update:modelValue', o.value)"
    >{{ o.label }}</button>
  </div>
</template>

<style scoped>
.trend { display: flex; gap: 6px; }
.trend-btn {
  flex: 1; min-height: 44px; border: 1px solid #dcdee0; border-radius: 8px; background: #fff;
  font-size: 18px; color: #323233;
}
.trend-btn.active { background: #1989fa; border-color: #1989fa; color: #fff; }
</style>

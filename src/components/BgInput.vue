<script setup lang="ts">
import type { BgZone } from '../ui/planSummary'

defineProps<{ modelValue: string; zone?: BgZone; hideLabel?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()
/** 只保留数字和第一个小数点；逗号、中文逗号、句号当作小数点（2,5 → 2.5） */
function clean(raw: string): string {
  let seen = false
  return raw.replace(/[,，。]/g, '.').split('').filter(c => {
    if (c !== '.') return /\d/.test(c)
    if (seen) return false
    seen = true
    return true
  }).join('')
}
function onInput(e: Event) {
  const el = e.target as HTMLInputElement
  const v = clean(el.value)
  if (el.value !== v) el.value = v
  emit('update:modelValue', v)
}
</script>

<template>
  <div class="bg-input">
    <label v-if="!hideLabel" class="lbl" for="bg-field">当前血糖</label>
    <div class="line">
      <input
        id="bg-field" class="num" type="text" inputmode="decimal" placeholder="点这里填" autocomplete="off"
        :value="modelValue" @input="onInput"
      >
      <span class="suffix">mmol/L</span>
      <span v-if="zone" class="zone" :class="`z-${zone.level}`">{{ zone.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.lbl { display: block; font-weight: 600; margin-bottom: 6px; }
.line { display: flex; align-items: center; gap: 6px; padding: 6px 12px; min-height: 70px; border: 1.5px solid var(--c-field); border-radius: 12px; background: #f7faff; }
.line:focus-within { outline: 2px solid var(--c-primary); }
.num {
  flex: 1; min-width: 0; border: 0; background: transparent;
  font-size: 36px; font-weight: 650; line-height: 1.4; padding: 0; color: var(--c-text);
  font-variant-numeric: tabular-nums; outline: none;
}
.num::placeholder { color: var(--c-text-3); font-size: 22px; font-weight: 500; }
.suffix { color: var(--c-text-2); font-size: 16px; }
.zone { margin-left: 3px; padding: 4px 8px; border-radius: 9px; font-size: 16px; font-weight: 600; white-space: nowrap; }
.z-hypo { background: var(--c-hypo-bg); color: var(--c-hypo-text); }
.z-low { background: var(--c-low-bg); color: var(--c-low-text); }
.z-ok { background: var(--c-ok-bg); color: var(--c-ok-text); }
.z-high { background: var(--c-high-bg); color: var(--c-high-text); }
</style>

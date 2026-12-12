<script setup lang="ts">
import type { BgZone } from '../ui/planSummary'

defineProps<{ modelValue: string; zone?: BgZone }>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()
</script>

<template>
  <div class="bg-input">
    <label class="lbl" for="bg-field">当前血糖</label>
    <div class="line">
      <input
        id="bg-field" class="num" type="text" inputmode="decimal" placeholder="0.0" autocomplete="off"
        :value="modelValue" @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
      >
      <span class="suffix">mmol/L</span>
      <span v-if="zone" class="zone" :class="`z-${zone.level}`">{{ zone.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.lbl { display: block; font-size: 14px; color: var(--c-text-2); }
.line { display: flex; align-items: baseline; gap: 8px; min-height: 56px; }
.num {
  width: 130px; min-width: 0; border: 0; border-bottom: 2px solid var(--c-border); background: transparent;
  font-size: 40px; font-weight: 600; line-height: 1.3; padding: 0; color: var(--c-text);
  font-variant-numeric: tabular-nums; outline: none; border-radius: 0;
}
.num:focus { border-bottom-color: var(--c-primary); }
.suffix { color: var(--c-text-2); font-size: 14px; }
.zone { align-self: center; margin-left: auto; padding: 2px 10px; border-radius: 999px; font-size: 14px; font-weight: 600; }
.z-hypo { background: var(--c-hypo-bg); color: var(--c-hypo-text); }
.z-low { background: var(--c-low-bg); color: var(--c-low-text); }
.z-ok { background: var(--c-ok-bg); color: var(--c-ok-text); }
.z-high { background: var(--c-high-bg); color: var(--c-high-text); }
</style>

<script setup lang="ts">
import type { Warning } from '../engine/safety'

defineProps<{ warnings: Warning[] }>()
</script>

<template>
  <div v-if="warnings.length" class="warnings">
    <div v-for="w in warnings" :key="w.code" class="warning" :class="w.level" role="alert">
      <span class="icon">{{ w.level === 'yellow' ? '⚠' : '⛔' }}</span>{{ w.message }}
    </div>
  </div>
</template>

<style scoped>
.warnings { display: flex; flex-direction: column; gap: 8px; margin: 12px 0; }
.warning { padding: 10px 12px; border-radius: 8px; font-size: 15px; line-height: 1.4; }
.icon { margin-right: 6px; }
.red, .block { background: var(--c-hypo-bg); color: var(--c-hypo-text); border: 1px solid var(--c-hypo-border); }
.yellow { background: var(--c-high-bg); color: var(--c-high-text); border: 1px solid var(--c-high-border); }
.confirm { background: var(--c-low-bg); color: var(--c-low-text); border: 1px solid var(--c-low-border); }
</style>

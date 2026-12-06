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
.red, .block { background: #fff1f0; color: #c4161c; border: 1px solid #ffccc7; }
.yellow { background: #fffbe8; color: #8a5a00; border: 1px solid #ffe58f; }
.confirm { background: #fff7e8; color: #b25b00; border: 1px solid #ffd591; }
</style>

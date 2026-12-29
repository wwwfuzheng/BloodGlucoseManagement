<script setup lang="ts">
import { computed } from 'vue'
import type { DawnRise } from '../engine/types'
import { paramMeaning } from '../ui/paramMeaning'

const props = defineProps<{ icr: number; isf: number; icrBreakfast?: number; dawn?: DawnRise }>()
const items = computed(() => paramMeaning(props))
</script>

<template>
  <div class="param-meaning">
    <div v-for="p in items" :key="p.name" class="param">
      <div class="head"><h3>{{ p.name }}</h3><span class="value"><strong>{{ p.value }}</strong> {{ p.unit }}</span></div>
      <p class="means">{{ p.means }}</p>
      <p>{{ p.example }}</p>
      <p>{{ p.direction }}</p>
    </div>
    <p class="foot">这里只说明数字的意思，打多少请到试算页算，那里会算上没起完作用的短效，并检查低血糖。</p>
  </div>
</template>

<style scoped>
.param { padding: 12px 0; border-top: 1px solid var(--c-border); }
.param:first-child { border-top: 0; padding-top: 4px; }
.head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 12px; }
h3 { margin: 0; font-size: 18px; font-weight: 600; color: var(--c-text); }
.value { font-size: 16px; color: var(--c-text-2); }
.value strong { font-size: 30px; line-height: 1.3; color: var(--c-primary-text); font-variant-numeric: tabular-nums; }
p { margin: 2px 0 0; font-size: 16px; color: var(--c-text-2); }
.means { font-size: 17px; color: var(--c-text); }
.foot { padding-top: 10px; border-top: 1px solid var(--c-border); }
</style>

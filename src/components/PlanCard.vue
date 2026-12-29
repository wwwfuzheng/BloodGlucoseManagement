<script setup lang="ts">
import { computed } from 'vue'
import type { PlanAdjustment, PlanSummary } from '../ui/planSummary'

const props = defineProps<{ summary: PlanSummary }>()
const emit = defineEmits<{ apply: [PlanAdjustment] }>()
const hasAdjust = computed(() => {
  const s = props.summary
  return s.adjustments.length > 0 || s.inRange.length > 0 || !!s.portion || s.notes.length > 0 || s.alerts.length > 0
})
</script>

<template>
  <section class="card plan-card" :class="`lv-${summary.level}`">
    <div class="head"><span class="dot" aria-hidden="true" /><span class="title" :class="`t-${summary.level}`">{{ summary.title }}</span></div>
    <div class="stats">{{ summary.stats }}</div>
    <div v-if="summary.exerciseLine" class="exercise-line">{{ summary.exerciseLine }}</div>
    <div v-if="summary.breakfastLine" class="breakfast-line">{{ summary.breakfastLine }}</div>
    <div v-if="summary.dawnLine" class="dawn-line">{{ summary.dawnLine }}</div>
    <div v-if="hasAdjust" class="adjust">
      <div class="section-title">怎么调</div>
      <div v-for="t in summary.alerts" :key="t" class="alert-line" role="alert">{{ t }}</div>
      <div v-if="summary.adjustments.length" class="btns">
        <div class="apply-hint">{{ summary.adjustments.length > 1 ? '两种办法选一种。' : '' }}点按钮只会重新试算，不会保存。</div>
        <div v-for="a in summary.adjustments" :key="a.kind" class="choice">
          <div v-if="summary.adjustmentHints[a.kind]">{{ summary.adjustmentHints[a.kind] }}</div>
          <van-button block plain type="primary" class="adj-btn" @click="emit('apply', a)">{{ a.label }}</van-button>
          <div v-if="a.kind === 'carbs' && summary.portion" class="portion">{{ summary.portion }}</div>
        </div>
      </div>
      <div v-for="t in summary.inRange" :key="t" class="in-range">{{ t }}</div>
      <div v-for="n in summary.notes" :key="n" class="note">{{ n }}</div>
    </div>
    <div class="foot">预测仅供参考，不能替代医生建议</div>
  </section>
</template>

<style scoped>
.plan-card { --lv: var(--c-ok); border-left: 4px solid var(--lv); }
.lv-hypo { --lv: var(--c-hypo); }
.lv-low { --lv: var(--c-low); }
.lv-high { --lv: var(--c-high); }
.lv-ok { --lv: var(--c-ok); }
.lv-needFood { --lv: var(--c-primary); }
.lv-basal { --lv: var(--c-text-3); }
.head { display: flex; align-items: center; gap: 8px; }
.dot { width: 12px; height: 12px; border-radius: 50%; background: var(--lv); flex: none; }
.title { font-size: 20px; font-weight: 600; }
.t-hypo { color: var(--c-hypo-text); }
.t-low { color: var(--c-low-text); }
.t-high { color: var(--c-high-text); }
.alert-line { margin-top: 8px; color: var(--c-hypo-text); font-size: 17px; font-weight: 600; }
.stats { margin-top: 4px; color: var(--c-text-2); font-size: 16px; }
.exercise-line, .breakfast-line, .dawn-line { margin-top: 4px; color: var(--c-text-2); font-size: 16px; }
.adjust { margin-top: 12px; }
.apply-hint { color: var(--c-text-2); font-size: 16px; margin: 6px 0; }
.choice { margin-top: 12px; }
.adj-btn { margin-top: 6px; }
.portion { margin-top: 8px; color: var(--c-text-2); font-size: 16px; }
.in-range { margin-top: 6px; color: var(--c-ok-text); font-size: 16px; }
.note { margin-top: 6px; color: var(--c-high-text); font-size: 16px; }
.foot { margin-top: 12px; font-size: 16px; color: var(--c-text-2); }
</style>

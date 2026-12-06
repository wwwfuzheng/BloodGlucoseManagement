<script setup lang="ts">
import { computed } from 'vue'
import type { CarbAdvice, CarbFlag, DoseAdvice } from '../engine/advise'
import type { FoodPortion } from '../engine/types'
import { portionText } from '../engine/portions'

const props = defineProps<{
  carbAdvice?: CarbAdvice; doseAdvice?: DoseAdvice; staples: FoodPortion[]; carbs?: number
}>()

const CARB_FLAGS: Record<CarbFlag, string> = {
  safetyRaisedLow: '为避免低血糖，已提高最少碳水量',
  safetyOverBand: '餐后可能偏高一些，但先避免低血糖',
  peakHigh: '餐后可能偏高，可换慢一点的食物或提前打针',
  noCarbsNeeded: '按这个剂量，不吃也不会降到目标，剂量可能偏少',
  doseLarge: '这个剂量对一餐来说偏大，请再确认',
}
const NONE_REASONS = {
  timingMismatch: '这餐吸收较慢，打完马上吃会先降后升。可以考虑饭后再打、减少剂量，或换吸收快一点的食物',
  cannotAvoidHypo: '按这个剂量，吃多少都难以避免低血糖，建议减少剂量',
}
const DOSE_FLAGS = {
  safetyLowered: '为避免低血糖，已下调参考剂量',
  overMax: '参考剂量超过单次上限，请再确认',
}
const range = (low: number, high: number) => low === high ? `${low}` : `${low}–${high}`

const carbTitle = computed(() => {
  const a = props.carbAdvice
  if (!a || a.kind !== 'range') return ''
  return a.low === a.high ? `建议吃 ${a.low} 克碳水` : `建议吃 ${a.low}–${a.high} 克碳水`
})
const carbPortions = computed(() => {
  const a = props.carbAdvice
  return a && a.kind === 'range' ? portionText((a.low + a.high) / 2, props.staples) : ''
})
const doseTitle = computed(() => {
  const a = props.doseAdvice
  if (!a || a.kind !== 'range') return ''
  return a.low === a.high ? `想吃 ${props.carbs} 克的话，参考 ${a.low} 单位` : `想吃 ${props.carbs} 克的话，参考 ${range(a.low, a.high)} 单位`
})
</script>

<template>
  <section class="advice">
    <template v-if="carbAdvice">
      <template v-if="carbAdvice.kind === 'range'">
        <div class="title">{{ carbTitle }}</div>
        <div v-if="carbPortions" class="sub">{{ carbPortions }}</div>
        <div v-for="f in carbAdvice.flags" :key="f" class="note">{{ CARB_FLAGS[f] }}</div>
      </template>
      <div v-else class="note strong">{{ NONE_REASONS[carbAdvice.reason] }}</div>
    </template>
    <template v-if="doseAdvice">
      <template v-if="doseAdvice.kind === 'range'">
        <div class="title dose">{{ doseTitle }}</div>
        <div v-for="f in doseAdvice.flags" :key="f" class="note">{{ DOSE_FLAGS[f] }}</div>
      </template>
      <div v-else class="note strong">血糖可能会偏低，先不要打短效，按低血糖处理</div>
    </template>
    <div class="disclaimer">预测仅供参考，不能替代医生建议</div>
  </section>
</template>

<style scoped>
.advice { background: #fff; border-radius: 12px; padding: 14px; margin: 12px 0; }
.title { font-size: 18px; font-weight: 600; }
.title.dose { margin-top: 10px; font-size: 16px; }
.sub { color: #646566; margin-top: 2px; }
.note { margin-top: 6px; font-size: 14px; color: #8a5a00; }
.note.strong { color: #c4161c; font-size: 15px; }
.disclaimer { margin-top: 12px; font-size: 12px; color: #969799; }
</style>

<script setup lang="ts">
import { computed } from 'vue'
import { paramsOf } from '../engine/params'
import { useProfileStore } from '../stores/profile'
import { breakfastText, reviewTooEarly, type BreakfastReport } from '../ui/breakfast'

const props = defineProps<{ report: BreakfastReport; busy: boolean }>()
const emit = defineEmits<{ adopt: [] }>()
const profile = useProfileStore()
const text = computed(() => profile.params && breakfastText(props.report, paramsOf(profile.params)))
const unset = computed(() => profile.params?.icrBreakfast === undefined)
const risesInMorning = computed(() => props.report.advice.kind === 'wait' && props.report.advice.reason === 'dawn')
const tooEarly = computed(() => profile.profile && reviewTooEarly(profile.profile.reviewDelayMin))
const unused = computed(() => props.report.total - props.report.usable)
</script>

<template>
  <section v-if="profile.params" class="card breakfast-panel">
    <div class="head">
      <h2 class="section-title">早餐系数</h2>
      <span>{{ unset ? '现在和全天一样' : `现在 ${profile.params.icrBreakfast}` }}</span>
    </div>
    <template v-if="text">
      <strong>{{ text.title }}</strong>
      <p v-for="line in text.lines" :key="line">{{ line }}</p>
      <!-- 第一次多打之前，不管这个数来自研究还是自己的记录；或者已经测出会升，还没测完 -->
      <a v-if="(unset && text.action) || risesInMorning" href="#/calibrate">先测早上不吃不打会升多少</a>
      <van-button v-if="text.action" type="primary" block :disabled="busy" @click="emit('adopt')">{{ text.action }}</van-button>
    </template>
    <p v-if="unused > 0">有 {{ unused }} 次早餐没用上{{ report.reasons.length ? `，主要是：${report.reasons.join('、')}` : '' }}</p>
    <p v-if="tooEarly">{{ tooEarly }}</p>
    <a href="#/settings?section=params">{{ unset ? '自己填' : '自己填，或停用' }}</a>
  </section>
</template>

<style scoped>
.head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 12px; margin-bottom: 8px; }
.head h2 { margin: 0; }
.head span, p { font-size: 16px; color: var(--c-text-2); }
strong { font-size: 19px; color: var(--c-primary-text); }
p { margin: 6px 0; }
a { display: flex; align-items: center; min-height: 48px; font-weight: 600; color: var(--c-primary-text); }
.van-button { margin-block: 8px; }
</style>

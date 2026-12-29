<script setup lang="ts">
import { computed } from 'vue'
import { useProfileStore } from '../stores/profile'
import { reviewTooEarly } from '../ui/breakfast'
import { dawnReportText, type DawnReport } from '../ui/dawn'
import { dawnSpan } from '../ui/paramText'

/** 启用了「早上会升」时，代替早餐系数的卡片。只会建议改小或停用 */
const props = defineProps<{ report: DawnReport; busy: boolean }>()
const emit = defineEmits<{ adopt: [] }>()
const profile = useProfileStore()
const inUse = computed(() => profile.params?.dawn)
const text = computed(() => dawnReportText(props.report))
const tooEarly = computed(() => profile.profile && reviewTooEarly(profile.profile.reviewDelayMin))
</script>

<template>
  <section v-if="inUse" class="card dawn-panel">
    <h2 class="section-title">早上会升</h2>
    <p>现在用的：{{ dawnSpan(inUse) }}</p>
    <strong>{{ text.title }}</strong>
    <p v-for="line in text.lines" :key="line">{{ line }}</p>
    <van-button v-if="text.action" type="primary" block :disabled="busy" @click="emit('adopt')">{{ text.action }}</van-button>
    <p v-if="tooEarly">{{ tooEarly }}</p>
    <a href="#/calibrate">重新测</a>
  </section>
</template>

<style scoped>
h2 { margin: 0; }
strong { font-size: 19px; color: var(--c-primary-text); }
p { margin: 6px 0; font-size: 16px; color: var(--c-text-2); }
a { display: inline-flex; align-items: center; min-width: 48px; min-height: 48px; font-weight: 600; color: var(--c-primary-text); }
.van-button { margin-block: 8px; }
</style>

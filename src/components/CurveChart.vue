<script setup lang="ts">
import { computed } from 'vue'
import VChart from 'vue-echarts'
import './echarts'
import type { EpochMs, Targets } from '../engine/types'
import type { TimelineSegment } from '../engine/timeline'
import type { CgmPoint } from '../engine/cgm'
import type { CurveMarker } from '../ui/curve'
import { curveChartOption } from '../ui/chartOptions'

const props = defineProps<{
  segments: TimelineSegment[]; now: EpochMs; from: EpochMs; to: EpochMs; targets: Targets
  exercises: { from: EpochMs; to: EpochMs; label: string }[]; markers: CurveMarker[]; cgm?: CgmPoint[]
}>()
const option = computed(() => curveChartOption(props))
</script>

<template>
  <VChart :option="option" autoresize class="chart" />
</template>

<style scoped>
.chart { width: 100%; height: 260px; }
</style>

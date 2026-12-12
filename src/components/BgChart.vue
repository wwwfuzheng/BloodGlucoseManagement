<script setup lang="ts">
import { computed } from 'vue'
import VChart from 'vue-echarts'
import './echarts'
import type { EpochMs, PredictionPoint, Targets } from '../engine/types'
import { bgChartOption } from '../ui/chartOptions'

const props = defineProps<{
  points: PredictionPoint[]; targets: Targets; min: PredictionPoint
  exercises?: { from: EpochMs; to: EpochMs; label: string }[]
}>()
const option = computed(() => bgChartOption(props.points, props.targets, props.min, props.exercises))
</script>

<template>
  <VChart :option="option" autoresize class="chart" />
</template>

<style scoped>
.chart { width: 100%; height: 220px; }
</style>

<script setup lang="ts">
import { computed } from 'vue'
import VChart from 'vue-echarts'
import './echarts'
import type { PredictionPoint, Targets } from '../engine/types'
import { bgChartOption } from '../ui/chartOptions'

const props = defineProps<{ points: PredictionPoint[]; targets: Targets; min: PredictionPoint }>()
const option = computed(() => bgChartOption(props.points, props.targets, props.min))
</script>

<template>
  <VChart :option="option" autoresize class="chart" />
</template>

<style scoped>
.chart { width: 100%; height: 220px; }
</style>

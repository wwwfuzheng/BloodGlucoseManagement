<script setup lang="ts">
import { computed } from 'vue'
import VChart from 'vue-echarts'
import './echarts'
import type { EpochMs } from '../engine/types'
import { insulinChartOption } from '../ui/chartOptions'

interface Row { t: EpochMs; basalUph: number; bolusUph: number }
const props = defineProps<{ series: Row[]; plannedSeries?: Row[]; now: EpochMs }>()
const option = computed(() => insulinChartOption(props.series, props.plannedSeries, props.now))
</script>

<template>
  <VChart :option="option" autoresize class="chart" />
</template>

<style scoped>
.chart { width: 100%; height: 220px; }
</style>

<script setup lang="ts">
import { computed } from 'vue'
import VChart from 'vue-echarts'
import './echarts'
import type { EpochMs } from '../engine/types'
import { formatHHmm } from '../engine/time'

interface Row { t: EpochMs; basalUph: number; bolusUph: number }
const props = defineProps<{ series: Row[]; plannedSeries?: Row[]; now: EpochMs }>()

const r3 = (x: number) => Math.round(x * 1000) / 1000
const option = computed(() => {
  const planned = props.plannedSeries
  const extra = planned ? planned.map((p, i) => {
    const b = props.series[i]
    return b ? Math.max(0, p.basalUph + p.bolusUph - b.basalUph - b.bolusUph) : 0
  }) : []
  const area = (name: string, color: string, data: number[], dashed = false) => ({
    name, type: 'line', stack: 'u', showSymbol: false, smooth: false,
    lineStyle: { width: dashed ? 1.5 : 0, type: dashed ? 'dashed' : 'solid', color },
    areaStyle: { color, opacity: dashed ? 0.15 : 0.45 },
    data: props.series.map((p, i) => [p.t, r3(data[i] ?? 0)]),
  })
  return {
    animation: false,
    grid: { left: 40, right: 14, top: 28, bottom: 28 },
    legend: { top: 0, itemWidth: 14, textStyle: { fontSize: 11 } },
    tooltip: { trigger: 'axis', valueFormatter: (v: number) => `${v} U/h` },
    xAxis: { type: 'time', axisLabel: { formatter: (v: number) => formatHHmm(v), hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', name: 'U/h', nameTextStyle: { fontSize: 10 }, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [
      area('长效', '#7232dd', props.series.map(p => p.basalUph)),
      {
        ...area('短效', '#1989fa', props.series.map(p => p.bolusUph)),
        markLine: {
          silent: true, symbol: 'none', lineStyle: { color: '#323233', type: 'solid' },
          label: { formatter: '现在', fontSize: 11 }, data: [{ xAxis: props.now }],
        },
      },
      ...(planned ? [area('计划中的这一针', '#ff976a', extra, true)] : []),
    ],
  }
})
</script>

<template>
  <VChart :option="option" autoresize class="chart" />
</template>

<style scoped>
.chart { width: 100%; height: 220px; }
</style>

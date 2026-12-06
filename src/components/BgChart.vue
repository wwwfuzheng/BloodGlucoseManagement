<script setup lang="ts">
import { computed } from 'vue'
import VChart from 'vue-echarts'
import './echarts'
import type { PredictionPoint, Targets } from '../engine/types'
import { formatHHmm } from '../engine/time'

const props = defineProps<{ points: PredictionPoint[]; targets: Targets; min: PredictionPoint }>()

// 模型值可以低于 2 甚至为负（建议计算依赖它），但显示时最低只到 2，标成 "<2"
const FLOOR = 2
const shown = (bg: number) => Math.max(FLOOR, bg)
const label = (bg: number) => (bg < FLOOR ? '<2' : bg.toFixed(1))

const option = computed(() => {
  const minShown = shown(props.min.bg)
  const yMin = Math.max(0, Math.floor(Math.min(minShown, props.targets.hypo) - 1))
  const yMax = Math.ceil(Math.max(props.targets.high, ...props.points.map(p => p.bg)) + 1)
  return {
    animation: false,
    grid: { left: 36, right: 14, top: 16, bottom: 28 },
    tooltip: {
      trigger: 'axis',
      formatter: (p: { value: [number, number]; dataIndex: number }[]) => {
        const raw = props.points[p[0].dataIndex]?.bg ?? p[0].value[1]
        return `${formatHHmm(p[0].value[0])}　${label(raw)}`
      },
    },
    xAxis: { type: 'time', axisLabel: { formatter: (v: number) => formatHHmm(v), hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', min: yMin, max: yMax, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [{
      type: 'line', showSymbol: false, smooth: true, lineStyle: { width: 2.5, color: '#1989fa' },
      data: props.points.map(p => [p.t, Math.round(shown(p.bg) * 100) / 100]),
      markArea: {
        silent: true,
        data: [
          [{ yAxis: yMin, itemStyle: { color: 'rgba(238,10,36,0.12)' } }, { yAxis: props.targets.hypo }],
          [{ yAxis: props.targets.hypo, itemStyle: { color: 'rgba(7,193,96,0.10)' } }, { yAxis: props.targets.high }],
        ],
      },
      markPoint: {
        silent: true, symbolSize: 44,
        data: [{ coord: [props.min.t, minShown], value: label(props.min.bg), itemStyle: { color: props.min.bg < props.targets.hypo ? '#ee0a24' : '#1989fa' } }],
        label: { fontSize: 11 },
      },
    }],
  }
})
</script>

<template>
  <VChart :option="option" autoresize class="chart" />
</template>

<style scoped>
.chart { width: 100%; height: 220px; }
</style>

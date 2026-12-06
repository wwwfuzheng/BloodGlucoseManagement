<script setup lang="ts">
import { computed } from 'vue'
import VChart from 'vue-echarts'
import './echarts'

const props = defineProps<{ pairs: { predicted: number; actual: number }[] }>()

const option = computed(() => {
  const all = props.pairs.flatMap(p => [p.predicted, p.actual])
  const lo = Math.max(0, Math.floor(Math.min(...all, 4) - 1))
  const hi = Math.ceil(Math.max(...all, 10) + 1)
  return {
    animation: false,
    grid: { left: 40, right: 16, top: 16, bottom: 36 },
    tooltip: { formatter: (p: { value: [number, number] }) => `预测 ${p.value[0].toFixed(1)}，实际 ${p.value[1].toFixed(1)}` },
    xAxis: { type: 'value', name: '预测', min: lo, max: hi, nameLocation: 'middle', nameGap: 22 },
    yAxis: { type: 'value', name: '实际', min: lo, max: hi },
    series: [
      { type: 'scatter', symbolSize: 9, data: props.pairs.map(p => [p.predicted, p.actual]) },
      {
        type: 'line', silent: true, showSymbol: false, tooltip: { show: false },
        lineStyle: { type: 'dashed', color: '#969799', width: 1 }, data: [[lo, lo], [hi, hi]],
      },
    ],
  }
})
</script>

<template>
  <v-chart class="review-chart" :option="option" autoresize style="height: 240px" />
</template>

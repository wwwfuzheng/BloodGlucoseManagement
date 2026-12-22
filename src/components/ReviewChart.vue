<script setup lang="ts">
import { computed } from 'vue'
import VChart from 'vue-echarts'
import './echarts'
import { COLORS } from '../ui/colors'

const props = defineProps<{ pairs: { predicted: number; actual: number }[] }>()

// 模型预测值可以低于 2 甚至为负，显示时最低只到 2，提示里写 "<2"
const FLOOR = 2
const shown = (bg: number) => Math.max(FLOOR, bg)

const option = computed(() => {
  const all = props.pairs.flatMap(p => [shown(p.predicted), p.actual])
  const lo = Math.max(0, Math.floor(Math.min(...all, 4) - 1))
  const hi = Math.ceil(Math.max(...all, 10) + 1)
  return {
    animation: false,
    grid: { left: 40, right: 16, top: 32, bottom: 46 },
    tooltip: {
      confine: true,
      formatter: (p: { value: [number, number]; dataIndex: number }) => {
        const raw = props.pairs[p.dataIndex]?.predicted ?? p.value[0]
        return `预测 ${raw < FLOOR ? '<2' : raw.toFixed(1)}，实际 ${p.value[1].toFixed(1)}`
      },
    },
    xAxis: { type: 'value', axisLabel: { fontSize: 14 }, nameTextStyle: { fontSize: 15 }, name: '预测', min: lo, max: hi, nameLocation: 'middle', nameGap: 26 },
    yAxis: { type: 'value', axisLabel: { fontSize: 14 }, nameTextStyle: { fontSize: 15 }, name: '实际', min: lo, max: hi },
    series: [
      { type: 'scatter', symbolSize: 9, data: props.pairs.map(p => [shown(p.predicted), p.actual]) },
      {
        type: 'line', silent: true, showSymbol: false, tooltip: { show: false },
        lineStyle: { type: 'dashed', color: COLORS.text3, width: 1 }, data: [[lo, lo], [hi, hi]],
      },
    ],
  }
})
</script>

<template>
  <v-chart class="review-chart" :option="option" autoresize style="height: 240px" />
</template>

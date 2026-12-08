// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import ReviewChart from '../../src/components/ReviewChart.vue'

const ChartStub = defineComponent({ name: 'Echarts', props: ['option'], template: '<div class="chart-stub" />' })
function option(pairs: { predicted: number; actual: number }[]) {
  const w = mount(ReviewChart, { props: { pairs }, global: { stubs: { Echarts: ChartStub } } })
  return w.findComponent(ChartStub).props('option') as any
}

describe('ReviewChart', () => {
  it('clamps displayed predicted values to >= 2 and labels them <2 in the tooltip', () => {
    const o = option([{ predicted: -3.2, actual: 4.1 }, { predicted: 6.4, actual: 7 }])
    const data = o.series[0].data as [number, number][]
    expect(data).toEqual([[2, 4.1], [6.4, 7]])
    expect(o.xAxis.min).toBeGreaterThanOrEqual(0)
    expect(o.tooltip.formatter({ value: [2, 4.1], dataIndex: 0 })).toBe('预测 <2，实际 4.1')
    expect(o.tooltip.formatter({ value: [6.4, 7], dataIndex: 1 })).toBe('预测 6.4，实际 7.0')
  })
})

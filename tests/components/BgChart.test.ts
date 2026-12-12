// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import BgChart from '../../src/components/BgChart.vue'
import { DEFAULT_TARGETS } from '../../src/engine/params'

const ChartStub = defineComponent({ name: 'Echarts', props: ['option'], template: '<div class="chart-stub" />' })
const T0 = new Date(2026, 0, 5, 12, 0).getTime()
const pts = (bgs: number[]) => bgs.map((bg, i) => ({ t: T0 + i * 5 * 60000, bg }))

function option(bgs: number[]) {
  const points = pts(bgs)
  const min = points.reduce((a, b) => (b.bg < a.bg ? b : a))
  const w = mount(BgChart, { props: { points, targets: DEFAULT_TARGETS, min }, global: { stubs: { Echarts: ChartStub } } })
  return w.findComponent(ChartStub).props('option') as any
}

describe('BgChart', () => {
  it('clamps plotted glucose to >= 2 and labels the min marker <2', () => {
    const o = option([7, 5, 3, 1.5, -2, -4.5])
    const ys = o.series[0].data.map((d: [number, number]) => d[1])
    expect(Math.min(...ys)).toBe(2)
    expect(ys.slice(0, 3)).toEqual([7, 5, 3])
    const mark = o.series[0].markPoint.data[0]
    expect(mark.value).toBe('<2')
    expect(mark.coord[1]).toBe(2)
    expect(o.yAxis.min).toBeGreaterThanOrEqual(0)
    expect(o.tooltip.formatter([{ value: [T0 + 20 * 60000, 2], dataIndex: 4 }])).toBe('12:20　预计 <2')
    expect(o.tooltip.formatter([{ value: [T0, 7], dataIndex: 0 }])).toBe('12:00　预计 7.0')
  })
  it('shows the real minimum when it is not below 2', () => {
    const o = option([7, 5, 3.4, 4])
    expect(o.series[0].markPoint.data[0].value).toBe('3.4')
    expect(o.series[0].markPoint.data[0].coord[1]).toBe(3.4)
  })
})

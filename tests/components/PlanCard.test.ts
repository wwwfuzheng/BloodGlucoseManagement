// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import Vant from 'vant'
import PlanCard from '../../src/components/PlanCard.vue'
import type { PlanSummary } from '../../src/ui/planSummary'

const base: PlanSummary = {
  level: 'low', title: '可能偏低', stats: '预测最低 4.2（14:44）· 最高 7.8（13:05）',
  adjustments: [{ kind: 'carbs', value: 75, label: '改为吃 75 克' }, { kind: 'units', value: 5, label: '改打 5 单位' }],
  inRange: ['✓ 剂量在参考范围内（4–5 单位）'], portion: '≈ 2 碗米饭', notes: ['餐后可能偏高，可换慢一点的食物或提前打针'],
}
const mountCard = (summary: PlanSummary) => mount(PlanCard, { props: { summary }, global: { plugins: [Vant] } })

describe('PlanCard', () => {
  it('renders title, stats, adjustments, portion, notes and disclaimer', () => {
    const w = mountCard(base)
    const t = w.text()
    for (const x of ['可能偏低', '预测最低 4.2', '怎么调', '改为吃 75 克', '改打 5 单位', '≈ 2 碗米饭', '✓ 剂量在参考范围内', '餐后可能偏高，可换慢一点', '预测仅供参考，不能替代医生建议'])
      expect(t).toContain(x)
  })
  it('emits apply with the adjustment', async () => {
    const w = mountCard(base)
    await w.findAll('button').find(b => b.text() === '改打 5 单位')!.trigger('click')
    expect(w.emitted('apply')![0]).toEqual([base.adjustments[1]])
  })
  it('hides the 怎么调 area when nothing to show', () => {
    const w = mountCard({ ...base, adjustments: [], inRange: [], portion: '', notes: [] })
    expect(w.text()).not.toContain('怎么调')
    expect(w.text()).toContain('预测仅供参考')
  })
  it('level class', () => {
    expect(mountCard({ ...base, level: 'hypo' }).find('.plan-card').classes()).toContain('lv-hypo')
  })
})

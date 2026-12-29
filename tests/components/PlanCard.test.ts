// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import Vant from 'vant'
import PlanCard from '../../src/components/PlanCard.vue'
import type { PlanSummary } from '../../src/ui/planSummary'

const base: PlanSummary = {
  exerciseLine: '',
  breakfastLine: '',
  dawnLine: '',
  adjustmentHints: { carbs: '剂量不变，碳水参考约 70–80 克', units: '饭量不变，短效参考约 4–5 单位' },
  level: 'low', title: '可能偏低', stats: '预测最低 4.2（14:44）· 最高 7.8（13:05）',
  adjustments: [{ kind: 'carbs', value: 75, label: '改为吃 75 克' }, { kind: 'units', value: 5, label: '改打 5 单位' }],
  inRange: ['✓ 剂量在参考范围内（4–5 单位）'], portion: '≈ 2 碗米饭', notes: ['餐后可能偏高，可换慢一点的食物或提前打针'], alerts: [],
}
const mountCard = (summary: PlanSummary) => mount(PlanCard, { props: { summary }, global: { plugins: [Vant] } })

describe('PlanCard', () => {
  it('renders title, stats, adjustments, portion, notes and disclaimer', () => {
    const w = mountCard(base)
    const t = w.text()
    const choices = w.findAll('.choice')
    expect(choices[0]!.text()).toContain('碳水参考约 70–80 克')
    expect(choices[0]!.text()).toContain('≈ 2 碗米饭')
    expect(choices[1]!.text()).toContain('短效参考约 4–5 单位')
    expect(choices[1]!.text()).not.toContain('米饭')
    for (const x of ['可能偏低', '预测最低 4.2', '怎么调', '改为吃 75 克', '改打 5 单位', '≈ 2 碗米饭', '✓ 剂量在参考范围内', '餐后可能偏高，可换慢一点', '预测仅供参考，不能替代医生建议'])
      expect(t).toContain(x)
  })
  it('renders the exercise line', () => {
    const line = '运动预计让未来 5 小时血糖多降约 2.1（这次慢跑 30 分钟）'
    const w = mountCard({ ...base, exerciseLine: line, adjustments: [], inRange: [], portion: '', notes: [] })
    expect(w.text()).toContain(line)
    expect(mountCard(base).find('.exercise-line').exists()).toBe(false)
  })
  it('renders the breakfast ratio line', () => {
    const line = '早餐按 1 单位抵约 9 克碳水算'
    const w = mountCard({ ...base, breakfastLine: line, adjustments: [], inRange: [], portion: '', notes: [] })
    expect(w.get('.breakfast-line').text()).toBe(line)
    expect(mountCard(base).find('.breakfast-line').exists()).toBe(false)
  })
  it('写明已算上早上会升', () => {
    const line = '已算上早上会升约 2.7（到 12:00）'
    const w = mountCard({ ...base, dawnLine: line, adjustments: [], inRange: [], portion: '', notes: [] })
    expect(w.get('.dawn-line').text()).toBe(line)
    expect(mountCard(base).find('.dawn-line').exists()).toBe(false)
  })
  it('emits apply with the adjustment', async () => {
    const w = mountCard(base)
    await w.findAll('button').find(b => b.text() === '改打 5 单位')!.trigger('click')
    expect(w.emitted('apply')![0]).toEqual([base.adjustments[1]])
  })
  it('hides the 怎么调 area when nothing to show', () => {
    const w = mountCard({ ...base, adjustments: [], inRange: [], portion: '', notes: [], alerts: [] })
    expect(w.text()).not.toContain('怎么调')
    expect(w.text()).toContain('预测仅供参考')
  })
  it('renders alerts first, strong and red', () => {
    const w = mountCard({ ...base, level: 'hypo', alerts: ['血糖可能会偏低，先不要打短效，按低血糖处理'] })
    const a = w.find('.alert-line')
    expect(a.text()).toBe('血糖可能会偏低，先不要打短效，按低血糖处理')
    expect(w.find('.adjust').element.firstElementChild!.classList.contains('section-title')).toBe(true)
    expect(w.find('.section-title').element.nextElementSibling).toBe(a.element)
  })
  it('alerts alone open the 怎么调 area', () => {
    const w = mountCard({ ...base, adjustments: [], inRange: [], portion: '', notes: [], alerts: ['x'] })
    expect(w.text()).toContain('怎么调')
  })
  it('colors the title by level', () => {
    for (const lv of ['hypo', 'low', 'high'] as const)
      expect(mountCard({ ...base, level: lv }).find('.title').classes()).toContain(`t-${lv}`)
    // ok / needFood / basal 没有对应的着色样式，保持默认文字色
    for (const lv of ['ok', 'needFood', 'basal'] as const)
      expect(mountCard({ ...base, level: lv }).find('.title').classes()).not.toEqual(expect.arrayContaining(['t-hypo']))
  })
  it('level class', () => {
    expect(mountCard({ ...base, level: 'hypo' }).find('.plan-card').classes()).toContain('lv-hypo')
  })
})

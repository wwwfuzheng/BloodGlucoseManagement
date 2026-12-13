// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import Vant from 'vant'
import EatForm, { type EatValue } from '../../src/components/EatForm.vue'
import { BUILTIN_FOODS } from '../../src/data/foods'

const cola = BUILTIN_FOODS.find(f => f.id === 'cola')!
const quick = BUILTIN_FOODS.filter(f => f.category === '快速升糖')
const mk = (props: Record<string, unknown> = {}) =>
  mount(EatForm, { props: { foods: BUILTIN_FOODS, ...props }, global: { plugins: [Vant] } })
const last = (w: ReturnType<typeof mk>) => {
  const e = w.emitted('change')!
  return e[e.length - 1][0] as EatValue | undefined
}
const seg = (w: ReturnType<typeof mk>, t: string) => w.findAll('.seg button').find(b => b.text() === t)!

describe('EatForm', () => {
  it('grams mode emits manual item with the given absorption', async () => {
    const w = mk({ gramsAbsorptionMin: 60 })
    await seg(w, '填克数').trigger('click')
    await w.find('.f-carbs').setValue('15')
    expect(last(w)).toEqual({ items: [{ name: '手动记录', portions: 1, carbs: 15 }], totalCarbs: 15, absorptionMin: 60 })
    await w.find('.f-carbs').setValue('')
    expect(last(w)).toBeUndefined()
  })
  it('defaults grams absorption to 180', async () => {
    const w = mk()
    await seg(w, '填克数').trigger('click')
    await w.find('.f-carbs').setValue('20')
    expect(last(w)!.absorptionMin).toBe(180)
  })
  it('food mode uses mealFromItems', async () => {
    const w = mk({ quick })
    await seg(w, '选食物').trigger('click')
    const b = w.findAll('button.match').find(x => x.text().includes('可乐'))!
    await b.trigger('click')
    const v = last(w)!
    expect(v.items[0].foodId).toBe('cola')
    expect(v.totalCarbs).toBe(35.3)
    expect(v.absorptionMin).toBeCloseTo(cola.absorptionMin, 6)
  })
  it('initial items open in food mode; initial grams open in grams mode', async () => {
    const a = mk({ initial: { items: [{ food: cola, portions: 1 }] } })
    expect(a.find('.f-carbs').exists()).toBe(false)
    expect(a.text()).toContain('可乐')
    expect(last(a)!.totalCarbs).toBe(35.3)
    const b = mk({ initial: { grams: 42 } })
    expect((b.find('.f-carbs').element as HTMLInputElement).value).toBe('42')
    expect(last(b)!.totalCarbs).toBe(42)
  })
  it('hideTotal leaves the carb total to the parent', async () => {
    const shown = mk({ quick, initial: { items: [{ food: cola, portions: 1 }] } })
    expect(shown.text()).toContain('约 35.3 克碳水')
    const hidden = mk({ quick, hideTotal: true, initial: { items: [{ food: cola, portions: 1 }] } })
    expect(hidden.text()).not.toContain('克碳水')
    expect(last(hidden)!.totalCarbs).toBe(35.3)
  })
  it('opens on 选食物 when there is nothing to edit', async () => {
    const w = mk()
    expect(w.find('.f-carbs').exists()).toBe(false)
    expect(w.find('.van-search').exists()).toBe(true)
    expect(seg(w, '选食物').classes()).toContain('on')
    expect(last(w)).toBeUndefined()
  })
  it('mode can default to food via initial empty items', async () => {
    const w = mk({ initial: { items: [] } })
    expect(w.find('.f-carbs').exists()).toBe(false)
    expect(last(w)).toBeUndefined()
  })
})

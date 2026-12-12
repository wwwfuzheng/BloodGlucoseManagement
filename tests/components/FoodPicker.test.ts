// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import Vant from 'vant'
import FoodPicker from '../../src/components/FoodPicker.vue'
import type { Food } from '../../src/data/schema'

const mk = (id: string, name: string, extra: Partial<Food> = {}): Food =>
  ({ id, name, unit: '份', portionDesc: '1 份，约 100 克', carbsPerPortion: 20, absorptionMin: 180, builtin: true, ...extra })
const foods = [
  mk('a', '甲水果', { category: '水果' }), mk('b', '甲主食', { category: '主食' }),
  mk('c', '甲菜', { category: '菜' }), mk('d', '甲怪东西'),
]
const mount_ = (modelValue: { food: Food; portions: number }[] = []) =>
  mount(FoodPicker, { props: { foods, modelValue }, global: { plugins: [Vant] } })

describe('FoodPicker', () => {
  it('groups results by category and shows a hint under a sweet dish', async () => {
    const w = mount_()
    await w.find('input').setValue('甲')
    const heads = w.findAll('.group-head').map(h => h.text())
    expect(heads).toEqual(['主食', '菜', '水果', '其他'])
    const sweet = mk('s', '红烧肉', { category: '菜', hint: '含糖，餐后可能偏高' })
    const w2 = mount_([{ food: sweet, portions: 1 }])
    expect(w2.find('.hint').text()).toBe('含糖，餐后可能偏高')
    expect(mount_([{ food: foods[0], portions: 1 }]).find('.hint').exists()).toBe(false)
  })
})

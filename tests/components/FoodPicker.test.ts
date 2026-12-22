// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import Vant from 'vant'
import FoodPicker from '../../src/components/FoodPicker.vue'
import type { Food } from '../../src/data/schema'
import { BUILTIN_FOODS } from '../../src/data/foods'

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
    expect(w.findAll('.group-head').every(h => h.attributes('role') === 'heading' && h.attributes('aria-level') === '3')).toBe(true)
    expect(heads).toEqual(['主食', '菜', '水果', '其他'])
    const sweet = mk('s', '红烧肉', { category: '菜', hint: '含糖，餐后可能偏高' })
    const w2 = mount_([{ food: sweet, portions: 1 }])
    expect(w2.find('.hint').text()).toBe('含糖，餐后可能偏高')
    expect(mount_([{ food: foods[0], portions: 1 }]).find('.hint').exists()).toBe(false)
  })
  it('a broad query shows every group, not just the first category', async () => {
    const many = [
      ...Array.from({ length: 12 }, (_, i) => mk(`m${i}`, `菜${i}`, { category: '菜' })),
      ...Array.from({ length: 3 }, (_, i) => mk(`s${i}`, `菜主食${i}`, { category: '主食' })),
    ]
    const w = mount(FoodPicker, { props: { foods: many, modelValue: [] }, global: { plugins: [Vant] } })
    await w.find('input').setValue('菜')
    expect(w.findAll('.group-head').map(h => h.text())).toEqual(['主食', '菜'])
    expect(w.findAll('.match').length).toBe(9)
  })
  it('searching 番茄酱 finds both sauces, and the paste warns about the bottled kind', async () => {
    const w = mount(FoodPicker, { props: { foods: BUILTIN_FOODS, modelValue: [] }, global: { plugins: [Vant] } })
    await w.find('input').setValue('番茄酱')
    const names = w.findAll('.match').map(b => b.text())
    expect(names.some(n => n.startsWith('番茄酱（浓缩罐装，不加糖）'))).toBe(true)
    expect(names.some(n => n.startsWith('番茄酱（瓶装挤的，番茄沙司）'))).toBe(true)
    await w.findAll('.match').find(b => b.text().startsWith('番茄酱（浓缩罐装'))!.trigger('click')
    const picked = (w.emitted('update:modelValue')![0][0] as { food: Food; portions: number }[])
    expect(picked.map(i => i.food.id)).toEqual(['tomato-paste'])
    const w2 = mount(FoodPicker, { props: { foods: BUILTIN_FOODS, modelValue: picked }, global: { plugins: [Vant] } })
    expect(w2.find('.hint').text()).toBe('家里挤的瓶装番茄酱请选"番茄酱（瓶装挤的，番茄沙司）"')
  })
  it('matches aliases, with name hits ranked before alias-only hits in a group', async () => {
    const list = [
      mk('x', '地三鲜', { category: '菜', aliases: ['土豆', '茄子', '青椒'] }),
      mk('y', '红烧茄子', { category: '菜' }),
      mk('z', '米饭', { category: '主食' }),
    ]
    const w = mount(FoodPicker, { props: { foods: list, modelValue: [] }, global: { plugins: [Vant] } })
    await w.find('input').setValue('茄子')
    const names = w.findAll('.match').map(b => b.text())
    expect(names).toHaveLength(2)
    expect(names[0].startsWith('红烧茄子')).toBe(true)
    expect(names[1].startsWith('地三鲜')).toBe(true)
    const notes = w.findAll('.alias-note').map(n => n.text())
    expect(notes).toEqual(['含 茄子'])
  })
  it('says how many more matches are hidden by the per-group cap', async () => {
    const many = Array.from({ length: 9 }, (_, i) => mk(`m${i}`, `菜${i}`, { category: '菜' }))
    const w = mount(FoodPicker, { props: { foods: many, modelValue: [] }, global: { plugins: [Vant] } })
    await w.find('input').setValue('菜')
    expect(w.findAll('.match').length).toBe(6)
    expect(w.find('.more').text()).toBe('还有 3 个，输入更具体的名字')
    await w.find('input').setValue('菜1')
    expect(w.find('.more').exists()).toBe(false)
  })
  it('puts custom foods before builtin ones within each match tier', async () => {
    const list = [
      mk('b1', '内置茄子菜', { category: '菜' }), mk('b2', '内置茄子菜二', { category: '菜' }),
      mk('c1', '我的茄子菜', { category: '菜', builtin: false }),
      mk('b3', '地三鲜', { category: '菜', aliases: ['茄子'] }),
      mk('c2', '我家三鲜', { category: '菜', builtin: false, aliases: ['茄子'] }),
    ]
    const w = mount(FoodPicker, { props: { foods: list, modelValue: [] }, global: { plugins: [Vant] } })
    await w.find('input').setValue('茄子')
    const names = w.findAll('.match').map(b => b.text())
    const at = (p: string) => names.findIndex(n => n.startsWith(p))
    expect(names.length).toBe(5)
    expect(at('我的茄子菜')).toBe(0)
    expect(at('内置茄子菜二')).toBeGreaterThan(at('内置茄子菜'))
    expect(Math.max(at('内置茄子菜'), at('内置茄子菜二'))).toBe(2)
    expect(at('我家三鲜')).toBe(3)
    expect(at('地三鲜')).toBe(4)
  })
  it('quick foods show without typing and can be picked', async () => {
    const cola = mk('cola', '可乐', { category: '快速升糖', unit: '罐', portionDesc: '1 罐，约 330 克' })
    const honey = mk('honey', '蜂蜜', { category: '快速升糖' })
    const w = mount(FoodPicker, { props: { foods: [...foods, cola, honey], quick: [cola, honey], modelValue: [] }, global: { plugins: [Vant] } })
    const heads = w.findAll('.group-head')
    expect(heads.map(h => h.text())).toEqual(['快速升糖'])
    expect(heads[0].attributes('role')).toBe('heading')
    const names = w.findAll('.match').map(b => b.text())
    expect(names).toHaveLength(2)
    expect(names[0].startsWith('可乐')).toBe(true)
    expect(names[1].startsWith('蜂蜜')).toBe(true)
    await w.findAll('.match').find(b => b.text().startsWith('可乐'))!.trigger('click')
    expect(w.emitted('update:modelValue')![0][0]).toEqual([{ food: cola, portions: 1 }])
    // 一开始输入，就换成搜索结果
    await w.find('input').setValue('甲')
    expect(w.findAll('.group-head').map(h => h.text())).toEqual(['主食', '菜', '水果', '其他'])
    // 不传 quick 时，空搜索框什么都不列
    expect(mount_().find('.match').exists()).toBe(false)
  })
  it('every search result shows a 加入 tag, and tapping anywhere on the row adds it', async () => {
    const w = mount_()
    await w.find('input').setValue('甲')
    const rows = w.findAll('.match')
    expect(rows.length).toBe(4)
    for (const r of rows) {
      expect(r.element.tagName).toBe('BUTTON')
      const tag = r.find('.add-tag')
      expect(tag.text()).toBe('加入')
      expect(tag.find('svg.action-icon').attributes('aria-hidden')).toBe('true')
      expect(r.text().endsWith('加入')).toBe(true)
    }
    // 点名字那一块（不是右边的标签）也能加入
    await rows[0].find('.match-main').trigger('click')
    expect((w.emitted('update:modelValue')![0][0] as { food: Food }[]).map(i => i.food.id)).toEqual(['b'])
  })
  it('listens for touchstart on the picker so iOS shows the pressed colour', () => {
    // iOS 只有元素或祖先上有 touchstart 监听时才应用 :active；试算页的选食物不在弹窗里，得自己加
    // happy-dom 的元素用的是它自己的 EventTarget，不是 Node 的全局 EventTarget：从元素的原型链上找
    let proto = Object.getPrototypeOf(document.createElement('div'))
    while (!Object.prototype.hasOwnProperty.call(proto, 'addEventListener')) proto = Object.getPrototypeOf(proto)
    const spy = vi.spyOn(proto, 'addEventListener')
    try {
      const w = mount_()
      const root = w.find('.food-picker').element
      // 测试库自己会在根元素上挂所有事件（不带选项）来记录 emitted，所以要找带 passive 的那个（passive 不挡滚动）
      const ours = spy.mock.calls.filter(([type, , opts], i) =>
        type === 'touchstart' && spy.mock.contexts[i] === root && (opts as AddEventListenerOptions | undefined)?.passive === true)
      expect(ours).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
  })
  it('quick foods also show the 加入 tag', () => {
    const cola = mk('cola', '可乐', { category: '快速升糖' })
    const w = mount(FoodPicker, { props: { foods: [cola], quick: [cola], modelValue: [] }, global: { plugins: [Vant] } })
    expect(w.find('.match .add-tag').text()).toBe('加入')
  })
  it('picking a quick food again adds a portion', async () => {
    const cola = mk('cola', '可乐', { category: '快速升糖' })
    const w = mount(FoodPicker, { props: { foods: [cola], quick: [cola], modelValue: [{ food: cola, portions: 1 }] }, global: { plugins: [Vant] } })
    await w.find('.match').trigger('click')
    expect(w.emitted('update:modelValue')!.at(-1)![0]).toEqual([{ food: cola, portions: 2 }])
  })
  it('快速升糖 group comes first in search results', async () => {
    const w = mount(FoodPicker, { props: { foods: BUILTIN_FOODS, modelValue: [] }, global: { plugins: [Vant] } })
    await w.find('input').setValue('糖')
    const heads = w.findAll('.group-head').map(h => h.text())
    expect(heads[0]).toBe('快速升糖')
    expect(heads).toEqual(expect.arrayContaining(['调料', '菜']))
  })
  it('with quick foods, picked items show above the list; without, below it', () => {
    const cola = mk('cola', '可乐', { category: '快速升糖' })
    const follows = (w: ReturnType<typeof mount_>, first: string, second: string) =>
      !!(w.find(first).element.compareDocumentPosition(w.find(second).element) & Node.DOCUMENT_POSITION_FOLLOWING)
    const quick = mount(FoodPicker, { props: { foods: [cola], quick: [cola], modelValue: [{ food: cola, portions: 1 }] }, global: { plugins: [Vant] } })
    expect(follows(quick, '.picked', '.matches')).toBe(true)
    expect(follows(quick, '.van-search', '.picked')).toBe(true)
    const plain = mount(FoodPicker, { props: { foods: [cola], modelValue: [{ food: cola, portions: 1 }] }, global: { plugins: [Vant] } })
    expect(plain.find('.matches').exists()).toBe(false)
    expect(follows(plain, '.van-search', '.picked')).toBe(true)
  })
  it('without quick foods, search results stay above the picked items', async () => {
    const w = mount_([{ food: foods[0], portions: 1 }])
    await w.find('input').setValue('甲')
    expect(!!(w.find('.matches').element.compareDocumentPosition(w.find('.picked').element) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
  })
  it('keeps the portion text of a picked row on its own line', () => {
    const w = mount_([{ food: foods[0], portions: 1 }])
    expect(w.find('.picked .portion').text()).toBe('1 份，约 100 克')
  })

  describe('editing the amount never drops the row', () => {
    type Item = { food: Food; portions: number }
    // 像页面里的 v-model 一样，把发出的值写回 props
    const mountLive = (modelValue: Item[]) => {
      // 步进器挂载时会先发一次 2 → '2.0'（数值不变），那时 w 还没赋值，跳过即可
      let w: ReturnType<typeof mount_> | undefined
      w = mount(FoodPicker, {
        props: { foods, modelValue, 'onUpdate:modelValue': (v: Item[]) => w?.setProps({ modelValue: v }) },
        global: { plugins: [Vant] },
      })
      return w
    }
    const current = (w: ReturnType<typeof mountLive>) => w.props('modelValue') as Item[]
    const stepperInput = (w: ReturnType<typeof mountLive>) => w.find('.picked .van-stepper__input')

    it('clearing the number keeps the row, and leaving the box fills in 0', async () => {
      const w = mountLive([{ food: foods[0], portions: 2 }])
      await stepperInput(w).setValue('')
      expect(current(w)).toHaveLength(1)
      expect(w.findAll('.picked')).toHaveLength(1)
      expect((stepperInput(w).element as HTMLInputElement).value).toBe('') // 还在输入时不抢着改成 0，可以直接打新数字
      await stepperInput(w).trigger('blur')
      expect(current(w)).toEqual([{ food: foods[0], portions: 0 }])
      expect((stepperInput(w).element as HTMLInputElement).value).toBe('0.0')
    })

    it('typing a new number after clearing works, including 0.5', async () => {
      const w = mountLive([{ food: foods[0], portions: 2 }])
      for (const text of ['', '0', '0.', '0.5']) await stepperInput(w).setValue(text)
      expect(current(w)).toEqual([{ food: foods[0], portions: 0.5 }])
      expect((stepperInput(w).element as HTMLInputElement).value).toBe('0.5')
    })

    it('the minus button stops at 0 and keeps the row; only × removes it', async () => {
      const w = mountLive([{ food: foods[0], portions: 0.5 }])
      await w.find('.picked .van-stepper__minus').trigger('click')
      expect(current(w)).toEqual([{ food: foods[0], portions: 0 }])
      await w.find('.picked .del').trigger('click')
      expect(current(w)).toEqual([])
    })
  })
})

it('搜索没有结果时说明如何重试，换词后消失', async () => {
  const w = mount_()
  await w.get('input').setValue('找不到的食物')
  expect(w.text()).toContain('没找到')
  await w.get('input').setValue('甲')
  expect(w.text()).not.toContain('没找到')
  expect(w.find('.match').exists()).toBe(true)
})

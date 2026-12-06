// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import { createAppRouter } from '../../src/router'
import SetupWizard from '../../src/pages/SetupWizard.vue'
import { freshRepo } from '../helpers'

function setup() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createAppRouter()
  const wrapper = mount(SetupWizard, { global: { plugins: [pinia, router, Vant] } })
  return { wrapper, router }
}
const btn = (w: ReturnType<typeof setup>['wrapper'], text: string) =>
  w.findAll('button').find(b => b.text().includes(text))

beforeEach(() => { setRepository(freshRepo()) })

describe('SetupWizard', () => {
  it('next is disabled until the disclaimer is accepted', async () => {
    const { wrapper } = setup()
    expect(wrapper.text()).toContain('本应用是个人参考工具，不是医疗器械')
    expect(btn(wrapper, '下一步')!.attributes('disabled')).toBeDefined()
    await wrapper.find('.van-checkbox').trigger('click')
    expect(btn(wrapper, '下一步')!.attributes('disabled')).toBeUndefined()
  })

  it('walks all steps and completes setup', async () => {
    const { wrapper, router } = setup()
    await wrapper.find('.van-checkbox').trigger('click')
    await btn(wrapper, '下一步')!.trigger('click') // -> step 2
    expect(wrapper.text()).toContain('门冬胰岛素（诺和锐）')
    expect(wrapper.text()).toContain('超速效门冬胰岛素')
    await btn(wrapper, '下一步')!.trigger('click') // -> step 3
    const inputs = wrapper.findAll('input')
    // basal time, basal units, breakfast, lunch, dinner, weight
    await inputs[1]!.setValue('20')
    await inputs[2]!.setValue('6')
    await inputs[3]!.setValue('6')
    await inputs[4]!.setValue('8')
    await btn(wrapper, '下一步')!.trigger('click') // -> step 4
    expect(wrapper.text()).toContain('12.5')
    expect(wrapper.text()).toContain('2.5')
    await btn(wrapper, '下一步')!.trigger('click') // -> step 5
    expect(wrapper.text()).toContain('5.0')
    await btn(wrapper, '完成')!.trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/trial'))
    const profile = await useRepository().getProfile()
    expect(profile).toMatchObject({ bolusInsulinId: 'aspart', penStep: 1 })
    expect(profile!.basalHabit).toMatchObject({ insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 })
    expect(router.currentRoute.value.path).toBe('/trial')
  })
})

describe('SetupWizard rulings', () => {
  async function toHabits() {
    const ctx = setup()
    await ctx.wrapper.find('.van-checkbox').trigger('click')
    await btn(ctx.wrapper, '下一步')!.trigger('click')
    await btn(ctx.wrapper, '下一步')!.trigger('click')
    return ctx
  }
  it('basal units of 0 blocks step 3', async () => {
    const { wrapper } = await toHabits()
    const inputs = wrapper.findAll('input')
    await inputs[1]!.setValue('0')
    await inputs[2]!.setValue('6')
    expect(btn(wrapper, '下一步')!.attributes('disabled')).toBeDefined()
    await inputs[1]!.setValue('10')
    expect(btn(wrapper, '下一步')!.attributes('disabled')).toBeUndefined()
  })
  it('step 5 states the default targets', async () => {
    const { wrapper } = await toHabits()
    const inputs = wrapper.findAll('input')
    await inputs[1]!.setValue('20'); await inputs[2]!.setValue('6')
    await btn(wrapper, '下一步')!.trigger('click')
    await btn(wrapper, '下一步')!.trigger('click')
    expect(wrapper.text()).toContain('默认目标血糖 6.5，餐后理想区间 5.5–7.8；校准期整体高 0.5')
  })
})

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { newId, setRepository, useRepository } from '../../src/data/repo'
import { useRecordsStore } from '../../src/stores/records'
import { useProfileStore } from '../../src/stores/profile'
import CurveChart from '../../src/components/CurveChart.vue'
import CurvePage from '../../src/pages/CurvePage.vue'
import { freshRepo } from '../helpers'

const MIN = 60_000
const DAY = 86_400_000
const NOW = new Date(2026, 0, 5, 12, 0).getTime()
const saveBg = (time: number, value: number) => useRepository().saveBg({ id: newId(), time, value, source: 'manual' })

async function setup(opts: { beforeMount?: () => void | Promise<void>; noFlush?: boolean } = {}) {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
  setRepository(freshRepo())
  const pinia = createPinia()
  setActivePinia(pinia)
  await useProfileStore().completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, NOW - 2 * DAY)
  await opts.beforeMount?.()
  const wrapper = mount(CurvePage, {
    global: { plugins: [pinia, Vant], stubs: { CurveChart: true, InsulinChart: true } },
  })
  if (!opts.noFlush) await flushPromises()
  return { wrapper, pinia }
}

beforeEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('CurvePage', () => {
  it('no reading in 24 h → empty-state copy, insulin chart shown', async () => {
    const { wrapper } = await setup()
    expect(wrapper.text()).toContain('最近 24 小时没有血糖记录。点「订正血糖」，填一个动态血糖仪的读数就能开始推算')
    expect(wrapper.findComponent({ name: 'InsulinChart' }).exists()).toBe(true)
  })
  it('estimate card from the latest reading', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 130 * MIN, 7.5) })
    expect(wrapper.find('.est-value').text()).toMatch(/^现在估计约 \d+\.\d$/)
    expect(wrapper.text()).toContain('按 09:50 的 7.5 推算，已过 2 小时 10 分')
    expect(wrapper.find('.est-value').classes()).not.toContain('stale')
  })
  it('the "since" text advances with the minute timer', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 130 * MIN, 7.5) })
    vi.advanceTimersByTime(60_000); vi.setSystemTime(NOW + 60_000); await flushPromises()
    expect(wrapper.text()).toContain('已过 2 小时 11 分')
  })
  it('over 4 h → greyed with the stale hint', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 300 * MIN, 7.5) })
    expect(wrapper.find('.est-value').classes()).toContain('stale')
    expect(wrapper.text()).toContain('隔得越久越不准，看一下动态血糖仪并订正')
  })
  it('estimate under the safe low → low class and hint', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 5 * MIN, 4.4) })
    expect(wrapper.find('.est-value').classes()).toContain('low')
    expect(wrapper.text()).toContain('估计偏低，看一下动态血糖仪')
  })
  it('estimate below 2 shows <2', async () => {
    const { wrapper } = await setup({
      beforeMount: async () => {
        await saveBg(NOW - 180 * MIN, 3.0)
        await useRepository().saveDose({ id: newId(), time: NOW - 180 * MIN, insulinId: 'aspart', units: 10, role: 'bolus', source: 'manual' })
      },
    })
    expect(wrapper.find('.est-value').text()).toBe('现在估计约 <2')
  })
  it('stats card appears with a counted pair', async () => {
    const { wrapper } = await setup({ beforeMount: async () => { await saveBg(NOW - 360 * MIN, 8); await saveBg(NOW - 180 * MIN, 6) } })
    expect(wrapper.text()).toContain('最近 24 小时对比 1 次：')
  })
  it('does not show the empty state or estimate before loading finishes', async () => {
    const { wrapper } = await setup({ noFlush: true })
    expect(wrapper.text()).not.toContain('最近 24 小时没有血糖记录')
    expect(wrapper.find('.est-value').exists()).toBe(false)
    await flushPromises()
    expect(wrapper.text()).toContain('最近 24 小时没有血糖记录')
  })
  it('load failure → error text, no estimate card', async () => {
    const { wrapper } = await setup({
      beforeMount: () => { vi.spyOn(useRepository(), 'listBg').mockRejectedValue(new Error('boom')) },
    })
    expect(wrapper.text()).toContain('读取记录失败，请稍后再试')
    expect(wrapper.find('.estimate').exists()).toBe(false)
  })
  it('stale and low together → both classes and both hints', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 300 * MIN, 4.4) })
    const cls = wrapper.find('.est-value').classes()
    expect(cls).toContain('stale'); expect(cls).toContain('low')
    expect(wrapper.text()).toContain('隔得越久越不准，看一下动态血糖仪并订正')
    expect(wrapper.text()).toContain('估计偏低，看一下动态血糖仪')
  })
  it('no reading: insulin tab by default, BG tab shows the placeholder', async () => {
    const { wrapper } = await setup()
    expect(wrapper.findComponent({ name: 'InsulinChart' }).exists()).toBe(true)
    await wrapper.findAll('.seg button').find(b => b.text() === '推算血糖')!.trigger('click')
    expect(wrapper.text()).toContain('还没有可推算的血糖')
    expect(wrapper.findComponent(CurveChart).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'InsulinChart' }).exists()).toBe(false)
  })
  it('with a reading: BG tab by default, toggles to insulin', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 30 * MIN, 7) })
    expect(wrapper.findComponent(CurveChart).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'InsulinChart' }).exists()).toBe(false)
    await wrapper.findAll('.seg button').find(b => b.text() === '胰岛素作用曲线')!.trigger('click')
    expect(wrapper.findComponent({ name: 'InsulinChart' }).exists()).toBe(true)
    expect(wrapper.findComponent(CurveChart).exists()).toBe(false)
  })
  it('visibilitychange to visible reloads records', async () => {
    const { wrapper } = await setup()
    expect(wrapper.find('.est-value').exists()).toBe(false)
    await saveBg(NOW - 10 * MIN, 7.5)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(wrapper.text()).toContain('按 11:50 的 7.5 推算')
  })
  it('CurveChart gets the window, markers and exercise spans', async () => {
    const { wrapper } = await setup({
      beforeMount: async () => {
        await saveBg(NOW - 60 * MIN, 7)
        await useRepository().saveDose({ id: newId(), time: NOW - 40 * MIN, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' })
        await useRepository().saveMeal({ id: newId(), time: NOW - 30 * MIN, items: [], totalCarbs: 45, absorptionMin: 120 })
        await useRepository().saveExercise({ id: newId(), time: NOW - 20 * MIN, kind: 'walk', durationMin: 30, source: 'manual' })
      },
    })
    expect(useRecordsStore().exercises).toHaveLength(1)
    const props = wrapper.findComponent(CurveChart).props()
    expect(props.from).toBe(NOW - 720 * MIN)
    expect(props.to).toBe(NOW + 360 * MIN)
    const texts = props.markers.map(m => m.text)
    expect(texts).toContain('吃 45 克')
    expect(texts.some(t => t.endsWith(' 4'))).toBe(true)
    expect(props.exercises).toEqual([{ from: NOW - 20 * MIN, to: NOW + 10 * MIN, label: '走路' }])
  })
})

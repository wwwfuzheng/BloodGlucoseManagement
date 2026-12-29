// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository } from '../../src/data/repo'
import type { BreakfastAdvice } from '../../src/engine/breakfastIcr'
import { useProfileStore } from '../../src/stores/profile'
import type { BreakfastReport } from '../../src/ui/breakfast'
import BreakfastPanel from '../../src/components/BreakfastPanel.vue'
import { freshRepo } from '../helpers'

const TIGHTEN: BreakfastAdvice = { kind: 'tighten', value: 10.1, low: 9.8, high: 10.1 }
const START: BreakfastAdvice = { kind: 'start', value: 10.9, low: 9.3, high: 10.9 }
const NOW = new Date(2026, 0, 5, 12).getTime()

beforeEach(async () => {
  setRepository(freshRepo())
  setActivePinia(createPinia())
  await useProfileStore().completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1, icr: 12.5, isf: 2.5,
  }, NOW)
})
enableAutoUnmount(afterEach)

function show(advice: BreakfastAdvice, more: Partial<BreakfastReport> = {}, busy = false) {
  const report: BreakfastReport = { advice, total: 5, usable: 5, days: 5, meanError: 1, reasons: [], ...more }
  return mount(BreakfastPanel, { props: { report, busy }, global: { plugins: [Vant] } })
}
const links = (w: ReturnType<typeof show>) => w.findAll('a').map(a => [a.text(), a.attributes('href')])
const SETTINGS = '#/settings?section=params'
const MEASURE = ['先测早上不吃不打会升多少', '#/calibrate']

it('写现在的早餐系数、建议和理由，点按钮只发出事件', async () => {
  const profile = useProfileStore()
  await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 10.9 }, NOW + 1)
  const w = show(TIGHTEN)
  expect(w.get('h2').text()).toBe('早餐系数')
  for (const text of ['现在 10.9', '建议改成 10.1', '近 14 天有 5 天早餐能比较，实测平均比预计高约 1.0。',
    '算下来约 9.8–10.1 克/单位，取打得较少的一头。']) expect(w.text()).toContain(text)
  expect(w.text()).not.toContain('没用上')
  expect(links(w)).toEqual([['自己填，或停用', SETTINGS]])
  await w.get('button').trigger('click')
  expect(w.get('button').text()).toBe('改成 10.1')
  expect(w.emitted('adopt')).toHaveLength(1)
  expect(profile.params!.icrBreakfast).toBe(10.9)
})

it('没设时写和全天一样，链接不提停用；给起点时要先测早上会升多少', () => {
  const w = show(START)
  expect(w.text()).toContain('现在和全天一样')
  expect(w.get('button').text()).toBe('设为 10.9')
  expect(links(w)).toEqual([MEASURE, ['自己填', SETTINGS]])
  expect(links(show({ ...START, value: 11.3, low: 11.3, high: 11.3 }))[0]).toEqual(MEASURE)
})

it('第一次多打前都要先测早上会升多少：没设时按记录改小也有这个链接，设了以后没有', async () => {
  expect(links(show(TIGHTEN))).toEqual([MEASURE, ['自己填', SETTINGS]])
  for (const advice of [{ kind: 'keep', reason: 'close' }, { kind: 'wait', reason: 'risk' }] as const) {
    expect(links(show(advice))).toEqual([['自己填', SETTINGS]])
  }
  await useProfileStore().setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 10.9 }, NOW + 1)
  expect(links(show(TIGHTEN))).toEqual([['自己填，或停用', SETTINGS]])
})

it('测出过早上会升、还没启用：没有按钮，设没设过都有去测的链接', async () => {
  const dawn: BreakfastAdvice = { kind: 'wait', reason: 'dawn' }
  const w = show(dawn)
  expect(w.get('strong').text()).toBe('先测早上会升多少')
  expect(w.text()).toContain('早上不吃也会升，先把「早上会升」测完。')
  expect(w.find('button').exists()).toBe(false)
  expect(links(w)).toEqual([MEASURE, ['自己填', SETTINGS]])
  await useProfileStore().setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 10.9 }, NOW + 1)
  expect(links(show(dawn))).toEqual([MEASURE, ['自己填，或停用', SETTINGS]])
})

it('复盘时间设成 2 小时，写明为什么没法比较；2.5 小时以上不写', async () => {
  const line = '复盘时间设的是 2 小时，早餐多半还没吸收完，没法比较。可以在设置里改成 3 小时或更久。'
  const profile = useProfileStore(), few: BreakfastAdvice = { kind: 'wait', reason: 'few' }
  expect(show(few).text()).not.toContain('复盘时间')
  await profile.updateProfile({ reviewDelayMin: 120 })
  for (const advice of [few, START]) expect(show(advice).findAll('p').map(p => p.text())).toContain(line)
  await profile.updateProfile({ reviewDelayMin: 150 })
  expect(show(few).text()).not.toContain('复盘时间')
})

it('有早餐没用上时写几次和主要原因', () => {
  const few: BreakfastAdvice = { kind: 'wait', reason: 'few' }
  expect(show(few, { usable: 2, reasons: ['期间有额外进食'] }).text()).toContain('有 3 次早餐没用上，主要是：期间有额外进食')
  expect(show(few, { usable: 2, reasons: ['期间有额外进食', '已标记有干扰'] }).text()).toContain('主要是：期间有额外进食、已标记有干扰')
  const unexplained = show(few, { usable: 4 }).text()
  expect(unexplained).toContain('有 1 次早餐没用上')
  expect(unexplained).not.toContain('主要是')
})

it('不给数时没有按钮，保存中按钮不能点', async () => {
  expect(show({ kind: 'wait', reason: 'risk' }).find('button').exists()).toBe(false)
  const w = show(START, {}, true)
  await w.get('button').trigger('click')
  expect(w.emitted('adopt')).toBeUndefined()
})

it('算出来的数存不了时，只留自己填的入口', async () => {
  await useProfileStore().setParams({ icr: 2.1, isf: 2.5, icrBreakfast: undefined }, NOW + 1)
  const w = show({ kind: 'start', value: 1.9, low: 1.9, high: 1.9 })
  expect(w.find('button').exists()).toBe(false)
  expect(w.text()).not.toContain('1.9')
  expect(links(w)).toEqual([['自己填', SETTINGS]])
})

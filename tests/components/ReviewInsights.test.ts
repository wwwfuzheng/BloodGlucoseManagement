// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository } from '../../src/data/repo'
import { useProfileStore } from '../../src/stores/profile'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import type { ReviewRow } from '../../src/ui/reviewEvidence'
import ReviewInsights from '../../src/components/ReviewInsights.vue'
import { DAWN, freshRepo } from '../helpers'

const now = new Date(2026, 5, 30, 18).getTime()
const start = new Date(2026, 5, 22, 8).getTime()
const time = start + 120 * 60000

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  setRepository(freshRepo())
  setActivePinia(createPinia())
  await useProfileStore().completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, start)
})
enableAutoUnmount(afterEach)
afterEach(() => vi.useRealTimers())

it('切换近 7、14、30 天，显示当前版本的误差和低血糖提醒，不提供用药操作', async () => {
  const row: ReviewRow = {
    trial: {
      id: 'one', createdAt: start, paramVersionId: useProfileStore().params!.id, targets: DEFAULT_TARGETS, warnings: [],
      form: { insulinId: 'aspart', units: 6, bg: 8, carbs: 40, trend: 'flat', absorptionMin: 180, mealOffsetMin: 0 },
      prediction: [{ t: start, bg: 8 }, { t: time, bg: 7 }], review: { actualBg: 9, dueAt: time },
    },
    quality: 'standard', low: false, reasons: [],
    points: [{ time, value: 9, minutes: 120, predicted: 7, end: false }],
  }
  const w = mount(ReviewInsights, { props: { rows: [row], now }, global: { stubs: { ReviewChart: true } } })
  const buttons = w.findAll('button')
  expect(buttons.map(b => b.text())).toEqual(['近 7 天', '近 14 天', '近 30 天'])
  expect(buttons[1]!.attributes('aria-pressed')).toBe('true')
  await buttons[0]!.trigger('click')
  expect(w.text()).toContain('还没有')
  await buttons[1]!.trigger('click')
  expect(buttons[1]!.attributes('aria-pressed')).toBe('true')
  expect(w.text()).toContain('平均相差约 2.0')
  expect(w.text()).toContain('早餐')
  expect(w.text()).toContain('约 2 小时')
  // 上面的卡片会给早餐系数的建议，这里要和它说得一致
  expect(w.text()).toContain('发现低血糖时优先核对风险。这些差距只能说明记录的情况，不能直接用来改剂量。')
  expect(w.text()).toContain('这些差距只能说明记录的情况，不能直接用来改剂量。早餐系数看上面的建议，改哪个系数都请先和医生核对。')
  const profile = useProfileStore(), before = profile.params!
  profile.params = { ...before, dawn: DAWN }
  await w.vm.$nextTick()
  expect(w.text()).toContain('这些差距只能说明记录的情况，不能直接用来改剂量。「早上会升」看上面的建议，改哪个系数都请先和医生核对。')
  expect(w.text()).not.toContain('早餐系数')
  profile.params = before
  await buttons[2]!.trigger('click')
  await w.setProps({ rows: [{ ...row, quality: 'excluded', low: true, firstLowAt: time, reasons: ['有加餐'] }] })
  expect(w.text()).toContain('低血糖')
  expect(w.text()).toContain('有加餐')
  expect(w.text()).not.toContain('平均相差约 2.0')
})

it('主视图明确下一步、三餐缺少记录，不能让单次误差变成系数判断', () => {
  const w = mount(ReviewInsights, { props: { rows: [], now }, global: { stubs: { ReviewChart: true } } })
  expect(w.get('.next-step').text()).toContain('正在积累记录')
  expect(w.get('.next-step').text()).toContain('不用')
  const meals = w.findAll('.meal-line')
  expect(meals.map(m => m.text().slice(0, 2))).toEqual(['早餐','午餐','晚餐'])
  for (const meal of meals) expect(meal.text()).toContain('记录不足')
})

it('午餐反复同向偏离，显示同餐前期样本和核对步骤，旧手记低血糖会隐藏比较', async () => {
  const store = useProfileStore()
  const { candidateKey } = await import('../../src/ui/candidate')
  const rows = [3,4,5,20,21,22].map((day):ReviewRow => {
    const at = new Date(2026, 5, day, 12).getTime(), measured = at + 180 * 60000
    const value = day < 10 ? 8 : 11
    return {
      trial: { id:'r'+day, createdAt:at, paramVersionId:store.params!.id, targets:DEFAULT_TARGETS, warnings:[],
        form:{bg:8,insulinId:'aspart',units:4,carbs:40,trend:'flat',absorptionMin:180,mealOffsetMin:0},
        prediction:[{t:at,bg:8},{t:measured,bg:7}],review:{dueAt:measured,actualBg:value},
        context:{contextKey:candidateKey(store.profile!),durationMin:300,iob:0,curveOverrides:{},exerciseScale:1,basalHabit:store.profile!.basalHabit} },
      quality:'strong', low:false, reasons:[], points:[{time:measured,value,predicted:7,minutes:180,end:false}],
    }
  })
  const w = mount(ReviewInsights, { props: { rows, now }, global: { stubs: { ReviewChart: true } } })
  expect(w.get('.next-step').text()).toContain('午餐')
  expect(w.get('.next-step').text()).toContain('饭量')
  expect(w.get('.meal-line.high').text()).toContain('实测都高于预计')
  expect(w.get('.previous').text()).toContain('前 14 天')
  expect(w.get('.previous').text()).toContain('1.0')
  const b = { id:'low', source:'manual' as const, value:3.2, time:new Date(2026, 5, 12, 12).getTime() }
  await w.setProps({ bg:[b] })
  expect(w.find('.previous').exists()).toBe(false)
  await w.setProps({ bg:[{ ...b, time:now }] })
  expect(w.get('.risk').text()).toContain('低血糖')
  expect(w.get('.risk a').attributes('href')).toBe('#/records?at=' + now)
  expect(w.get('.risk').text()).toContain('近 14 天出现过低血糖')
  expect(w.find('.meal-line.high').exists()).toBe(false)
  expect(w.find('.previous').exists()).toBe(false)
})

it('低血糖只在 8 天前时，看近 7 天不提醒，看近 14 天写明是近 14 天', async () => {
  const at = now - 8 * 86_400_000
  const w = mount(ReviewInsights, {
    props: { rows: [], now, bg: [{ id: 'low', source: 'manual', value: 3.2, time: at }] },
    slots: { default: '<p class="mine">系数</p>' }, global: { stubs: { ReviewChart: true } },
  })
  expect(w.get('.risk').text()).toContain('近 14 天出现过低血糖')
  expect(w.get('.risk-note').text()).toBe('近 14 天出现过低血糖，先看最上面的提醒。这段时间不判断三餐变化。')
  await w.findAll('button').find(b => b.text() === '近 7 天')!.trigger('click')
  expect(w.find('.risk-note').exists()).toBe(false)
  expect(w.find('.risk').exists()).toBe(false)
  expect(w.find('.mine').exists()).toBe(true)
})

it('同期的其他系数写出那一版的早餐系数', async () => {
  const store = useProfileStore()
  await store.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9 }, start + 1000)
  const paramVersionId = store.params!.id
  await store.setParams({ icr: 11, isf: 2.5, icrBreakfast: undefined }, start + 2000)
  const row: ReviewRow = {
    trial: {
      id: 'old', createdAt: start + 1500, paramVersionId, targets: DEFAULT_TARGETS, warnings: [],
      form: { insulinId: 'aspart', units: 6, bg: 8, carbs: 40, trend: 'flat', absorptionMin: 180, mealOffsetMin: 0 },
      prediction: [{ t: start, bg: 8 }, { t: time, bg: 7 }], review: { actualBg: 9, dueAt: time },
    },
    quality: 'standard', low: false, reasons: [],
    points: [{ time, value: 9, minutes: 120, predicted: 7, end: false }],
  }
  const w = mount(ReviewInsights, { props: { rows: [row], now }, global: { stubs: { ReviewChart: true } } })
  await new Promise(r => setTimeout(r, 30))
  await flushPromises()
  expect(w.find('.history').text()).toContain('碳水系数 12.5 · 早餐 9 · 敏感系数 2.5')
})

it('作用末期反复偏高时，设了早餐系数就写明该核对早餐的还是全天的', async () => {
  const store = useProfileStore()
  const { candidateKey } = await import('../../src/ui/candidate')
  const show = (icrBreakfast?: number) => store.setParams({ icr: 12.5, isf: 2.5, icrBreakfast }, now - 1000).then(() => {
    const rows = [24, 25, 26].map((day): ReviewRow => {
      const at = new Date(2026, 5, day, 8).getTime(), measured = at + 180 * 60000, end = at + 300 * 60000
      return {
        trial: { id: 'r' + day, createdAt: at, paramVersionId: store.params!.id, targets: DEFAULT_TARGETS, warnings: [],
          form: { bg: 8, insulinId: 'aspart', units: 4, carbs: 40, trend: 'flat', absorptionMin: 180, mealOffsetMin: 0 },
          prediction: [{ t: at, bg: 8 }, { t: end, bg: 7 }], review: { dueAt: measured, actualBg: 7 },
          context: { contextKey: candidateKey(store.profile!), durationMin: 300, iob: 0, curveOverrides: {}, exerciseScale: 1, basalHabit: store.profile!.basalHabit } },
        quality: 'strong', low: false, reasons: [],
        points: [{ time: measured, value: 7, predicted: 7, minutes: 180, end: false }, { time: end, value: 10, predicted: 7, minutes: 300, end: true }],
      }
    })
    return mount(ReviewInsights, { props: { rows, now }, global: { stubs: { ReviewChart: true } } }).get('.next-step').text()
  })
  expect(await show()).toContain('再和医生核对碳水系数。')
  expect(await show(10.9)).toContain('再和医生核对早餐碳水系数。')
})

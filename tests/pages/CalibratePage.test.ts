// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import type { CalibRecord } from '../../src/data/schema'
import { createAppRouter } from '../../src/router'
import { useProfileStore } from '../../src/stores/profile'
import CalibratePage from '../../src/pages/CalibratePage.vue'
import Banners from '../../src/components/Banners.vue'
import SettingsPage from '../../src/pages/SettingsPage.vue'
import { useRecordsStore } from '../../src/stores/records'
import { freshRepo } from '../helpers'

const ui = vi.hoisted(() => ({ confirm: vi.fn(), fail: vi.fn(), success: vi.fn(), dialog: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()),
  showConfirmDialog: ui.confirm, showFailToast: ui.fail, showSuccessToast: ui.success, showDialog: ui.dialog,
}))

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const NOW = new Date(2026, 0, 5, 12, 0).getTime()
const done = (over: Partial<CalibRecord>): CalibRecord => ({
  id: crypto.randomUUID(), kind: 'basal', insulinId: 'aspart', startedAt: NOW - 5 * HOUR, dueAt: NOW - HOUR, startBg: 8,
  status: 'done', finishedAt: NOW - HOUR, minBg: 7.5, maxBg: 8.5, ...over,
})
const corr = (h: number, endBg = 9): CalibRecord =>
  done({ kind: 'correction', startedAt: NOW - h * HOUR, startBg: 13, units: 2, endBg, minBg: undefined, maxBg: undefined })
const running = (over: Partial<CalibRecord> = {}): CalibRecord => done({
  id: 'run', kind: 'meal', startedAt: NOW - HOUR, dueAt: NOW + 4 * HOUR, startBg: 9, units: 3, carbs: 45,
  status: 'running', finishedAt: undefined, minBg: undefined, maxBg: undefined, ...over,
})

async function setup(tests: CalibRecord[] = [], before?: () => Promise<void>) {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
  setRepository(freshRepo())
  const pinia = createPinia()
  setActivePinia(pinia)
  const profile = useProfileStore()
  await profile.completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1, icr: 12.5, isf: 2.5,
  }, NOW - 30 * DAY)
  for (const t of tests) await useRepository().saveCalibTest(t)
  await before?.()
  const router = createAppRouter()
  const w = mount(CalibratePage, { global: { plugins: [pinia, router, Vant] } })
  await settle()
  return { w, profile, router, pinia, repo: useRepository() }
}
type W = Awaited<ReturnType<typeof setup>>['w']
const settle = () => new Promise(r => setTimeout(r, 30)).then(() => flushPromises())
const click = async (w: W, sel: string) => { await w.find(sel).trigger('click'); await settle() }
const tickAll = async (w: W) => { for (const c of w.findAll('.start-form .van-checkbox')) await c.trigger('click'); await settle() }

beforeEach(() => {
  vi.useRealTimers()
  for (const m of Object.values(ui)) m.mockReset()
  ui.confirm.mockResolvedValue('confirm')
})

describe('CalibratePage', () => {
  it('first visit: three steps, only the basal check can start', async () => {
    const { w } = await setup()
    expect(w.findAll('.step')).toHaveLength(3)
    expect(w.find('.step-basal .start-btn').exists()).toBe(true)
    expect(w.find('.step-meal .start-btn').exists()).toBe(false)
    expect(w.find('.step-correction .start-btn').exists()).toBe(false)
    expect(w.find('.step-meal').text()).toContain('先做完第 1 步')
    expect(w.text()).toContain('开始前先和医生确认')
    expect(w.find('.result').exists()).toBe(false)
    expect(w.find('.restart').exists()).toBe(false)
  })

  it('basal: start needs a fitting glucose and every box ticked, then shows the running card', async () => {
    const { w, repo } = await setup()
    await click(w, '.step-basal .start-btn')
    const go = () => w.find('.start-form .go')
    expect(go().attributes('disabled')).toBeDefined()
    await w.find('.start-form .num').setValue('6')
    expect(w.find('.start-form').text()).toContain('起点要在 6.5–10.0 之间，现在偏低')
    await w.find('.start-form .num').setValue('8')
    await settle()
    expect(go().attributes('disabled')).toBeDefined()
    await tickAll(w)
    expect(go().attributes('disabled')).toBeUndefined()
    await click(w, '.start-form .go')
    expect(w.find('.running').text()).toContain('查长效')
    expect(w.find('.running').text()).toContain('16:00')
    expect(w.find('.running').text()).toContain('还要 4 小时')
    expect(w.find('.start-btn').exists()).toBe(false)
    expect((await repo.listCalibTests())[0]).toMatchObject({ kind: 'basal', status: 'running', startBg: 8 })
  })

  it('reasons for not starting replace the form', async () => {
    const { w } = await setup([], async () => {
      await useRepository().saveDose({ id: 'd', time: NOW - 2 * HOUR, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' })
    })
    await click(w, '.step-basal .start-btn')
    expect(w.find('.step-basal').text()).toContain('还有短效没起完作用，15:00 以后再测')
    expect(w.find('.start-form .num').exists()).toBe(false)
  })

  it('meal: offers the doses that passed the safety check and records after confirming', async () => {
    const { w, repo } = await setup([done({})])
    await click(w, '.step-meal .start-btn')
    await w.find('.start-form .num').setValue('10')
    await w.find('.start-form input[name="carbs"]').setValue('50')
    await settle()
    expect(w.findAll('.units button').map(b => b.text())).toEqual(['3', '4'])
    expect(w.find('.units button.on').exists()).toBe(false) // never picks one for the user
    await tickAll(w)
    expect(w.find('.start-form .go').attributes('disabled')).toBeDefined()
    await w.findAll('.units button')[0]!.trigger('click')
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '.start-form .go')
    expect(await repo.listDoses(0, NOW + DAY)).toEqual([])
    await click(w, '.start-form .go')
    expect(ui.confirm.mock.lastCall![0].message).toContain('3 单位')
    expect(await repo.listDoses(0, NOW + DAY)).toMatchObject([{ units: 3 }])
    expect(await repo.listMeals(0, NOW + DAY)).toMatchObject([{ totalCarbs: 50 }])
    expect(w.find('.running').text()).toContain('17:00')
  })

  it('refused after the injection: says to record the dose and not inject again', async () => {
    const { w, repo } = await setup([done({})])
    await click(w, '.step-correction .start-btn')
    await w.find('.start-form .num').setValue('13')
    await settle()
    await tickAll(w)
    await w.findAll('.units button')[0]!.trigger('click')
    vi.spyOn(repo, 'saveCalibTest').mockRejectedValueOnce(new Error('存不下'))
    await click(w, '.start-form .go')
    expect(ui.dialog.mock.lastCall![0].message).toContain('存不下')
    expect(ui.dialog.mock.lastCall![0].message).toContain('如果针已经打了，请到「记录」里补记，不要再打一针')
    vi.setSystemTime(NOW + 16 * MIN); vi.advanceTimersByTime(MIN)
    await settle()
    expect(w.find('.start-form').text()).toContain('如果针已经打了，请到「记录」里补记，不要再打一针')
  })

  it('a dose that is no longer offered is unselected when the glucose changes', async () => {
    const { w } = await setup([done({})])
    await click(w, '.step-correction .start-btn')
    await w.find('.start-form .num').setValue('13')
    await settle()
    await w.findAll('.units button')[1]!.trigger('click')
    expect(w.find('.units button.on').text()).toBe('2')
    await w.find('.start-form .num').setValue('12')
    await settle()
    expect(w.findAll('.units button').map(b => b.text())).toEqual(['1'])
    expect(w.find('.units button.on').exists()).toBe(false)
  })

  it('correction above 13.9 adds the ketone box', async () => {
    const { w } = await setup([done({})])
    await click(w, '.step-correction .start-btn')
    await w.find('.start-form .num').setValue('13')
    await settle()
    const n = w.findAll('.start-form .van-checkbox').length
    await w.find('.start-form .num').setValue('14.5')
    await settle()
    expect(w.findAll('.start-form .van-checkbox')).toHaveLength(n + 1)
    expect(w.find('.start-form').text()).toContain('查过酮体，没有')
  })

  it('glucose older than 15 minutes is cleared', async () => {
    const { w } = await setup()
    await click(w, '.step-basal .start-btn')
    await w.find('.start-form .num').setValue('8')
    vi.advanceTimersByTime(16 * MIN); vi.setSystemTime(NOW + 16 * MIN); vi.advanceTimersByTime(MIN)
    await settle()
    expect((w.find('.start-form .num').element as HTMLInputElement).value).toBe('')
    expect(w.find('.start-form').text()).toContain('血糖填了超过 15 分钟，请重新填')
  })

  it('running: the low button stops the test and says what to do', async () => {
    const { w, repo } = await setup([done({}), running()])
    expect(w.find('.running').text()).toContain('低于 5.0')
    expect(w.find('.running .finish').exists()).toBe(false)
    await click(w, '.running .stop-low')
    expect(ui.confirm).not.toHaveBeenCalled() // nothing in the way when low
    expect(w.find('.low-stop').text()).toContain('先吃 15 克快糖，15 分钟后复测')
    expect(w.find('.low-stop a').attributes('href')).toBe('#/trial')
    expect((await repo.listCalibTests()).find(t => t.id === 'run')).toMatchObject({ status: 'void', voidReason: 'low' })
  })

  it('the start form is gone once a test runs, and does not come back after it ends', async () => {
    const { w } = await setup()
    await click(w, '.step-basal .start-btn')
    await w.find('.start-form .num').setValue('8')
    await settle()
    await tickAll(w)
    await click(w, '.start-form .go')
    expect(w.find('.start-form').exists()).toBe(false)
    await click(w, '.running .cancel')
    expect(w.find('.start-form').exists()).toBe(false)
    expect(w.find('.step-basal .start-btn').exists()).toBe(true)
  })

  it('cancel asks first and keeps the records', async () => {
    const { w, repo } = await setup([done({}), running()])
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '.running .cancel')
    expect((await repo.listCalibTests()).find(t => t.id === 'run')!.status).toBe('running')
    await click(w, '.running .cancel')
    expect((await repo.listCalibTests()).find(t => t.id === 'run')).toMatchObject({ status: 'void', voidReason: 'cancelled' })
  })

  it('due: fill the result', async () => {
    const { w, repo } = await setup([done({}), running({ kind: 'basal', units: undefined, carbs: undefined, startBg: 8, dueAt: NOW - MIN })])
    await w.find('input[name="minBg"]').setValue('7.6')
    await w.find('input[name="maxBg"]').setValue('9.9')
    await click(w, '.running .finish')
    expect((await repo.listCalibTests()).find(t => t.id === 'run')).toMatchObject({ status: 'done', minBg: 7.6, maxBg: 9.9 })
    expect(w.find('.step-basal').text()).toContain('没通过')
    expect(w.find('.step-basal').text()).toContain('找医生')
    expect(w.find('.step-meal .start-btn').exists()).toBe(false)
  })

  it('a voided result explains why', async () => {
    const { w } = await setup([done({}), running({ dueAt: NOW - MIN, doseId: 'gone' })]) // its dose record was deleted
    await w.find('input[name="endBg"]').setValue('9.5')
    await click(w, '.running .finish')
    expect(ui.dialog.mock.lastCall![0].message).toContain('这次不算')
  })

  it('result: range, save after confirming, then nothing left to save', async () => {
    const { w, profile, repo } = await setup([done({}), corr(60), corr(30)]) // ISF 2.0
    expect(w.find('.result').text()).toContain('敏感系数约 1.8–2.2（现在 2.5）')
    expect(w.find('.result').text()).toContain('碳水系数还没测完，先保持 12.5')
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '.result .save')
    expect(profile.params!.isf).toBe(2.5)
    await click(w, '.result .save')
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 2, source: 'calibrated' })
    expect(await repo.listParamVersions()).toHaveLength(2)
    expect(w.find('.result .save').exists()).toBe(false)
    expect(w.find('.result').text()).toContain('现在的系数已经和测试结果一致')
  })

  it('a big change is limited and says so; scattered results offer nothing', async () => {
    const { w } = await setup([done({}), corr(60, 10.5), corr(30, 10.5)])
    expect(w.find('.result .save').text()).toContain('敏感系数 1.9')
    expect(w.find('.result').text()).toContain('一次最多小 25%')
    const { w: w2 } = await setup([done({}), corr(60, 12), corr(50, 11), corr(40, 9), corr(30, 7), corr(29, 3)])
    expect(w2.find('.result .save').exists()).toBe(false)
    expect(w2.text()).toContain('波动主要不是系数造成的')
    expect(w2.find('.step-correction .start-btn').exists()).toBe(false)
  })

  it('a result far from the habit estimate asks a second time', async () => {
    // habit estimate: ISF 2.5; measured (13 − 1.6) ÷ 2 = 5.7
    const { w, profile } = await setup([done({}), corr(60, 1.6), corr(30, 1.6)])
    ui.confirm.mockResolvedValueOnce('confirm').mockRejectedValueOnce('cancel')
    await click(w, '.result .save')
    expect(ui.confirm.mock.calls.map(c => c[0].message).join()).toContain('敏感系数 与按习惯估算的 2.5 相差较大')
    expect(profile.params!.isf).toBe(2.5)
  })

  it('restart asks, then clears', async () => {
    const { w, repo } = await setup([done({}), corr(30)])
    await click(w, '.restart')
    expect(ui.confirm).toHaveBeenCalledTimes(1)
    expect(await repo.listCalibTests()).toEqual([])
    expect(w.find('.step-basal .start-btn').exists()).toBe(true)
  })

  it('a load failure shows an error and no way to start', async () => {
    const { w } = await setup([], async () => { vi.spyOn(useRepository(), 'listCalibTests').mockRejectedValue(new Error('boom')) })
    expect(w.text()).toContain('读取记录失败，请稍后再试')
    expect(w.find('.start-btn').exists()).toBe(false)
  })
})

describe('entry points', () => {
  it('settings → 计算系数 links to the wizard', async () => {
    const { pinia, router } = await setup()
    await router.push('/settings')
    const s = mount(SettingsPage, { global: { plugins: [pinia, router, Vant] } })
    await settle()
    await s.findAll('.van-collapse-item__title').find(t => t.text().startsWith('计算系数'))!.trigger('click')
    await settle()
    await s.find('.calibrate-entry').trigger('click')
    await settle()
    expect(router.currentRoute.value.path).toBe('/calibrate')
  })
  it('the trial page banner shows a running test and then that it is due', async () => {
    const { pinia } = await setup([running()])
    await useRecordsStore().loadRecent(NOW)
    const b = mount(Banners, { props: { now: NOW }, global: { plugins: [pinia, Vant] } })
    await settle()
    expect(b.find('.calib').text()).toContain('快速校准（定量餐）进行中：16:00 之前不要再吃东西、打短效')
    expect(b.find('.calib a').attributes('href')).toBe('#/calibrate')
    await b.setProps({ now: NOW + 5 * HOUR })
    expect(b.find('.calib').text()).toContain('快速校准（定量餐）到时间了')
  })
  it('no banner without a running test', async () => {
    const { pinia } = await setup([done({})])
    const b = mount(Banners, { props: { now: NOW }, global: { plugins: [pinia, Vant] } })
    await settle()
    expect(b.find('.calib').exists()).toBe(false)
  })
})

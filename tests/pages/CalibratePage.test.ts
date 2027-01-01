// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import type { CalibRecord } from '../../src/data/schema'
import { createAppRouter } from '../../src/router'
import { useProfileStore } from '../../src/stores/profile'
import CandidatePanel from '../../src/components/CandidatePanel.vue'
import { predictedAt } from '../../src/engine/review'
import { useTrialStore } from '../../src/stores/trial'
import { useCalibrateStore } from '../../src/stores/calibrate'
import { readReviewRows } from '../../src/stores/reviews'
import CalibratePage from '../../src/pages/CalibratePage.vue'
import Banners from '../../src/components/Banners.vue'
import SettingsPage from '../../src/pages/SettingsPage.vue'
import { useRecordsStore } from '../../src/stores/records'
import type { DawnRise } from '../../src/engine/types'
import { freshRepo, saveDawnVersion } from '../helpers'

const ui = vi.hoisted(() => ({ confirm: vi.fn(), fail: vi.fn(), success: vi.fn(), dialog: vi.fn(), toast: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()),
  showConfirmDialog: ui.confirm, showFailToast: ui.fail, showSuccessToast: ui.success, showDialog: ui.dialog, showToast: ui.toast,
}))

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const NOW = new Date(2026, 0, 5, 12, 0).getTime()
const done = (over: Partial<CalibRecord>): CalibRecord => ({
  id: crypto.randomUUID(), kind: 'basal', insulinId: 'aspart', startedAt: NOW - 5 * HOUR, dueAt: NOW - HOUR, startBg: 8,
  status: 'done', finishedAt: NOW - HOUR, minBg: 7.5, maxBg: 8.5, ...over,
})
const corr = (h: number, endBg = 9): CalibRecord =>
  done({ kind: 'correction', startedAt: NOW - h * HOUR, startBg: 13, units: 2, endBg, minBg: undefined, maxBg: undefined })
/** 1 月几号 17:00–22:00 测的，躲开早上会升的时段 */
const eveningCorr = (day: number): CalibRecord => {
  const at = (h: number) => new Date(2026, 0, day, h).getTime()
  return done({ kind: 'correction', startedAt: at(17), dueAt: at(22), finishedAt: at(22), startBg: 13, endBg: 9, units: 2, minBg: undefined, maxBg: undefined })
}
const running = (over: Partial<CalibRecord> = {}): CalibRecord => done({
  id: 'run', kind: 'meal', startedAt: NOW - HOUR, dueAt: NOW + 4 * HOUR, startBg: 9, units: 3, carbs: 45,
  status: 'running', finishedAt: undefined, minBg: undefined, maxBg: undefined, ...over,
})

async function setup(tests: CalibRecord[] = [], before?: () => Promise<void>, now = NOW) {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(now)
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
/** 点开始，等到「进行中」出来：保存时会重新读一遍记录，机器忙时固定等待不一定够 */
const startTest = async (w: W) => {
  await w.find('.start-form .go').trigger('click')
  await vi.waitFor(() => expect(w.find('.running').exists()).toBe(true), { timeout: 5000 })
  await settle()
}
const tickAll = async (w: W) => { for (const c of w.findAll('.start-form .van-checkbox')) await c.trigger('click'); await settle() }

beforeEach(() => {
  vi.useRealTimers()
  for (const m of Object.values(ui)) m.mockReset()
  ui.confirm.mockResolvedValue('confirm')
})

describe('CalibratePage', () => {
  it('复盘进入专项校准时能返回原选项，设置入口保留返回设置', async () => {
    const { w,router } = await setup()
    await router.push('/review?tab=params')
    await router.push('/calibrate')
    expect(w.get('h1').text()).toBe('专项校准')
    expect(w.get('.back').text()).toBe('返回复盘')
    expect(w.get('.back').attributes('href')).toContain('/review?tab=params')
    await router.push('/settings')
    await router.push('/calibrate')
    expect(w.get('.back').text()).toBe('返回设置')
  })
  it('first visit: four steps, each can start on its own', async () => {
    const { w } = await setup()
    expect(w.findAll('.step h2').map(h => h.text())).toEqual(['看长效稳不稳', '看早上会升多少', '测碳水系数', '测敏感系数'])
    expect(w.find('.intro').text()).toContain('一共四步')
    expect(w.find('.step-basal .start-btn').exists()).toBe(true)
    expect(w.find('.step-dawn .start-btn').text()).toBe('开始测')
    expect(w.find('.step-dawn .status').text()).toBe('还没测，要 2 个早上')
    expect(w.find('.step-dawn .how summary').text()).toBe('怎么测（每次 4 小时，测 2 个早上）')
    expect(w.find('.dawn-result').exists()).toBe(false)
    expect(w.find('.step-meal .start-btn').text()).toBe('开始测')
    expect(w.find('.step-correction .start-btn').text()).toBe('开始测')
    expect(w.find('.intro').text()).toContain('哪一步都可以单独测')
    expect(w.text()).not.toContain('没通过')
    expect(w.text()).toContain('开始前先和医生确认')
    expect(w.find('.step-meal .how summary').text()).toBe('怎么测（每次 5 小时，测 2 次）')
    expect(w.find('.step-meal .how').text()).toContain('12:00 开始，17:00 回来')
    expect(w.find('.step-basal .how summary').text()).toBe('怎么测（4 小时，测 1 次）')
    expect(w.find('.result').exists()).toBe(false)
    expect(w.find('.restart').exists()).toBe(false)
  })

  it('basal: start needs a fitting glucose and every box ticked, then shows the running card', async () => {
    const { w, repo } = await setup()
    expect(w.find('.step-basal .start-btn').text()).toBe('开始测')
    await click(w, '.step-basal .start-btn')
    expect(w.find('.step-basal .how').exists()).toBe(false) // 填表时步骤直接展开，不用再点
    expect(w.find('.step-basal .guide').text()).toContain('12:00 开始，16:00 回来')
    const go = () => w.find('.start-form .go')
    expect(go().attributes('disabled')).toBeDefined()
    await w.find('.start-form .num').setValue('6')
    expect(w.find('.start-form').text()).toContain('起点要在 6.5–10.0 之间，现在偏低')
    await w.find('.start-form .num').setValue('8')
    await settle()
    expect(go().attributes('disabled')).toBeDefined()
    expect(w.find('.checks').text()).toContain('今天和之前 5 天，长效的种类、时间和剂量都和现在设置里的一样')
    await tickAll(w)
    expect(go().attributes('disabled')).toBeUndefined()
    await startTest(w)
    expect(w.find('.running').text()).toContain('看长效稳不稳')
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
    expect(w.find('.pick-label').text()).toContain('预计不低于 5.0')
    expect(w.find('.pick-label').text()).toContain('仍要每小时看血糖')
    await tickAll(w)
    expect(w.find('.start-form .go').attributes('disabled')).toBeDefined()
    await w.findAll('.units button')[0]!.trigger('click')
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '.start-form .go')
    expect(await repo.listDoses(0, NOW + DAY)).toEqual([])
    await startTest(w)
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
    await vi.waitFor(() => expect(ui.dialog).toHaveBeenCalled(), { timeout: 5000 })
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
    expect(w.find('.running .rules').text()).toContain('没偏低但觉得不舒服，点「取消这次」')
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
    await startTest(w)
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

  it('读数里的逗号当小数点', async () => {
    const basal = await setup([done({}), running({ kind: 'basal', units: undefined, carbs: undefined, startBg: 6.5, dueAt: NOW - MIN })])
    await basal.w.get('input[name="minBg"]').setValue('6,1')
    await basal.w.get('input[name="maxBg"]').setValue('6。9')
    expect(basal.w.findAll('.pair input').map(i => (i.element as HTMLInputElement).value)).toEqual(['6.1', '6.9'])
    await click(basal.w, '.running .finish')
    expect((await basal.repo.listCalibTests()).find(t => t.id === 'run')).toMatchObject({ status: 'done', minBg: 6.1, maxBg: 6.9 })
    const meal = await setup([done({}), running({ dueAt: NOW - MIN })])
    await meal.w.get('input[name="endBg"]').setValue('6,1')
    await click(meal.w, '.running .finish')
    expect((await meal.repo.listCalibTests()).find(t => t.id === 'run')).toMatchObject({ status: 'done', endBg: 6.1 })
  })

  it('a voided result explains why', async () => {
    const { w } = await setup([done({}), running({ dueAt: NOW - MIN, doseId: 'gone' })]) // its dose record was deleted
    await w.find('input[name="endBg"]').setValue('9.5')
    await click(w, '.running .finish')
    expect(ui.dialog.mock.lastCall![0].message).toContain('这次不算')
  })

  it('设了早餐系数：早上的定量餐不能开始，做过的也不算进全天系数', async () => {
    const eight = new Date(2026, 0, 4, 8, 0).getTime()
    const morning = [eight, eight - DAY].map(at => done({ kind: 'meal', startedAt: at, dueAt: at + 5 * HOUR,
      finishedAt: at + 5 * HOUR, units: 4, carbs: 45, endBg: 8, minBg: undefined, maxBg: undefined }))
    const { w, profile } = await setup([done({}), ...morning])
    expect(w.find('.result').text()).not.toContain('定量餐')
    await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9 }, NOW - DAY)
    await settle()
    expect(w.find('.result').text()).toContain('早上的 2 次定量餐没有算进全天系数')
    vi.setSystemTime(new Date(2026, 0, 6, 9, 0).getTime()) // 只能往后拨：时间倒退时 Vue 会忽略点击
    await click(w, '.step-meal .start-btn')
    expect(w.find('.start-form').text()).toContain('早餐用的是单独的系数，测全天系数请等到 11:00 以后')
    expect(w.find('.start-form .go').exists()).toBe(false)
  })
  it('result: show range, begin observation after confirming, keep active version', async () => {
    const { w, profile, repo } = await setup([done({}), corr(60), corr(30)]) // ISF 2.0
    expect(w.find('.result').text()).toContain('敏感系数约 1.8–2.2（现在 2.5）')
    expect(w.find('.result').text()).toContain('碳水系数还没测完，先保持 12.5')
    expect(w.find('.result').text()).toContain('试算仍用现在的系数')
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '.result .save')
    expect(profile.params!.isf).toBe(2.5)
    await click(w, '.result .save')
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, source: 'manual' })
    expect(profile.profile?.candidate).toMatchObject({ icr: 12.5, isf: 2 })
    expect(await repo.listParamVersions()).toHaveLength(1)
    expect(w.find('.result .save').exists()).toBe(false)
    expect(w.text()).toContain('候选系数观察中')
    expect(w.get('.observing a').attributes('href')).toBe('#/review?tab=params')
  })

  it('设了早餐系数时，观察候选的确认框写明早餐系数不变', async () => {
    const { w } = await setup([done({}), corr(60), corr(30)],
      () => useProfileStore().setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9 }, NOW - 10 * DAY))
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '.result .save')
    expect(ui.confirm.mock.lastCall![0].message.split('\n')).toEqual([
      '碳水系数 12.5 → 12.5', '敏感系数 2.5 → 2', '早餐碳水系数不变，仍是 9', '只用之后的日常试算做对照。当前系数和用药建议不变。',
    ])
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

describe('第 2 步：看早上会升多少', () => {
  /** 1 月几号的几点；-1 是 12-30 */
  const clock = (day: number, h: number, m = 0) => new Date(2026, 0, day, h, m).getTime()
  const HABIT = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 }
  const fasting = (startedAt: number, [startBg, ...readings]: number[], over: Partial<CalibRecord> = {}): CalibRecord => ({
    id: 'am' + startedAt, kind: 'dawn', insulinId: 'aspart', startedAt, dueAt: startedAt + 4 * HOUR, finishedAt: startedAt + 4 * HOUR,
    startBg: startBg!, readings, basal: HABIT, status: 'done', ...over,
  })
  const STEADY = [6, 6.5, 6.2, 5.5, 6.9]
  const A = fasting(clock(3, 8), [6.1, 6.7, 7.1, 9.4, 9.8]), B = fasting(clock(4, 8, 5), [5.9, 6.3, 7.2, 8.8, 9])
  const C = fasting(clock(5, 7, 30), [6, 6.4, 6.9, 7.6, 8])
  /** 下午的第 1 步 */
  const pm = (day: number, over: Partial<CalibRecord> = {}) => done({
    id: 'pm' + day, startedAt: clock(day, 12), dueAt: clock(day, 16), finishedAt: clock(day, 16), basal: HABIT, ...over,
  })
  /** 开始了，还没填 */
  const live = (startedAt: number) => fasting(startedAt, [6.1], { id: 'run', readings: undefined, status: 'running', finishedAt: undefined })
  const AB: DawnRise = { basal: HABIT, points: [[485, 3], [540, 2.7], [545, 2.6], [600, 1.8], [605, 1.7], [660, 0.3], [665, 0.1], [720, 0]]
    .map(([min, left]) => ({ min: min!, left: left! })) }
  async function useDawn() {
    await saveDawnVersion(useRepository(), AB, NOW - 10 * DAY)
    await useProfileStore().load()
  }
  const step = (w: W, kind = 'dawn') => w.get('.step-' + kind)
  const status = (w: W, kind = 'dawn') => step(w, kind).get('.status').text()
  const lines = (w: W) => w.findAll('.dawn-result p').map(p => p.text())
  const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 })
  const lastConfirm = () => { const c = ui.confirm.mock.lastCall![0]; return { ...c, message: c.message.split('\n') } }

  describe('开始和填结果', () => {
    it('12:00 打开：写明早上几点才能开始，没有表单', async () => {
      const { w } = await setup()
      await click(w, '.step-dawn .start-btn')
      expect(step(w).text()).toContain('这一步要在 5:00–9:59 之间开始，明天 05:00 以后再来')
      expect(w.find('.start-form .go').exists()).toBe(false)
    })
    it('7:30 起点 6.1、缓慢向上：四项都勾上就能开始，不提打针，也不弹窗', async () => {
      const at = clock(5, 7, 30)
      const { w, repo } = await setup([], undefined, at)
      await click(w, '.step-dawn .start-btn')
      expect(w.get('.step-dawn .guide').text()).toContain('5.5–10.0')
      await w.get('.start-form .num').setValue('6.1')
      await w.get('.start-form .trend-btn[aria-label="上升"]').trigger('click')
      const checks = w.findAll('.start-form .van-checkbox')
      expect(checks).toHaveLength(4)
      for (const c of checks) {
        expect(w.get('.start-form .go').attributes('disabled')).toBeDefined()
        await c.trigger('click')
      }
      expect(w.get('.start-form .go').text()).toBe('开始计时')
      await startTest(w)
      expect(ui.confirm).not.toHaveBeenCalled()
      expect((await repo.listCalibTests())[0]).toMatchObject({ kind: 'dawn', status: 'running', startBg: 6.1, basal: HABIT })
      expect(await repo.listDoses(0, NOW + DAY)).toEqual([])
      const rules = w.get('.running .rules').text()
      expect(rules).toContain('每满 1 小时看一次血糖并记下来：8:30、9:30、10:30、11:30')
      expect(rules).toContain('低于 5.0 就点下面的')
      expect(rules).toContain('长效照平时的时间和剂量打')
      expect(w.find('.running').text()).not.toMatch(/单位|针打好了/)
    })
    it('没能开始时用 toast 说原因，不提补记打针', async () => {
      const { w, repo } = await setup([], undefined, clock(5, 7, 30))
      await click(w, '.step-dawn .start-btn')
      await w.get('.start-form .num').setValue('6.1')
      await tickAll(w)
      vi.spyOn(repo, 'saveCalibTest').mockRejectedValueOnce(new Error('存不下'))
      await click(w, '.start-form .go')
      await until(() => expect(ui.fail).toHaveBeenCalledWith('存不下'))
      expect(ui.dialog).not.toHaveBeenCalled()
      vi.setSystemTime(clock(5, 7, 46)); vi.advanceTimersByTime(MIN)
      await until(() => expect(w.get('.start-form').text()).toContain('血糖填了超过 15 分钟，请重新填'))
      expect(w.get('.start-form').text()).not.toContain('针已经打了')
    })
    it('到时间：4 个输入框，标签是钟点；没填全时提示，填好就写进列表', async () => {
      const { w, repo } = await setup([live(clock(5, 7, 30))])
      const inputs = [1, 2, 3, 4].map(i => w.get(`input[name="r${i}"]`))
      expect(w.findAll('.running .grid label').map(l => l.text())).toEqual(['8:30', '9:30', '10:30', '11:30'])
      expect(w.get('.running .interfered').text()).toBe('期间吃了东西、打了短效、运动了或不舒服') // 期间打长效不算
      for (const [i, v] of ['6。7', '7,1', '9.4'].entries()) await inputs[i]!.setValue(v) // 中文键盘的逗号、句号当作小数点
      await w.get('.running .finish').trigger('click')
      await until(() => expect(ui.fail).toHaveBeenCalledWith('血糖应在 1.1–33.3 之间'))
      expect((inputs[0]!.element as HTMLInputElement).value).toBe('6.7')
      await inputs[3]!.setValue('9.8')
      await w.get('.running .finish').trigger('click')
      await until(() => expect(ui.success).toHaveBeenCalledWith('已保存'))
      expect((await repo.listCalibTests())[0]).toMatchObject({ status: 'done', readings: [6.7, 7.1, 9.4, 9.8] })
      expect(step(w).get('.tests').text()).toBe('01-05 07:30　6.1 → 6.7、7.1、9.4、9.8')
      expect(status(w)).toBe('测了 1 次，还要 1 次')
      expect(w.find('.low-stop').exists()).toBe(false)
    })
    it.each([
      ['最后还偏低：也写先补糖', ['5.5', '3.6', '4.2', '4.4'], true],
      ['已经回来了：只说这次不算', ['5.5', '4.5', '3.6', '6.2'], false],
    ])('中途偏低，%s', async (_, values, advice) => {
      const { w } = await setup([live(clock(5, 7, 30))])
      for (const [i, v] of values.entries()) await w.get(`input[name="r${i + 1}"]`).setValue(v)
      await w.get('.running .finish').trigger('click')
      await until(() => expect(ui.dialog).toHaveBeenCalled())
      expect(ui.dialog.mock.lastCall![0]).toMatchObject({ title: '这次作废', message: '期间有过低血糖，这次不算。' })
      expect(ui.success).not.toHaveBeenCalled()
      await until(() => expect(step(w).get('.tests').text()).toBe('01-05 07:30　中途偏低，不算'))
      expect(w.find('.low-stop').exists()).toBe(advice)
    })
    it('有干扰：说明原因，不写已保存', async () => {
      const { w } = await setup([live(clock(5, 7, 30))], () => useRepository().saveMeal({ id: 'm', time: clock(5, 9), totalCarbs: 20, absorptionMin: 60, items: [] }))
      for (const i of [1, 2, 3, 4]) await w.get(`input[name="r${i}"]`).setValue('7')
      await w.get('.running .finish').trigger('click')
      await until(() => expect(ui.dialog.mock.lastCall?.[0].message).toContain('期间记了吃东西'))
      expect(ui.success).not.toHaveBeenCalled()
    })
  })

  describe('补记', () => {
    const fill = async (w: W, date: string, time: string, values: string[]) => {
      await w.get('input[name="date"]').setValue(date)
      await w.get('input[name="time"]').setValue(time)
      for (const [i, v] of values.entries()) await w.get(`input[name="b${i}"]`).setValue(v)
    }
    const values = ['6.1', '6.7', '7.1', '9.4', '9.8']
    const save = (w: W) => w.get('.save-backfill').trigger('click')

    it('默认收起；填好以后列表多一条，表单清空收起；不合格时说原因，填的还在', async () => {
      const { w, repo } = await setup()
      expect(w.find('input[name="date"]').exists()).toBe(false)
      expect(w.get('.step-dawn .toggle').text()).toBe('补记一个早上')
      await w.get('.step-dawn .toggle').trigger('click')
      const date = w.get('input[name="date"]')
      expect([date.attributes('type'), date.attributes('min'), date.attributes('max')]).toEqual(['date', '2025-12-30', '2026-01-05'])
      expect((date.element as HTMLInputElement).value).toBe('')
      expect(w.get('input[name="time"]').attributes('type')).toBe('time')
      expect(w.get('.backfill .form').text()).toContain('开始时血糖要平稳或慢慢上升，正在降或升得很快的不能用。')
      const labels = () => w.findAll('.backfill .grid')[1]!.findAll('label').map(l => l.text())
      expect(labels()).toEqual(['开始时', '满 1 小时', '满 2 小时', '满 3 小时', '满 4 小时'])
      await save(w)
      expect(ui.fail).toHaveBeenLastCalledWith('请先填日期和开始时间')

      await fill(w, '2025-12-30', '10:05', values)
      expect(labels()).toEqual(['10:05', '11:05', '12:05', '13:05', '14:05'])
      await save(w)
      await until(() => expect(ui.fail).toHaveBeenLastCalledWith('请先确认长效这几天没有变过'))
      expect(w.get('.backfill .van-checkbox').text()).toBe('那天和之前 5 天，长效的种类、时间和剂量都和现在设置里的一样')
      await w.get('.backfill .van-checkbox').trigger('click')
      await save(w)
      await until(() => expect(ui.fail).toHaveBeenLastCalledWith('开始时间要在 5:00–9:59 之间'))
      expect(await repo.listCalibTests()).toEqual([])
      expect((w.get('input[name="b4"]').element as HTMLInputElement).value).toBe('9.8')

      await w.get('input[name="time"]').setValue('08:05')
      await w.get('input[name="b0"]').setValue('6,1')
      expect((w.get('input[name="b0"]').element as HTMLInputElement).value).toBe('6.1')
      await save(w)
      await until(() => expect(ui.success).toHaveBeenCalledWith('已保存'))
      expect(await repo.listCalibTests()).toMatchObject([{ kind: 'dawn', status: 'done', startedAt: clock(-1, 8, 5), startBg: 6.1, readings: [6.7, 7.1, 9.4, 9.8] }])
      expect(step(w).get('.tests').text()).toBe('12-30 08:05　6.1 → 6.7、7.1、9.4、9.8')
      expect(await repo.listBg(0, NOW)).toEqual([])
      expect(w.find('input[name="date"]').exists()).toBe(false)
      await w.get('.step-dawn .toggle').trigger('click')
      expect(w.findAll('.backfill input').map(i => (i.element as HTMLInputElement).value).filter(Boolean)).toEqual([])
      // 早上打开时，7 天前的早上还在范围里
      const early = await setup([], undefined, clock(5, 9, 59))
      await early.w.get('.step-dawn .toggle').trigger('click')
      expect(early.w.get('input[name="date"]').attributes('min')).toBe('2025-12-29')
    })
    it('不合格时重新读设置和记录：别处改的马上看得到，填的都还在', async () => {
      const { w, repo, profile } = await setup()
      await w.get('.step-dawn .toggle').trigger('click')
      await fill(w, '2025-12-30', '08:05', values)
      await w.get('.backfill .van-checkbox').trigger('click')
      // 另一个页面改了设置，又存了一次测试
      await repo.saveProfile({ ...(await repo.getProfile())!, maxBolus: 9 })
      await repo.saveCalibTest(A)
      await save(w)
      await until(() => expect(ui.fail).toHaveBeenCalledWith('设置已改变，请重新打开'))
      await until(() => expect(step(w).find('.tests').text()).toContain('6.1 → 6.7、7.1、9.4、9.8'))
      expect(profile.profile!.maxBolus).toBe(9)
      expect(w.findAll('.backfill input:not([type="checkbox"])').map(i => (i.element as HTMLInputElement).value)).toEqual(['2025-12-30', '08:05', ...values])
      await save(w)
      await until(() => expect(ui.success).toHaveBeenCalledWith('已保存'))
    })
    it('以前的早上中途偏低：写已记下但不算，不叫人现在补糖', async () => {
      const { w, repo } = await setup()
      await w.get('.step-dawn .toggle').trigger('click')
      await fill(w, '2025-12-30', '08:05', ['6.1', '5', '3.6', '3.5', '3.7'])
      await w.get('.backfill .van-checkbox').trigger('click')
      await save(w)
      await until(() => expect(ui.toast).toHaveBeenCalledWith('已记下，中途偏低，这次不算'))
      expect(ui.success).not.toHaveBeenCalled()
      expect(await repo.listCalibTests()).toMatchObject([{ status: 'void', voidReason: 'low' }])
      expect(step(w).get('.tests').text()).toContain('中途偏低，不算')
      expect(w.find('.low-stop').exists()).toBe(false)
    })
    it('测试进行中、候选在观察时没有补记，也不能再测', async () => {
      expect((await setup([done({}), running()])).w.find('.backfill').exists()).toBe(false)
      const { w } = await setup([pm(2), eveningCorr(3), eveningCorr(4)])
      expect(w.find('.backfill').exists()).toBe(true)
      await click(w, '.result .save')
      await until(() => expect(w.text()).toContain('候选系数观察中'))
      expect(w.find('.backfill').exists()).toBe(false)
      expect(w.find('.step-dawn .start-btn').exists()).toBe(false)
    })
  })

  describe('启用、改大、改小、停用', () => {
    const DOSE_UP = '同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量从约 2–3 单位变成约 3–4 单位。'
    const BOTTOM = '保存后马上生效。请先和医生核对。'

    it('启用：确认框写清楚；取消不存；连点两下只存一个版本；存好后写现在用的', async () => {
      const { w, profile, repo } = await setup([pm(2), A, B])
      expect(status(w)).toBe('✓ 测完了')
      expect(lines(w)).toEqual(['按升得少的算：8:05 到 12:00 约升 3.0'])
      const button = () => w.get('.save-dawn')
      expect(button().text()).toBe('启用「早上会升」')
      ui.confirm.mockRejectedValueOnce('cancel')
      await button().trigger('click')
      await settle()
      expect(lastConfirm()).toMatchObject({
        title: '启用「早上会升」', confirmButtonText: '已核对，启用', message: ['8:05 到 12:00 约升 3.0，之后都这样算进预测。', DOSE_UP, BOTTOM],
      })
      expect(await repo.listParamVersions()).toHaveLength(1)

      ui.confirm.mockClear()
      void button().trigger('click'); void button().trigger('click')
      await until(() => expect(ui.success).toHaveBeenCalledWith('已保存'))
      expect(ui.confirm).toHaveBeenCalledTimes(1)
      expect(ui.fail).not.toHaveBeenCalled()
      expect(await repo.listParamVersions()).toHaveLength(2)
      expect(profile.params).toMatchObject({ dawn: AB, source: 'calibrated' })
      await until(() => expect(lines(w)[0]).toBe('现在用的：8:05–12:00 约 3.0'))
      expect(w.find('.save-dawn').exists()).toBe(false)
      expect(w.get('.step-dawn .start-btn').text()).toBe('再测一次')
    })
    it('有早餐系数、有候选：写明会怎样', async () => {
      const { w, profile } = await setup([pm(2), eveningCorr(2), eveningCorr(3), A, B],
        () => useProfileStore().setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9, dawn: undefined }, NOW - 20 * DAY))
      await click(w, '.result .save')
      await until(() => expect(profile.profile!.candidate).toBeDefined())
      await until(() => expect(w.get('.save-dawn').attributes('class')).not.toContain('loading'))
      await w.get('.save-dawn').trigger('click')
      await until(() => expect(profile.params!.dawn).toEqual(AB))
      expect(lastConfirm().message).toEqual([
        '8:05 到 12:00 约升 3.0，之后都这样算进预测。', '早餐碳水系数 9 → 12.5（和全天一样）',
        '同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量不变，约 3–4 单位。', BOTTOM, '保存后会结束候选观察。',
      ])
      expect(profile.params!.icrBreakfast).toBeUndefined()
      expect(profile.profile!.candidate).toBeUndefined()
    })
    it.each<[string, CalibRecord[], string]>([
      ['下午没测过', [], '还要在下午把第 1 步测通过一次，近 14 天内、长效和现在一样。'],
      ['下午没通过', [pm(2, { maxBg: 9.5 })], '下午不吃不打也在变，更像是长效的问题。请找医生，先不能启用。'],
      ['别的测试偏低停过', [pm(2), done({ kind: 'correction', status: 'void', voidReason: 'low', startedAt: clock(1, 14), finishedAt: clock(1, 16) })], '近 14 天有过低血糖，先不启用。'],
    ])('差条件：%s，没有按钮，写差什么', async (_, tests, text) => {
      const { w } = await setup([...tests, A, B])
      expect(lines(w)).toEqual(['按升得少的算：8:05 到 12:00 约升 3.0', text])
      expect(w.find('.save-dawn').exists()).toBe(false)
    })
    /** 01-04 早上那针比设置里的多 2 单位 */
    const moreBasal = () => useRepository().saveDose({ id: 'more', time: clock(4, 8), insulinId: 'glargineU300', units: 22, role: 'basal', source: 'manual' })
    it('近 5 天记过的长效和设置里的不一样：没有按钮，状态字不说测完了；启用以后改小照样有', async () => {
      const { w } = await setup([pm(2), A, B], moreBasal)
      expect([status(w), ...lines(w)]).toEqual(['还不能启用', '按升得少的算：8:05 到 12:00 约升 3.0', '近 5 天记过的长效和现在设置里的不一样，满 5 天再启用。'])
      expect(w.find('.save-dawn').exists()).toBe(false)
      const less = await setup([pm(2), A, B, C], async () => { await useDawn(); await moreBasal() })
      expect(status(less.w)).toBe('请核对')
      expect(less.w.get('.save-dawn').text()).toMatch(/^改成约升 /)
    })
    it('别的测试在进行：启用的按钮收起，写的结果还在；取消以后又有了。停用照样有', async () => {
      const { w } = await setup([pm(2), running(), A, B])
      expect(lines(w)).toEqual(['按升得少的算：8:05 到 12:00 约升 3.0'])
      expect(w.find('.save-dawn').exists()).toBe(false)
      await click(w, '.running .cancel')
      await until(() => expect(w.get('.save-dawn').text()).toBe('启用「早上会升」'))
      const stop = await setup([pm(2), running(), A, B, fasting(clock(5, 7, 30), STEADY)], useDawn)
      expect(stop.w.get('.save-dawn').text()).toBe('停用「早上会升」')
    })
    it('确认时别处开始了测试：不启用，说明原因', async () => {
      const { w, repo, profile } = await setup([pm(2), A, B])
      ui.confirm.mockImplementationOnce(async () => { await repo.saveCalibTest(running()) })
      await w.get('.save-dawn').trigger('click')
      await until(() => expect(ui.fail).toHaveBeenCalledWith('已经有一个测试在进行'))
      await until(() => expect(w.find('.running').exists()).toBe(true))
      expect(w.find('.save-dawn').exists()).toBe(false)
      expect(profile.params!.dawn).toBeUndefined()
    })
    it('新测的和现在用的都有的时间太短：写明没法比，要再测一次', async () => {
      const late: DawnRise = { basal: HABIT, points: [{ min: 330, left: 3 }, { min: 570, left: 0 }] } // 5:30–9:30
      const { w } = await setup([pm(2), A, B], async () => {
        await saveDawnVersion(useRepository(), late, NOW - 10 * DAY)
        await useProfileStore().load()
      })
      expect(status(w)).toBe('✓ 已启用')
      expect(lines(w)).toEqual(['现在用的：5:30–9:30 约 3.0', '按升得少的算：8:05 到 12:00 约升 3.0',
        '新测的时间和现在用的差得太多，没法比。请从差不多的时间再测一次。'])
      expect(w.find('.save-dawn').exists()).toBe(false)
      expect(w.get('.step-dawn .start-btn').text()).toBe('再测一次')
    })
    it('弹窗时别处又记了低血糖：不存，说明原因，重新读出来就没有按钮了', async () => {
      const { w, repo, profile } = await setup([pm(2), A, B])
      ui.confirm.mockImplementationOnce(async () => {
        await repo.saveBg({ id: 'low', time: NOW - HOUR, value: 3.4, source: 'manual' })
      })
      await w.get('.save-dawn').trigger('click')
      await until(() => expect(ui.fail).toHaveBeenCalledWith('记录已变化，请重新核对'))
      await until(() => expect(lines(w)[1]).toBe('近 14 天有过低血糖，先不启用。'))
      expect(w.find('.save-dawn').exists()).toBe(false)
      expect(profile.params!.dawn).toBeUndefined()
      expect(ui.success).not.toHaveBeenCalled()
    })
    it('别处改过设置：第一次不存，重新读过以后可以再存', async () => {
      const { w, repo, profile } = await setup([pm(2), A, B])
      await repo.saveProfile({ ...(await repo.getProfile())!, maxBolus: 9 })
      await w.get('.save-dawn').trigger('click')
      await until(() => expect(ui.fail).toHaveBeenCalledWith('记录已变化，请重新核对'))
      await until(() => expect(profile.profile!.maxBolus).toBe(9))
      await settle()
      await w.get('.save-dawn').trigger('click')
      await until(() => expect(profile.params!.dawn).toEqual(AB))
    })
    it('启用后测出变小：请核对，写现在的和要改成的', async () => {
      const { w, profile } = await setup([pm(2), A, B, C], useDawn)
      expect(status(w)).toBe('请核对')
      const [now, line, ...rest] = lines(w)
      expect([now, rest]).toEqual(['现在用的：8:05–12:00 约 3.0', []])
      expect(line).toMatch(/^最近测的比现在用的少，建议改成 .+ 约升 \d\.\d。$/)
      const total = /约升 (.+)。/.exec(line!)![1]!
      expect(w.get('.save-dawn').text()).toBe('改成约升 ' + total)
      await w.get('.save-dawn').trigger('click')
      await until(() => expect(ui.success).toHaveBeenCalledWith('已保存'))
      expect(lastConfirm()).toMatchObject({ title: '改成约升 ' + total, confirmButtonText: '已核对，保存' })
      expect(lastConfirm().message[0]).toMatch(new RegExp(`^早上会升 8:05–12:00 约 3.0 → .+ 约 ${total}，之后都这样算进预测。$`))
      expect(lastConfirm().message.at(-1)).toBe(BOTTOM)
      expect(profile.params!.dawn!.points[0]!.left).toBe(Number(total))
      await until(() => expect(status(w)).not.toBe('请核对'))
    })
    it('8:00 又测一次升得少的：改成约升 1.9', async () => {
      const { w } = await setup([pm(2), A, B, { ...C, startedAt: clock(5, 8), dueAt: NOW, finishedAt: NOW }], useDawn)
      expect(lines(w)[1]).toBe('最近测的比现在用的少，建议改成 8:05 到 12:00 约升 1.9。')
      expect(w.get('.save-dawn').text()).toBe('改成约升 1.9')
    })
    it('又测一次升了 3.9、只是升得更早：不说比现在用的少，按最近测的改小，原因不存进系数', async () => {
      const early = fasting(clock(5, 7, 50), [6, 7.6, 8.8, 9.5, 9.9])
      const { w, profile, repo } = await setup([pm(2), A, B, early], useDawn)
      expect(step(w).get('.tests').text()).toContain('6.0 → 7.6、8.8、9.5、9.9')
      expect(lines(w)[1]).toMatch(/^最近测的升得更早：\S+ (以后|到 \S+ )只会再升约 \d\.\d，现在用的是约 \d\.\d。建议按最近测的改。$/)
      expect(w.get('.save-dawn').text()).toBe('按最近测的改小')
      await w.get('.save-dawn').trigger('click')
      await until(() => expect(ui.success).toHaveBeenCalledWith('已保存'))
      expect(lastConfirm()).toMatchObject({ title: '按最近测的改小', confirmButtonText: '已核对，保存' })
      const stored = (await repo.getParamVersion(profile.profile!.currentParamVersionId))!
      expect(Object.keys(stored.dawn!).sort()).toEqual(['basal', 'points'])
      expect(stored).not.toHaveProperty('why')
    })
    it('启用后有一次早上没升：停用', async () => {
      const { w, profile } = await setup([pm(2), A, B, fasting(clock(5, 7, 30), STEADY)], useDawn)
      expect([status(w), ...lines(w)]).toEqual(['请核对', '现在用的：8:05–12:00 约 3.0', '最近有一次早上没升，建议停用。'])
      expect(w.get('.save-dawn').text()).toBe('停用「早上会升」')
      await w.get('.save-dawn').trigger('click')
      await until(() => expect(ui.success).toHaveBeenCalledWith('已保存'))
      expect(lastConfirm()).toMatchObject({
        title: '停用「早上会升」', confirmButtonText: '已核对，停用',
        message: ['停用后，预测不再算早上会升的部分。', '早餐和全天用同一个碳水系数 12.5。',
          '同样 8:00、血糖 8.0、吃 40 克碳水，参考剂量从约 3–4 单位变成约 2–3 单位。', BOTTOM],
      })
      expect(profile.params!.dawn).toBeUndefined()
      await until(() => expect(status(w)).toBe('不是每天都升'))
    })
    it('启用以后观察候选：确认框写明早上会升不变', async () => {
      const { w, profile } = await setup([pm(2), eveningCorr(2), eveningCorr(3)], useDawn)
      await w.get('.result .save').trigger('click')
      await until(() => expect(profile.profile!.candidate).toBeDefined())
      expect(lastConfirm()).toMatchObject({ title: '开始观察候选系数', message: [
        '碳水系数 12.5 → 12.5', '敏感系数 2.5 → 2', '早上会升不变，仍是 8:05–12:00 约 3.0', '只用之后的日常试算做对照。当前系数和用药建议不变。',
      ] })
      expect(profile.params!.dawn).toEqual(AB)
    })
    it('启用以后测试都过了 14 天：写已启用，不写还没测', async () => {
      const { w } = await setup([], useDawn)
      expect([status(w), ...lines(w)]).toEqual(['✓ 已启用', '现在用的：8:05–12:00 约 3.0'])
      expect(w.find('.step-dawn .start-btn').exists()).toBe(true)
    })
  })

  describe('和别的几步', () => {
    it('第 1 步下午偏低停过：说明为什么算没通过', async () => {
      const { w } = await setup([done({ status: 'void', voidReason: 'low', minBg: undefined, maxBg: undefined })])
      expect(status(w, 'basal')).toBe('没通过')
      expect(step(w, 'basal').findAll('.note').map(p => p.text())).toEqual(['上次在这一步偏低停过，所以算没通过。', expect.stringContaining('请带着这个结果找医生')])
    })
    it('每天早上都升、下午第 1 步通过：中午以后能做第 3 步，早上写明几点以后', async () => {
      const tests = [pm(2), A, B]
      const noon = await setup(tests, undefined, clock(5, 12, 30))
      await click(noon.w, '.step-meal .start-btn')
      expect(noon.w.find('.start-form .num').exists()).toBe(true)
      const morning = await setup(tests, undefined, clock(5, 9))
      await click(morning.w, '.step-meal .start-btn')
      expect(morning.w.get('.start-form').text()).toContain('早上血糖自己可能会升，这时测不准，12:05 以后再测')
    })
    it('在早上会升的时段测过的，写明没有算进系数', async () => {
      const morning = (day: number) => done({ kind: 'meal', startedAt: clock(day, 9), dueAt: clock(day, 14), finishedAt: clock(day, 14),
        units: 4, carbs: 45, endBg: 8, minBg: undefined, maxBg: undefined })
      const { w } = await setup([pm(2), A, B, { ...morning(1), id: 'x1' }, { ...morning(2), id: 'x2' }])
      expect(step(w, 'meal').text()).toContain('有 2 次是在早上血糖可能会升的时段测的，没有算进系数')
      expect(step(w, 'correction').text()).not.toContain('没有算进系数')
    })
    it('以前上午测的第 1 步没通过：下午再测一次，不当成长效有问题；之前的结果还看得到', async () => {
      const { w } = await setup([done({ startedAt: clock(3, 8), dueAt: clock(3, 12), finishedAt: clock(3, 12), maxBg: 10 }), eveningCorr(3), eveningCorr(4)])
      expect(status(w, 'basal')).toBe('下午再测一次')
      expect(step(w, 'basal').text()).toContain('这次是上午测的，下午再测一次才看得出是不是长效的问题。')
      expect(step(w, 'basal').text()).not.toContain('请带着这个结果找医生')
      expect(w.get('.step-basal .start-btn').text()).toBe('再测一次')
      expect(w.get('.result').text()).toContain('敏感系数约 1.8–2.2（现在 2.5）')
      expect(w.find('.result .save').exists()).toBe(true)
      expect(w.find('.step-meal .start-btn').exists()).toBe(true)
    })
    it('没做第 1、2 步，也能直接测第 3、4 步：上午写明几点以后，11:00 起可以', async () => {
      for (const kind of ['meal', 'correction'] as const) {
        const morning = await setup([], undefined, clock(5, 9))
        await click(morning.w, `.step-${kind} .start-btn`)
        expect(morning.w.get('.start-form').text()).toContain('早上血糖自己可能会升，这时测不准，11:00 以后再测')
        const noon = await setup([], undefined, clock(5, 11))
        await click(noon.w, `.step-${kind} .start-btn`)
        expect(noon.w.find('.start-form .num').exists()).toBe(true)
        expect(noon.w.get('.start-form .checks').text()).toContain('今天和之前 5 天，长效的种类、时间和剂量都和现在设置里的一样')
      }
    })
    it('直接测完也能观察候选，并提醒长效没确认过；第 1 步通过了就不写', async () => {
      const unchecked = '没有用第 1 步确认过长效稳不稳。长效要是打少了，测出来的系数会偏小，照着改就会多打。'
      const { w, profile } = await setup([eveningCorr(3), eveningCorr(4)])
      expect(w.get('.result').text()).toContain(unchecked)
      await click(w, '.result .save')
      expect(profile.profile?.candidate).toMatchObject({ icr: 12.5, isf: 2 })
      const passed = await setup([pm(2), eveningCorr(3), eveningCorr(4)])
      expect(passed.w.find('.result .save').exists()).toBe(true)
      expect(passed.w.get('.result').text()).not.toContain(unchecked)
    })
    it('第 1 步下午没通过：第 3、4 步不能开始，写明怎么办，也不给结果', async () => {
      const { w } = await setup([{ ...pm(2), maxBg: 10 }, eveningCorr(3), eveningCorr(4)])
      for (const kind of ['meal', 'correction'] as const) {
        expect(w.find(`.step-${kind} .start-btn`).exists()).toBe(false)
        expect(step(w, kind).text()).toContain('第 1 步「看长效稳不稳」没通过，这时测不准。下午再测一次第 1 步，通过了再来')
      }
      expect(w.find('.result').exists()).toBe(false)
    })
    it('第 1 步因为早上稳而通过：说明原因，下午还能测；下午通过后就不用了', async () => {
      const steady = [fasting(clock(3, 8), STEADY)]
      const { w } = await setup(steady)
      expect(status(w, 'basal')).toBe('✓ 通过')
      expect(step(w, 'basal').text()).toContain('第 2 步早上测出来是稳的，这一步就算通过。')
      expect(w.get('.step-basal .start-btn').text()).toBe('再测一次')
      expect(w.find('.step-meal .start-btn').exists()).toBe(true)
      expect((await setup([...steady, pm(4)])).w.find('.step-basal .start-btn').exists()).toBe(false)
    })
    it('早上在降：第 1 步也没通过，说明是第 2 步测出来的', async () => {
      const { w } = await setup([pm(2), fasting(clock(3, 8), [8, 7, 6.5, 6.4, 6.3])])
      expect([status(w), ...lines(w)]).toEqual(['血糖在降', '血糖在降，可能是长效的问题。请带着结果找医生，先不要改系数。'])
      expect(status(w, 'basal')).toBe('没通过')
      expect(step(w, 'basal').text()).toContain('第 2 步早上测的时候血糖降过或偏低，所以这一步也算没通过。')
      expect(w.find('.step-meal .start-btn').exists()).toBe(false)
    })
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
    expect(s.find('.calibrate-entry').text()).toContain('专项校准')
    expect(s.find('.calibrate-entry').text()).toContain('分四步：看长效稳不稳、早上会升多少，再测准全天碳水系数和敏感系数。开始前先和医生确认')
    expect(s.text()).not.toContain('快速校准')
    await s.find('.calibrate-entry').trigger('click')
    await settle()
    expect(router.currentRoute.value.path).toBe('/calibrate')
  })
  it('the trial page banner shows a running test and then that it is due', async () => {
    const { pinia } = await setup([running()])
    await useRecordsStore().loadRecent(NOW)
    const b = mount(Banners, { props: { now: NOW }, global: { plugins: [pinia, Vant] } })
    await settle()
    expect(b.find('.calib').text()).toContain('专项校准（测碳水系数）进行中：16:00 之前不要再吃东西、打短效')
    expect(b.find('.calib a').attributes('href')).toBe('#/calibrate')
    await b.setProps({ now: NOW + 5 * HOUR })
    expect(b.find('.calib').text()).toContain('专项校准（测碳水系数）到时间了')
  })
  it('no banner without a running test', async () => {
    const { pinia } = await setup([done({})])
    const b = mount(Banners, { props: { now: NOW }, global: { plugins: [pinia, Vant] } })
    await settle()
    expect(b.find('.calib').exists()).toBe(false)
  })
})


describe('候选系数核对', () => {
  async function observe(samples: number, result: 'candidate' | 'active' | 'low' = 'candidate', icrBreakfast?: number,
    opts: { extraTests?: CalibRecord[]; hour?: number; carbs?: number; dawn?: DawnRise } = {}) {
    const { repo, profile, router, pinia } = await setup([done({}), corr(60), corr(30), ...opts.extraTests ?? []])
    if (opts.dawn) { await saveDawnVersion(repo, opts.dawn, NOW - 10 * DAY); await profile.load() }
    if (icrBreakfast !== undefined) await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast }, NOW - 10 * DAY)
    await useCalibrateStore().observe(NOW)
    const trial = useTrialStore()
    for (let i = 1; i <= samples; i++) {
      const at = new Date(NOW + i * DAY).setHours(opts.hour ?? 12)
      trial.resetForm(at)
      trial.form = { ...trial.form, bg: 13, units: 2, ...(opts.carbs ? { carbs: opts.carbs } : {}) }
      const t = (await repo.getTrial((await trial.confirm(at))!))!
      const time = t.review!.dueAt
      const value = result === 'low' ? 3 : predictedAt(result === 'candidate' ? t.shadow!.prediction : t.prediction, time)
      const bgId = 'review' + i
      await repo.saveBg({ time, value, id: bgId, source: 'review' })
      await repo.saveTrial({ ...t, review: { ...t.review!, actualBg: value, measuredAt: time, filledAt: time, bgId } })
    }
    vi.setSystemTime(NOW + 5 * DAY)
    const rows = await readReviewRows(Date.now())
    expect(rows.map(r => r.reasons)).toEqual(Array.from({ length: samples }, () => []))
    const w = mount(CandidatePanel, { props: { rows }, global: { plugins: [pinia, Vant, router] } })
    await settle()
    return { repo, profile, w, id: profile.profile!.candidate!.id }
  }

  it('资料不足、候选误差较大或漏识别低血糖均拦截启用，可放弃观察', async () => {
    for (const [count, result, text] of [[2, 'candidate', '资料不足'], [3, 'active', '误差更大'], [3, 'low', '漏掉过低血糖']] as const) {
      const { w, repo, profile } = await observe(count, result)
      expect(w.text()).toContain(text)
      expect(w.find('.adopt').exists()).toBe(false)
      await click(w, '.discard')
      expect(w.text()).toContain('复盘不会自动改系数。早餐系数可以在「我的系数」里按建议订正，其他系数在设置里改。改之前都请先和医生核对。')
      expect(profile.profile!.candidate).toBeUndefined()
      expect((await repo.getProfile())!.candidate).toBeUndefined()
      expect(await repo.listParamVersions()).toHaveLength(1)
    }
  })

  it('医生核对和本人确认后另存新版本，取消或保存失败时保留候选', async () => {
    const { w, repo, profile, id } = await observe(3)
    expect(w.get('.adopt').attributes('disabled')).toBeDefined()
    await click(w, '.van-checkbox')
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '.adopt')
    expect(ui.confirm.mock.lastCall![0].message.split('\n')).toEqual([
      '碳水系数 12.5 → 12.5', '敏感系数 2.5 → 2', '将新建版本，之后的试算立即按新系数算。历史试算不变。',
    ])
    expect(profile.params?.isf).toBe(2.5)
    vi.spyOn(repo, 'saveProfile').mockRejectedValueOnce(new Error('disk'))
    await click(w, '.adopt')
    expect(profile.profile!.candidate?.id).toBe(id)
    expect(await repo.listParamVersions()).toHaveLength(1)
    await click(w, '.adopt')
    expect(profile.params).toMatchObject({ isf: 2, source: 'calibrated', candidateId: id })
    expect(profile.profile!.candidate).toBeUndefined()
    expect(await repo.listParamVersions()).toHaveLength(2)
    expect((await repo.listTrials()).every(t => t.paramVersionId !== profile.params!.id)).toBe(true)
  })

  it('启用候选系数时保留现在的早餐系数', async () => {
    const { w, profile, id } = await observe(3, 'candidate', 9)
    expect(w.text()).toContain('早餐碳水系数不变，仍是 9')
    await click(w, '.van-checkbox')
    await click(w, '.adopt')
    expect(ui.confirm.mock.lastCall![0].message.split('\n')).toEqual([
      '碳水系数 12.5 → 12.5', '敏感系数 2.5 → 2', '早餐碳水系数不变，仍是 9', '将新建版本，之后的试算立即按新系数算。历史试算不变。',
    ])
    expect(profile.params).toMatchObject({ isf: 2, icrBreakfast: 9, source: 'calibrated', candidateId: id })
  })

  describe('启用了早上会升', () => {
    const dawn: DawnRise = {
      basal: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
      points: [{ min: 485, left: 3 }, { min: 600, left: 1.8 }, { min: 720, left: 0 }],
    }
    const KEPT = '早上会升不变，仍是 8:05–12:00 约 3.0'
    const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 })

    it('面板和确认框都写明不变，启用后还在', async () => {
      const { w, profile, id } = await observe(3, 'candidate', undefined, { extraTests: [eveningCorr(2), eveningCorr(3)], dawn })
      await until(() => expect(w.find('.van-checkbox').exists()).toBe(true))
      expect(w.findAll('p').map(p => p.text())).toContain(KEPT)
      expect(w.text()).not.toContain('早餐')
      await w.get('.van-checkbox').trigger('click')
      await w.get('.adopt').trigger('click')
      await until(() => expect(profile.params!.candidateId).toBe(id))
      expect(ui.confirm.mock.lastCall![0].message.split('\n')).toEqual([
        '碳水系数 12.5 → 12.5', '敏感系数 2.5 → 2', KEPT, '将新建版本，之后的试算立即按新系数算。历史试算不变。',
      ])
      expect(profile.params).toMatchObject({ isf: 2, dawn })
    })

    it('放弃候选以后，不说早餐系数可以订正', async () => {
      const { w, profile } = await observe(2, 'candidate', undefined, { extraTests: [eveningCorr(2), eveningCorr(3)], dawn })
      await w.get('.discard').trigger('click')
      await until(() => expect(profile.profile!.candidate).toBeUndefined())
      await until(() => expect(w.text()).toContain('复盘不会自动改系数。早上会升可以在「我的系数」里按建议改小或停用，其他系数在设置里改。改之前都请先和医生核对。商量后，'))
      expect(w.text()).not.toContain('早餐')
    })

    it('全天碳水系数有变化时，早餐也按它算，不说早餐不算在内', async () => {
      const mealTest = (h: number) => done({ kind: 'meal', startedAt: NOW - h * HOUR, dueAt: NOW - (h - 5) * HOUR,
        finishedAt: NOW - (h - 5) * HOUR, startBg: 8, endBg: 8, units: 4, carbs: 40, minBg: undefined, maxBg: undefined })
      const { w, profile } = await observe(3, 'candidate', undefined, { extraTests: [mealTest(96), mealTest(84)], carbs: 40, dawn })
      expect(profile.profile!.candidate!.icr).toBe(10)
      await until(() => expect(w.text()).toContain('碳水系数有变化，只用有进餐的复盘核对。'))
      expect(w.text()).toContain(KEPT)
      expect(w.text()).not.toContain('早餐')
    })
  })

  it('候选改了全天碳水系数时，只有早餐复盘算资料不足', async () => {
    // 两次定量餐都算出 10，全天系数从 12.5 改成 10
    const mealTest = (h: number) => done({ kind: 'meal', startedAt: NOW - h * HOUR, dueAt: NOW - (h - 5) * HOUR,
      finishedAt: NOW - (h - 5) * HOUR, startBg: 8, endBg: 8, units: 4, carbs: 40, minBg: undefined, maxBg: undefined })
    const extraTests = [mealTest(96), mealTest(84)]
    const lunch = await observe(3, 'candidate', 9, { extraTests, carbs: 40 })
    expect(lunch.profile.profile!.candidate!.icr).toBe(10)
    expect(lunch.w.find('.adopt').exists()).toBe(true)
    expect(lunch.w.text()).toContain('碳水系数有变化，只用按全天系数算的午餐、晚餐等复盘核对。早餐用单独的系数，不算在内。')
    const breakfast = await observe(3, 'candidate', 9, { extraTests, carbs: 40, hour: 8 })
    expect(breakfast.w.text()).toContain('资料不足')
    expect(breakfast.w.find('.adopt').exists()).toBe(false)
  })

  it('没设早餐系数时，候选面板的说法和以前一样', async () => {
    const extraTests = [96, 84].map(h => done({ kind: 'meal', startedAt: NOW - h * HOUR, dueAt: NOW - (h - 5) * HOUR,
      finishedAt: NOW - (h - 5) * HOUR, startBg: 8, endBg: 8, units: 4, carbs: 40, minBg: undefined, maxBg: undefined }))
    const { w } = await observe(3, 'candidate', undefined, { extraTests, carbs: 40 })
    expect(w.text()).toContain('碳水系数有变化，只用有进餐的复盘核对。')
    expect(w.text()).not.toContain('早餐')
  })

  it('确认前复盘读数被删除，重新核验并拒绝启用', async () => {
    const { w, repo, profile } = await observe(3)
    await click(w, '.van-checkbox')
    await repo.deleteBg('review2')
    await click(w, '.adopt')
    expect(profile.params?.isf).toBe(2.5)
    expect(ui.fail).toHaveBeenCalled()
  })
})

it('到期的专项测试可核对同一分钟已记的终点血糖，不再写第二条', async () => {
  const dueAt = NOW - MIN
  const b = { id: 'hand', time: dueAt + 12000, value: 9.2, source: 'manual' as const }
  const { w, repo } = await setup([running({ dueAt })], () => useRepository().saveBg(b))
  expect(w.get('.running').text()).toContain('已记 9.2')
  await click(w, '.use-end')
  expect((w.get('input[name=endBg]').element as HTMLInputElement).value).toBe('9.2')
  await click(w, '.running .finish')
  expect(await repo.listBg(0, NOW)).toEqual([b])
  expect((await repo.listCalibTests())[0]).toMatchObject({ status: 'done', endBgId: 'hand', endBg: 9.2 })
})
it('选了已记的终点又自己改：不再算选了那条', async () => {
  const dueAt = NOW - MIN
  const { w, repo } = await setup([running({ dueAt })], () => useRepository().saveBg({ id: 'hand', time: dueAt + 12000, value: 9.2, source: 'manual' }))
  await click(w, '.use-end')
  expect(w.get('.use-end').text()).toContain('已选中')
  await w.get('input[name=endBg]').setValue('9,5')
  expect(w.get('.use-end').text()).toContain('用这条')
  expect((w.get('input[name=endBg]').element as HTMLInputElement).value).toBe('9.5')
  await click(w, '.running .finish')
  expect(ui.fail).toHaveBeenCalledWith('同一分钟已有其他读数，请先核对已有血糖')
  await click(w, '.use-end')
  await click(w, '.running .finish')
  expect((await repo.listCalibTests())[0]).toMatchObject({ status: 'done', endBgId: 'hand', endBg: 9.2 })
})

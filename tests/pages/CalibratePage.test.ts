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
  it('first visit: three steps, only the basal check can start', async () => {
    const { w } = await setup()
    expect(w.findAll('.step')).toHaveLength(3)
    expect(w.find('.step-basal .start-btn').exists()).toBe(true)
    expect(w.find('.step-meal .start-btn').exists()).toBe(false)
    expect(w.find('.step-correction .start-btn').exists()).toBe(false)
    expect(w.find('.step-meal').text()).toContain('先做完第 1 步')
    expect(w.text()).toContain('开始前先和医生确认')
    // 还没轮到的步骤也能先看怎么测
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
    expect(w.find('.step-basal .guide').text()).toContain('8:00 开始，12:00 回来')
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

describe('entry points', () => {
  it('settings → 计算系数 links to the wizard', async () => {
    const { pinia, router } = await setup()
    await router.push('/settings')
    const s = mount(SettingsPage, { global: { plugins: [pinia, router, Vant] } })
    await settle()
    await s.findAll('.van-collapse-item__title').find(t => t.text().startsWith('计算系数'))!.trigger('click')
    await settle()
    expect(s.find('.calibrate-entry').text()).toContain('专项校准')
    expect(s.find('.calibrate-entry').text()).toContain('分三步把全天碳水系数和敏感系数测准，开始前先和医生确认')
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
    opts: { extraTests?: CalibRecord[]; hour?: number; carbs?: number } = {}) {
    const { repo, profile, router, pinia } = await setup([done({}), corr(60), corr(30), ...opts.extraTests ?? []])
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

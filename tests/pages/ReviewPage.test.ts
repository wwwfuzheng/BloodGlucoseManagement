// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import type { TrialRecord } from '../../src/data/schema'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { useProfileStore } from '../../src/stores/profile'
import ReviewPage from '../../src/pages/ReviewPage.vue'
import { freshRepo } from '../helpers'

const dialog = vi.hoisted(() => ({ show: vi.fn(), fail: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()), showConfirmDialog: dialog.show, showFailToast: dialog.fail,
}))

const NOW = new Date(2026, 0, 5, 15, 0).getTime()
const CREATED = new Date(2026, 0, 5, 9, 0).getTime()
const DUE = CREATED + 180 * 60000

function trial(id: string, over: Partial<TrialRecord> = {}): TrialRecord {
  return {
    id, createdAt: CREATED, paramVersionId: 'pv', targets: { ...DEFAULT_TARGETS },
    form: { bg: 8.2, trend: 'flat', insulinId: 'aspart', units: 6, mealOffsetMin: 0, carbs: 45, absorptionMin: 180 },
    prediction: [{ t: CREATED, bg: 8.2 }, { t: DUE, bg: 6.5 }], warnings: [],
    review: { dueAt: DUE }, ...over,
  }
}
async function setup(trials: TrialRecord[]) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  setRepository(freshRepo())
  const pinia = createPinia()
  setActivePinia(pinia)
  const profile = useProfileStore()
  await profile.completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, NOW - 86400000)
  for (const t of trials) await useRepository().saveTrial(t)
  const w = mount(ReviewPage, { global: { plugins: [pinia, Vant], stubs: { ReviewChart: true } } })
  await settle()
  return { w, profile }
}
const settle = () => new Promise(r => setTimeout(r, 40)).then(() => flushPromises())
const btn = (w: ReturnType<typeof mount>, text: string) => w.findAll('button').find(b => b.text().trim() === text)
const filled = (id: string, actualBg: number, interfered = false): TrialRecord =>
  trial(id, { review: { dueAt: DUE, actualBg, interfered, filledAt: NOW - 1000 } })

beforeEach(() => { dialog.show.mockReset(); dialog.fail.mockReset(); dialog.show.mockResolvedValue('confirm') })

describe('ReviewPage', () => {
  it('shows a due review card with exact copy', async () => {
    const { w } = await setup([trial('t1')])
    const t = w.text()
    expect(t).toContain('01-05 09:00 试算：血糖 8.2，6 单位，碳水 45 克')
    expect(t).toContain('预测 12:00 约 6.5')
    expect(t).toContain('对照微泰 App 的历史曲线，填 12:00 的实际血糖')
    expect(t).toContain('有干扰（运动/加餐/漏记/生病）')
    expect(t).toContain('已复盘 0 次，有效 0 次')
    expect(t).toContain('还没有有效复盘')
  })

  it('saving writes actualBg/interfered/filledAt and a review BgReading at dueAt', async () => {
    const { w } = await setup([trial('t1')])
    await w.find('.f-actual').setValue('7.4')
    await btn(w, '保存')!.trigger('click')
    await settle()
    const repo = useRepository()
    const t = await repo.getTrial('t1')
    expect(t!.review).toEqual({ dueAt: DUE, actualBg: 7.4, interfered: false, filledAt: NOW })
    const bg = await repo.listBg(0, NOW + 1e9)
    expect(bg).toHaveLength(1)
    expect(bg[0]).toMatchObject({ time: DUE, value: 7.4, source: 'review' })
    expect(w.find('.review-card').exists()).toBe(false)
    expect(w.text()).toContain('已复盘 1 次，有效 1 次')
    expect(w.find('.tile-mean .tile-value').text()).toBe('+0.9')
    expect(w.find('.tile-mae .tile-value').text()).toBe('0.9')
  })

  it('interfered reviews count as filled but not clean', async () => {
    const { w } = await setup([trial('t1')])
    await w.find('.f-actual').setValue('12')
    await w.find('.f-interfered').setValue(true)
    await btn(w, '保存')!.trigger('click')
    await settle()
    expect((await useRepository().getTrial('t1'))!.review!.interfered).toBe(true)
    expect(w.text()).toContain('已复盘 1 次，有效 0 次')
    expect(w.text()).toContain('还没有有效复盘')
  })

  it('rejects out-of-range or empty glucose without writing', async () => {
    const { w } = await setup([trial('t1')])
    for (const v of ['', '0.5', '40', 'abc']) {
      await w.find('.f-actual').setValue(v)
      await btn(w, '保存')!.trigger('click')
      await settle()
    }
    expect(dialog.fail).toHaveBeenCalledTimes(4)
    expect(dialog.fail).toHaveBeenCalledWith('血糖应在 1.1–33.3 之间')
    expect(await useRepository().listBg(0, NOW + 1e9)).toHaveLength(0)
    expect((await useRepository().getTrial('t1'))!.review!.actualBg).toBeUndefined()
  })

  it('offers leaving calibration after 10 clean reviews, with confirmation', async () => {
    const trials = Array.from({ length: 10 }, (_, i) => filled('f' + i, 6.5))
    const { w, profile } = await setup(trials)
    expect(w.text()).toContain('已有 10 次有效复盘，可以切换到正常目标值')
    dialog.show.mockRejectedValueOnce('cancel')
    await btn(w, '切换')!.trigger('click')
    await settle()
    expect(profile.profile!.calibrationMode).toBe(true)
    await btn(w, '切换')!.trigger('click')
    await settle()
    expect(dialog.show).toHaveBeenLastCalledWith({ message: '切换后建议会按正常目标值计算，确定吗？' })
    expect(profile.profile!.calibrationMode).toBe(false)
    expect(w.text()).not.toContain('可以切换到正常目标值')
  })

  it('M7 the calibration-exit prompt shows the error statistics', async () => {
    const trials = Array.from({ length: 10 }, (_, i) => filled('f' + i, i < 6 ? 7.5 : 6.0))
    const { w } = await setup(trials) // errors vs 6.5: six +1.0, four -0.5
    expect(w.find('.exit').text()).toContain('平均绝对误差 0.8，平均误差 +0.4')
  })

  it('empty state explains reviews', async () => {
    const { w } = await setup([])
    expect(w.text()).toContain('还没有待复盘的试算')
    expect(w.text()).toContain('约 3 小时会出现在这里')
    expect(w.text()).not.toContain('3.0')
    const { w: w2, profile } = await setup([])
    await profile.updateProfile({ reviewDelayMin: 150 })
    await settle()
    expect(w2.text()).toContain('约 2.5 小时会出现在这里')
  })

  it('stat tiles', async () => {
    const { w } = await setup([filled('a', 7.5), filled('b', 4.5)]) // errors vs 6.5: +1, -2
    expect(w.find('.tile-clean').text()).toContain('有效复盘')
    expect(w.find('.tile-clean .tile-value').text()).toBe('2 次')
    expect(w.find('.tile-mean').text()).toContain('平均误差')
    expect(w.find('.tile-mean .tile-value').text()).toBe('-0.5')
    expect(w.find('.tile-mae').text()).toContain('平均绝对误差')
    expect(w.find('.tile-mae .tile-value').text()).toBe('1.5')
  })

  it('does not offer with fewer than 10 clean reviews', async () => {
    const { w } = await setup(Array.from({ length: 9 }, (_, i) => filled('f' + i, 6.5)))
    expect(w.text()).not.toContain('可以切换到正常目标值')
  })

  it('shows <2 for a predicted value below 2 (model values are not clamped)', async () => {
    const { w } = await setup([trial('low', { prediction: [{ t: CREATED, bg: 8.2 }, { t: DUE, bg: -1.3 }] })])
    expect(w.text()).toContain('预测 12:00 约 <2')
    expect(w.text()).not.toContain('-1.3')
  })

  it('never prints -0.0 and shows — for an empty prediction', async () => {
    const { w } = await setup([trial('e', { prediction: [] })])
    expect(w.text()).toContain('预测 12:00 约 —')
    const w2 = (await setup([filled('f0', 6.5 - 0.01)])).w
    expect(w2.find('.tile-mean .tile-value').text()).toBe('0.0')
    expect(w2.text()).not.toContain('-0.0')
  })
})

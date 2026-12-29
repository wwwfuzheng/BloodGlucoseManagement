// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import { useProfileStore } from '../../src/stores/profile'
import { useRecordsStore } from '../../src/stores/records'
import { BUILTIN_FOODS } from '../../src/data/foods'
import { useTrialStore } from '../../src/stores/trial'
import TrialPage from '../../src/pages/TrialPage.vue'
import type { CalibRecord } from '../../src/data/schema'
import type { DawnRise } from '../../src/engine/types'
import { freshRepo, saveDawnVersion } from '../helpers'

const dialog = vi.hoisted(() => ({ show: vi.fn(), fail: vi.fn(), success: vi.fn(), toast: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()), showConfirmDialog: dialog.show,
  showFailToast: dialog.fail, showSuccessToast: dialog.success, showToast: dialog.toast,
}))

const DAY = 86_400_000
let NOW = 0
async function setup(opts: { calibration?: boolean; now?: number; setupAt?: number; beforeMount?: () => void | Promise<void> } = {}) {
  NOW = opts.now ?? new Date(2026, 0, 5, 12, 0).getTime()
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
  setRepository(freshRepo())
  const pinia = createPinia()
  setActivePinia(pinia)
  const profile = useProfileStore()
  await profile.completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, opts.setupAt ?? NOW - 2 * DAY)
  if (opts.calibration === false) await profile.updateProfile({ calibrationMode: false })
  await useRepository().saveMeta({ key: 'meta', schemaVersion: 1, lastBackupAt: NOW })
  await opts.beforeMount?.()
  const wrapper = mount(TrialPage, {
    global: { plugins: [pinia, Vant], stubs: { BgChart: true, InsulinChart: true } },
  })
  await flushPromises()
  return { wrapper, pinia }
}
const btn = (w: Awaited<ReturnType<typeof setup>>['wrapper'], text: string) =>
  w.findAll('button').find(b => b.text().includes(text))
async function fillBg(w: Awaited<ReturnType<typeof setup>>['wrapper'], v: string) {
  await w.find('input').setValue(v)
  await flushPromises()
}
async function fillCarbs(w: Awaited<ReturnType<typeof setup>>['wrapper'], v: string) {
  const grams = () => w.findAll('input').find(i => i.attributes('placeholder') === '克，可不填')
  if (!grams()) { await w.find('.to-grams').trigger('click'); await flushPromises() }
  const input = grams()!
  await input.setValue(v)
  await flushPromises()
}

// 留着的旧页面也会听到「切回来」，跟着读一遍
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  for (const m of Object.values(dialog)) m.mockReset()
})

describe('TrialPage', () => {
  it('shows the glucose zone next to the big input', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '4.6')
    expect(wrapper.find('.bg-input').text()).toContain('偏低')
    await fillBg(wrapper, '7.2')
    expect(wrapper.find('.bg-input').text()).toContain('正常')
    expect(wrapper.find('input[inputmode="decimal"]').exists()).toBe(true)
  })

  it('glucose input keeps only digits and one dot', async () => {
    const { wrapper } = await setup()
    await wrapper.find('input').setValue('a7.2.')
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('7.2')
    expect(useTrialStore().form.bg).toBe(7.2)
  })

  it('glucose input treats comma as a decimal point', async () => {
    const { wrapper } = await setup()
    await wrapper.find('input').setValue('2,5')
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('2.5')
    expect(useTrialStore().form.bg).toBe(2.5)
    await wrapper.find('input').setValue('3，8')
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('3.8')
    expect(useTrialStore().form.bg).toBe(3.8)
  })

  it('carb one-tap keeps a slow meal slow and converges', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    const trial = useTrialStore()
    trial.form = { ...trial.form, units: 5 }
    await wrapper.find('input[type="search"]').setValue('猪肉包子')
    await wrapper.find('.match').trigger('click')
    await flushPromises()
    expect(trial.effectiveForm.absorptionMin).toBe(270)
    const b = btn(wrapper, '改为吃')!
    expect(b).toBeDefined()
    await b.trigger('click')
    await flushPromises()
    expect(trial.form.absorptionMin).toBe(270)
    expect(trial.mealItems).toEqual([])
    expect(btn(wrapper, '改为吃')).toBeUndefined()
    expect(btn(wrapper, '按建议吃')).toBeUndefined()
  })

  it('shows the slow-meal cue only when a rich item makes the meal slow', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    const search = wrapper.find('input[type="search"]')
    await search.setValue('米饭')
    await wrapper.findAll('.match').find(b => b.text().startsWith('米饭'))!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.slow-cue').exists()).toBe(false)
    await search.setValue('红烧肉')
    await wrapper.findAll('.match').find(b => b.text().startsWith('红烧肉'))!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.slow-cue').text()).toBe('含油多或肉多的食物（红烧肉），整餐按慢吸收约 4.5 小时估算')
  })

  it('a rich food turned down to 0 portions stays in the list but no longer slows the meal', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    await wrapper.find('input[type="search"]').setValue('红烧肉')
    await wrapper.findAll('.match').find(b => b.text().startsWith('红烧肉'))!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.slow-cue').exists()).toBe(true)
    await wrapper.find('.picked .van-stepper__minus').trigger('click') // 1 → 0.5
    await wrapper.find('.picked .van-stepper__minus').trigger('click') // 0.5 → 0
    await flushPromises()
    expect(wrapper.find('.picked').text()).toContain('红烧肉')
    expect(wrapper.find('.slow-cue').exists()).toBe(false)
  })

  it('M9: after a one-tap the confirm dialogs still guard recording', async () => {
    const { wrapper } = await setup()
    await useProfileStore().updateProfile({ maxBolus: 5 })
    await fillBg(wrapper, '7')
    const trial = useTrialStore()
    trial.form = { ...trial.form, units: 8, carbs: 20 }
    await flushPromises()
    await btn(wrapper, '改为吃')!.trigger('click')
    await flushPromises()
    dialog.show.mockRejectedValueOnce(new Error('cancel'))
    await btn(wrapper, '确认并记录')!.trigger('click')
    await flushPromises()
    expect(dialog.show).toHaveBeenCalled()
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
    expect(await useRepository().listTrials()).toHaveLength(0)
  })

  it('trend buttons show words', async () => {
    const { wrapper } = await setup()
    expect(wrapper.find('.trend').text()).toContain('平稳')
    expect(wrapper.find('.trend').text()).toContain('快降')
    expect(wrapper.find('button[aria-label="快速下降"]').exists()).toBe(true)
  })

  it('needFood: one tap fills carbs, records nothing', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    const trial = useTrialStore()
    expect(trial.form.units).toBe(6)
    expect(wrapper.text()).toContain('还没填吃什么')
    await wrapper.findAll('button').find(b => b.text().startsWith('按建议吃'))!.trigger('click')
    await flushPromises()
    expect(trial.form.carbs).toBeGreaterThan(0)
    expect(wrapper.text()).not.toContain('还没填吃什么')
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
    expect(await useRepository().listTrials()).toHaveLength(0)
  })

  it('改打 v 单位 sets units only', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    const trial = useTrialStore()
    trial.form = { ...trial.form, units: 6, carbs: 60 }
    await flushPromises()
    const b = wrapper.findAll('button').find(x => x.text().startsWith('改打'))!
    expect(b).toBeDefined()
    const v = Number(b.text().match(/改打 ([\d.]+) 单位/)![1])
    await b.trigger('click')
    await flushPromises()
    expect(trial.form.units).toBe(v)
    expect(trial.form.carbs).toBe(60)
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
    expect(dialog.show).not.toHaveBeenCalled()
  })

  it('hypo plan shows red verdict and the separate red warning', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    const trial = useTrialStore()
    trial.form = { ...trial.form, units: 10, carbs: 20 }
    await flushPromises()
    expect(wrapper.find('.plan-card').text()).toContain('可能会低血糖')
    expect(wrapper.find('.warning.red').exists()).toBe(true)
  })

  it('confirm disabled reason', async () => {
    const { wrapper } = await setup()
    expect(wrapper.find('.confirm').text()).toContain('先填当前血糖')
    expect(wrapper.text()).toContain('填入当前血糖后，这里会显示未来 6 小时的预测和建议')
    await fillBg(wrapper, '3.5')
    expect(wrapper.find('.confirm').text()).toContain('当前低血糖，先处理再记录')
  })

  it('prompts for glucose first', async () => {
    const { wrapper } = await setup()
    expect(wrapper.text()).toContain('先填当前血糖')
    expect(btn(wrapper, '确认并记录')!.attributes('disabled')).toBeDefined()
  })

  it('shows the fixed disclaimer with advice', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    const trial = useTrialStore()
    trial.form = { ...trial.form, units: 6 }
    await flushPromises()
    expect(wrapper.text()).toContain('预测仅供参考，不能替代医生建议')
    expect(wrapper.text()).toContain('怎么调')
    expect(wrapper.text()).toContain('按建议吃')
  })

  it('shows the calibration tag only in calibration mode', async () => {
    expect((await setup()).wrapper.text()).toContain('校准期')
    expect((await setup({ calibration: false })).wrapper.text()).not.toContain('校准期')
  })

  it('blocked state hides advice and disables confirm', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '3.5')
    expect(wrapper.text()).toContain('先吃 15 克快糖')
    expect(wrapper.find('.plan-card').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('怎么调')
    expect(btn(wrapper, '确认并记录')!.attributes('disabled')).toBeDefined()
  })

  it('over the max single dose: low-glucose confirm first, then the over-max confirm', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    const trial = useTrialStore()
    trial.form = { ...trial.form, units: 20, carbs: 60 }
    await flushPromises()
    const r = trial.result
    expect(r.status === 'ok' && r.warnings.map(w => w.code)).toEqual(expect.arrayContaining(['PRED_HYPO', 'OVER_MAX']))
    dialog.show.mockResolvedValueOnce('confirm').mockRejectedValueOnce(new Error('cancel'))
    await btn(wrapper, '确认并记录')!.trigger('click')
    await flushPromises()
    expect(dialog.show).toHaveBeenCalledTimes(2)
    expect(dialog.show.mock.calls[0]![0]).toEqual({ message: '预测会出现低血糖，确定记录吗？' })
    expect(dialog.show.mock.calls[1]![0].title).toBe('剂量超过单次上限')
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
    dialog.show.mockResolvedValue('confirm')
    await btn(wrapper, '确认并记录')!.trigger('click')
    await vi.waitFor(async () => expect(await useRepository().listDoses(0, Infinity)).toHaveLength(1))
  })

  it('half-typed glucose does not crash', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '.')
    const trial = useTrialStore()
    expect(Number.isNaN(trial.form.bg)).toBe(true)
    expect(trial.result.status).toBe('needBg')
    expect(wrapper.text()).not.toContain('NaN')
    expect(wrapper.text()).toContain('先填当前血糖')
  })

  it('confirm records once even on a double click', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    await fillCarbs(wrapper, '60')
    const b = btn(wrapper, '确认并记录')!
    await b.trigger('click'); await b.trigger('click')
    await flushPromises()
    await vi.waitFor(async () => expect(await useRepository().listDoses(0, Infinity)).toHaveLength(1))
    expect(await useRepository().listTrials()).toHaveLength(1)
  })

  it('shows basal reminder and records the habit dose', async () => {
    const { wrapper } = await setup() // 12:00, habit 08:00
    expect(wrapper.text()).toContain('今天 08:00 的长效打了吗？')
    await btn(wrapper, '打了，按习惯补记')!.trigger('click')
    await flushPromises()
    const doses = await useRepository().listDoses(0, Infinity)
    expect(doses).toHaveLength(1)
    expect(doses[0]).toMatchObject({ role: 'basal', units: 20, source: 'manual', insulinId: 'glargineU300' })
    await vi.waitFor(() => expect(wrapper.text()).not.toContain('的长效打了吗'))
  })

  it('"还没打" dismisses the basal reminder for today', async () => {
    const { wrapper } = await setup()
    await btn(wrapper, '还没打')!.trigger('click')
    await flushPromises()
    expect((await useRepository().getMeta()).basalReminderDismissedOn).toBe('2026-01-05')
    await vi.waitFor(() => expect(wrapper.text()).not.toContain('的长效打了吗'))
  })

  it('reminders still show when reading the settings meta fails', async () => {
    const { wrapper } = await setup({
      beforeMount: () => { vi.spyOn(useRepository(), 'getMeta').mockRejectedValue(new Error('read failed')) },
    })
    expect(wrapper.text()).toContain('今天 08:00 的长效打了吗？')
    await btn(wrapper, '还没打')!.trigger('click')
    await flushPromises()
    expect(dialog.fail).toHaveBeenCalledWith('read failed')
    vi.restoreAllMocks()
  })

  it('shows the backup reminder with days', async () => {
    const NOW0 = new Date(2026, 0, 5, 12, 0).getTime()
    const { wrapper } = await setup({ setupAt: NOW0 - 9 * DAY })
    await useRepository().saveMeta({ key: 'meta', schemaVersion: 1 })
    wrapper.unmount()
    const again = mount(TrialPage, { global: { plugins: [useProfileStore().$pinia, Vant], stubs: { BgChart: true, InsulinChart: true } } })
    await flushPromises()
    expect(again.text()).toContain('已经 9 天没有备份了')
    expect(again.findAll('button').some(b => b.text().includes('立即备份'))).toBe(true)
  })

  it('cancelled share does not mark lastBackupAt', async () => {
    const NOW0 = new Date(2026, 0, 5, 12, 0).getTime()
    const { wrapper } = await setup({ setupAt: NOW0 - 9 * DAY })
    await useRepository().saveMeta({ key: 'meta', schemaVersion: 1 })
    wrapper.unmount()
    const again = mount(TrialPage, { global: { plugins: [useProfileStore().$pinia, Vant], stubs: { BgChart: true, InsulinChart: true } } })
    await flushPromises()
    vi.stubGlobal('navigator', { canShare: () => true, share: vi.fn().mockRejectedValue(new DOMException('x', 'AbortError')) })
    await btn(again, '立即备份')!.trigger('click')
    await new Promise(r => setTimeout(r, 50))
    await flushPromises()
    expect((await useRepository().getMeta()).lastBackupAt).toBeUndefined()
    vi.unstubAllGlobals()
  })

  it('records store is shared (history feeds the result)', async () => {
    await setup()
    expect(useRecordsStore().lastNow).toBe(NOW)
  })

  it('remounting resets stale input', async () => {
    const { wrapper, pinia } = await setup()
    await fillBg(wrapper, '7')
    const trial = useTrialStore()
    trial.form = { ...trial.form, carbs: 60 }
    wrapper.unmount()
    const again = mount(TrialPage, { global: { plugins: [pinia, Vant], stubs: { BgChart: true, InsulinChart: true } } })
    await flushPromises()
    expect(trial.form.bg).toBeUndefined()
    expect(trial.form.carbs).toBeUndefined()
    expect(trial.result.status).toBe('needBg')
    expect(btn(again, '确认并记录')!.attributes('disabled')).toBeDefined()
  })

  it('shows IOB before glucose is entered when a recent bolus exists', async () => {
    const t0 = new Date(2026, 0, 5, 12, 0).getTime()
    const { wrapper } = await setup({
      beforeMount: () => useRepository().saveDose({ id: 'b', time: t0 - 3600_000, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }),
    })
    expect(wrapper.text()).toMatch(/短效剩余 \d+\.\d 单位/)
  })

  it('IOB line hidden without recent bolus', async () => {
    const { wrapper } = await setup()
    expect(wrapper.text()).not.toContain('短效剩余')
  })

  it('blocked card shows the fixed footer', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '3.5')
    expect(wrapper.text()).toContain('预测仅供参考，不能替代医生建议')
  })

  it('shows the fail toast when saving throws', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    await fillCarbs(wrapper, '60')
    vi.spyOn(useRepository(), 'transaction').mockRejectedValueOnce(new Error('boom'))
    await btn(wrapper, '确认并记录')!.trigger('click')
    await vi.waitFor(() => expect(dialog.fail).toHaveBeenCalledWith('保存失败，请重试'))
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
    expect(useTrialStore().confirming).toBe(false)
  })

  it('an unlogged basal is assumed taken: no deviation hint until 还没打 is tapped', async () => {
    const { wrapper } = await setup({ setupAt: new Date(2026, 0, 5, 12, 0).getTime() - 5 * DAY })
    await fillBg(wrapper, '7')
    expect(wrapper.text()).toContain('今天 08:00 的长效打了吗？')
    expect(wrapper.text()).not.toContain('长效作用比平时')
    await btn(wrapper, '还没打')!.trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('长效作用比平时少，未来'))
    expect(useTrialStore().basalDismissedOn).toBe('2026-01-05')
  })

  it('a dismissal saved earlier today is loaded on mount', async () => {
    const t0 = new Date(2026, 0, 5, 12, 0).getTime()
    const { wrapper, pinia } = await setup({ setupAt: t0 - 5 * DAY })
    await useRepository().saveMeta({ key: 'meta', schemaVersion: 1, lastBackupAt: t0, basalReminderDismissedOn: '2026-01-05' })
    wrapper.unmount()
    const again = mount(TrialPage, { global: { plugins: [pinia, Vant], stubs: { BgChart: true, InsulinChart: true } } })
    await flushPromises()
    await fillBg(again, '7')
    expect(again.text()).toContain('长效作用比平时少，未来')
  })

  it('no deviation hint for an on-time logged basal', async () => {
    const t0 = new Date(2026, 0, 5, 12, 0).getTime()
    const ok = await setup({ setupAt: t0 - 5 * DAY })
    const records = useRecordsStore()
    for (let d = 5; d >= 0; d--) {
      await records.addDose({ time: t0 - d * DAY - 4 * 3600_000, insulinId: 'glargineU300', units: 20, role: 'basal', source: 'manual' }, t0)
    }
    await fillBg(ok.wrapper, '7')
    expect(ok.wrapper.text()).not.toContain('长效作用比平时')
  })

  describe('FR-I3 bolus planned without food', () => {
    async function noFood() {
      const ctx = await setup()
      await fillBg(ctx.wrapper, '7')
      const trial = useTrialStore()
      expect(trial.form.units).toBe(6)
      const r = trial.result
      if (r.status !== 'ok' || r.carbAdvice?.kind !== 'range') throw new Error('expected a carb range')
      expect(r.carbAdvice.low).toBeGreaterThan(0)
      const grams = Math.round((r.carbAdvice.low + r.carbAdvice.high) / 2 / 5) * 5
      await btn(ctx.wrapper, '确认并记录')!.trigger('click')
      await flushPromises()
      return { ...ctx, trial, grams }
    }

    it('offers 按建议记录 X 克 / 只记录打针 / 返回填写', async () => {
      const { wrapper, grams } = await noFood()
      expect(btn(wrapper, `按建议记录 ${grams} 克`)).toBeDefined()
      expect(btn(wrapper, '只记录打针')).toBeDefined()
      expect(btn(wrapper, '返回填写')).toBeDefined()
      expect(dialog.show).not.toHaveBeenCalled()
    })

    it('按建议 records the dose and a single 按建议 meal of X grams', async () => {
      const { wrapper, grams, trial } = await noFood()
      dialog.show.mockResolvedValue('confirm')
      await btn(wrapper, `按建议记录 ${grams} 克`)!.trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listMeals(0, Infinity)).toHaveLength(1))
      const meal = (await useRepository().listMeals(0, Infinity))[0]!
      expect(meal).toMatchObject({ totalCarbs: grams, absorptionMin: 180, items: [{ name: '按建议', portions: 1, carbs: grams }] })
      expect((await useRepository().listDoses(0, Infinity)).map(d => d.units)).toEqual([6])
      expect((await useRepository().listTrials())[0]!.form.carbs).toBe(grams)
      expect(trial.form.bg).toBeUndefined()
    })

    it('只记录打针 asks the low-glucose confirm, then records only the dose', async () => {
      const { wrapper, trial } = await noFood()
      const r = trial.result
      expect(r.status === 'ok' && r.warnings.map(w => w.code)).toContain('PRED_HYPO')
      dialog.show.mockResolvedValueOnce('confirm')
      await btn(wrapper, '只记录打针')!.trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listDoses(0, Infinity)).toHaveLength(1))
      expect(dialog.show).toHaveBeenCalledWith({ message: '预测会出现低血糖，确定记录吗？' })
      expect(await useRepository().listMeals(0, Infinity)).toHaveLength(0)
    })

    it('cancelling the low-glucose confirm records nothing', async () => {
      const { wrapper } = await noFood()
      dialog.show.mockRejectedValueOnce(new Error('cancel'))
      await btn(wrapper, '只记录打针')!.trigger('click')
      await flushPromises()
      expect(dialog.show).toHaveBeenCalledTimes(1)
      expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
      expect(btn(wrapper, '确认并记录')!.attributes('disabled')).toBeUndefined()
    })

    it('返回填写 aborts without recording or changing the form', async () => {
      const { wrapper, trial } = await noFood()
      await btn(wrapper, '返回填写')!.trigger('click')
      await flushPromises()
      expect(dialog.show).not.toHaveBeenCalled()
      expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
      expect(trial.form).toMatchObject({ bg: 7, units: 6 })
      expect(trial.form.carbs).toBeUndefined()
      expect(btn(wrapper, '确认并记录')!.attributes('disabled')).toBeUndefined()
    })

    it('按建议 after the glucose went stale meanwhile applies and records nothing', async () => {
      const { wrapper, grams, trial } = await noFood()
      vi.advanceTimersByTime(16 * 60_000) // sheet still open; minute tick clears the stale glucose
      await flushPromises()
      expect(trial.form.bg).toBeUndefined()
      await btn(wrapper, `按建议记录 ${grams} 克`)!.trigger('click')
      await flushPromises()
      expect(trial.form.carbs).toBeUndefined()
      expect(trial.suggestedCarbs).toBeUndefined()
      // 没切到直接填碳水，也没填克数
      expect(wrapper.findAll('input').find(i => i.attributes('placeholder') === '克，可不填')).toBeUndefined()
      expect(dialog.show).not.toHaveBeenCalled()
      expect(await useRepository().listTrials()).toHaveLength(0)
    })

    it('no choice when food is entered or the dose is 0', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '7')
      const trial = useTrialStore()
      trial.form = { ...trial.form, units: 0 }
      await flushPromises()
      await btn(wrapper, '确认并记录')!.trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listTrials()).toHaveLength(1))
      expect(btn(wrapper, '只记录打针')).toBeUndefined()
    })
  })

  describe('exercise block', () => {
    const MIN = 60_000
    const at = (h: number, m: number) => new Date(2026, 0, 5, h, m).getTime()
    const saveEx = (time: number, kind: 'walk' | 'jog' = 'jog', durationMin = 30) =>
      useRepository().saveExercise({ id: `ex-${time}`, time, kind, durationMin, source: 'trial' })
    const rowLabels = (w: Awaited<ReturnType<typeof setup>>['wrapper']) => w.findAll('.lbl').map(l => l.text())

    it('exercise rows appear only after choosing walk or jog; defaults 30 min, now', async () => {
      const { wrapper } = await setup()
      expect(rowLabels(wrapper)).toContain('准备运动')
      expect(rowLabels(wrapper)).not.toContain('多长时间')
      expect(rowLabels(wrapper)).not.toContain('什么时候')
      await btn(wrapper, '走路')!.trigger('click')
      expect(rowLabels(wrapper)).toContain('多长时间')
      expect(rowLabels(wrapper)).toContain('什么时候')
      expect(useTrialStore().form.exercise).toEqual({ kind: 'walk', durationMin: 30, offsetMin: 0 })
      await btn(wrapper, '不运动')!.trigger('click')
      expect(rowLabels(wrapper)).not.toContain('多长时间')
      expect(useTrialStore().form.exercise).toBeUndefined()
    })

    it('offers 擦地 and 椭圆机 too', async () => {
      const { wrapper } = await setup()
      expect(wrapper.findAll('.exercise .seg').at(0)!.findAll('button').map(b => b.text()))
        .toEqual(['不运动', '走路', '慢跑', '擦地', '椭圆机'])
      await btn(wrapper, '擦地')!.trigger('click')
      expect(useTrialStore().form.exercise).toEqual({ kind: 'mop', durationMin: 30, offsetMin: 0 })
      await btn(wrapper, '椭圆机')!.trigger('click')
      expect(useTrialStore().form.exercise).toEqual({ kind: 'elliptical', durationMin: 30, offsetMin: 0 })
    })

    it('准备吃什么先选食物，直接填碳水克数只是一行小字，切换时清掉另一种填法', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '7')
      const trial = useTrialStore()
      const carbs = () => wrapper.findAll('input').find(i => i.attributes('placeholder') === '克，可不填')
      expect(carbs()).toBeUndefined()
      expect(wrapper.findAll('.meal .seg')).toHaveLength(0)
      expect(wrapper.find('.to-grams').text()).toBe('知道碳水克数？直接填')
      trial.mealItems = [{ food: BUILTIN_FOODS.find(f => f.id === 'rice')!, portions: 1 }]
      await wrapper.find('.to-grams').trigger('click')
      expect(trial.mealItems).toEqual([])
      expect(wrapper.text()).toContain('不要填食物总重量')
      await carbs()!.setValue('43')
      expect(trial.effectiveForm.carbs).toBe(43)
      expect(wrapper.find('.to-food').text()).toBe('改回选食物')
      await wrapper.find('.to-food').trigger('click')
      expect(trial.effectiveForm.carbs).toBeUndefined()
      expect(carbs()).toBeUndefined()
      expect(wrapper.find('.to-grams').exists()).toBe(true)
    })

    it('按克重选的食物，核对时写出碳水克数', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '7')
      await wrapper.find('input[type="search"]').setValue('米饭')
      await wrapper.findAll('.match').find(b => b.text().startsWith('米饭'))!.trigger('click')
      await wrapper.findAll('.picked .unit-toggle button').find(b => b.text() === '克')!.trigger('click')
      await wrapper.find('.picked .f-grams').setValue('200')
      expect(wrapper.text()).toContain('约 51.9 克碳水')
      expect(useTrialStore().effectiveForm.carbs).toBe(51.9)
    })

    it('duration presets, offsets and an emptied stepper never put NaN into the store', async () => {
      const { wrapper } = await setup()
      await btn(wrapper, '慢跑')!.trigger('click')
      await btn(wrapper, '45')!.trigger('click')
      await btn(wrapper, '30 分后')!.trigger('click')
      const trial = useTrialStore()
      expect(trial.form.exercise).toEqual({ kind: 'jog', durationMin: 45, offsetMin: 30 })
      const input = wrapper.find('.exercise .van-stepper input')
      await input.setValue('')
      await input.trigger('blur')
      await flushPromises()
      expect(trial.form.exercise!.durationMin).toBe(45)
      expect((wrapper.find('.exercise .van-stepper input').element as HTMLInputElement).value).toBe('45')
      await btn(wrapper, '走路')!.trigger('click')
      expect(trial.form.exercise).toEqual({ kind: 'walk', durationMin: 45, offsetMin: 30 })
    })

    it('typing into the stepper is not clamped mid-way: 1 then 15 gives 15', async () => {
      const { wrapper } = await setup()
      await btn(wrapper, '慢跑')!.trigger('click')
      const input = () => wrapper.find('.exercise .van-stepper input')
      await input().setValue('1')
      await flushPromises()
      expect(useTrialStore().form.exercise!.durationMin).toBe(30)
      expect((input().element as HTMLInputElement).value).toBe('1')
      await input().setValue('15')
      await flushPromises()
      expect(useTrialStore().form.exercise!.durationMin).toBe(15)
      expect((input().element as HTMLInputElement).value).toBe('15')
    })

    it('out-of-range typed values are clamped on blur: 200 gives 180, 3 gives 5', async () => {
      const { wrapper } = await setup()
      await btn(wrapper, '慢跑')!.trigger('click')
      const input = () => wrapper.find('.exercise .van-stepper input')
      await input().setValue('200')
      await input().trigger('blur')
      await flushPromises()
      expect(useTrialStore().form.exercise!.durationMin).toBe(180)
      expect((input().element as HTMLInputElement).value).toBe('180')
      await input().setValue('3')
      await input().trigger('blur')
      await flushPromises()
      expect(useTrialStore().form.exercise!.durationMin).toBe(5)
      expect((input().element as HTMLInputElement).value).toBe('5')
    })

    it('blurring a numeric stepper value keeps the + button working', async () => {
      const { wrapper } = await setup()
      await btn(wrapper, '慢跑')!.trigger('click')
      const input = () => wrapper.find('.exercise .van-stepper input')
      await input().setValue('20')
      await input().trigger('blur')
      await flushPromises()
      await wrapper.find('.exercise .van-stepper__plus').trigger('click')
      await flushPromises()
      expect(useTrialStore().form.exercise!.durationMin).toBe(25)
      expect((input().element as HTMLInputElement).value).toBe('25')
    })

    it('confirming with a jog records the exercise and resets to 不运动', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '7')
      await fillCarbs(wrapper, '40')
      await btn(wrapper, '慢跑')!.trigger('click')
      await btn(wrapper, '确认并记录')!.trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listExercises(0, Infinity)).toHaveLength(1))
      expect((await useRepository().listExercises(0, Infinity))[0]).toMatchObject({ kind: 'jog', durationMin: 30, time: NOW })
      await flushPromises()
      expect(useTrialStore().form.exercise).toBeUndefined()
      expect(btn(wrapper, '不运动')!.classes()).toContain('on')
    })

    it('a recorded upcoming exercise is listed; 没去，删掉 removes it after confirm', async () => {
      const { wrapper } = await setup({ beforeMount: () => saveEx(NOW + 30 * MIN) })
      expect(wrapper.text()).toContain('已记：12:30 慢跑 30 分钟（已算进预测）')
      dialog.show.mockRejectedValueOnce('cancel')
      await btn(wrapper, '没去，删掉')!.trigger('click')
      await flushPromises()
      expect(dialog.show).toHaveBeenCalledWith({ message: '删掉这条运动记录？' })
      expect(await useRepository().listExercises(0, Infinity)).toHaveLength(1)
      dialog.show.mockResolvedValueOnce('confirm')
      await btn(wrapper, '没去，删掉')!.trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listExercises(0, Infinity)).toHaveLength(0))
      await vi.waitFor(() => expect(wrapper.text()).not.toContain('已记：'))
    })

    it('overlap hint', async () => {
      const { wrapper } = await setup({ beforeMount: () => saveEx(NOW + 30 * MIN) })
      expect(wrapper.text()).not.toContain('会算两次')
      await btn(wrapper, '走路')!.trigger('click')
      await btn(wrapper, '30 分后')!.trigger('click')
      expect(wrapper.text()).toContain('和已记录的 12:30 慢跑时间重叠，会算两次')
      const exerciseButton = (text: string) => wrapper.findAll('.exercise button').find(b => b.text() === text)!
      await exerciseButton('现在').trigger('click')
      await exerciseButton('15').trigger('click')
      expect(wrapper.text()).not.toContain('会算两次')
    })

    it('exercise-only at 6.0 shows 运动前建议先吃 and confirming asks first', async () => {
      const make = async () => {
        const ctx = await setup()
        await fillBg(ctx.wrapper, '6')
        const trial = useTrialStore()
        trial.setUnits(0)
        await btn(ctx.wrapper, '慢跑')!.trigger('click')
        await flushPromises()
        const r = trial.result
        if (r.status !== 'ok' || r.carbAdvice?.kind !== 'range') throw new Error('expected a carb range')
        const x = Math.min(r.carbAdvice.high, Math.max(r.carbAdvice.low, Math.round((r.carbAdvice.low + r.carbAdvice.high) / 2 / 5) * 5))
        return { ...ctx, trial, x }
      }
      const a = await make()
      expect(a.wrapper.text()).toContain(`运动前建议先吃 ${a.x} 克`)
      expect(a.wrapper.text()).not.toContain('运动前先吃约 10 克再去') // 卡片已说吃多少，不再出另一个克数
      await btn(a.wrapper, '确认并记录')!.trigger('click')
      await flushPromises()
      expect(btn(a.wrapper, `按建议记录 ${a.x} 克`)).toBeDefined()
      expect(btn(a.wrapper, '只记录打针')).toBeUndefined()
      await btn(a.wrapper, '不吃，只记运动')!.trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listExercises(0, Infinity)).toHaveLength(1))
      expect(await useRepository().listMeals(0, Infinity)).toHaveLength(0)

      const b = await make()
      await btn(b.wrapper, '确认并记录')!.trigger('click')
      await flushPromises()
      await btn(b.wrapper, `按建议记录 ${b.x} 克`)!.trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listMeals(0, Infinity)).toHaveLength(1))
      expect((await useRepository().listMeals(0, Infinity))[0]).toMatchObject({ totalCarbs: b.x })
      expect(await useRepository().listExercises(0, Infinity)).toHaveLength(1)
    })

    describe('exercise-only with insulin on board (snack is fast sugar eaten now)', () => {
      // 30 分钟前打了 5 单位门冬、吃了 50 克；现在血糖 7，准备慢跑 45 分钟
      const onBoard = async () => {
        const repo = useRepository()
        await repo.saveDose({ id: 'b', time: NOW - 30 * MIN, insulinId: 'aspart', units: 5, role: 'bolus', source: 'manual' })
        await repo.saveMeal({ id: 'm', time: NOW - 30 * MIN, items: [{ name: '饭', portions: 1, carbs: 50 }], totalCarbs: 50, absorptionMin: 180 })
      }
      const make = async () => {
        const ctx = await setup({ beforeMount: onBoard })
        await fillBg(ctx.wrapper, '7')
        const trial = useTrialStore()
        expect(trial.form.units).toBe(0) // 刚打过短效：预填 0
        trial.form = { ...trial.form, mealOffsetMin: 30 } // 吃饭时间不影响运动前补糖
        await btn(ctx.wrapper, '慢跑')!.trigger('click')
        await btn(ctx.wrapper, '45')!.trigger('click')
        await flushPromises()
        const r = trial.result
        if (r.status !== 'ok' || r.carbAdvice?.kind !== 'range') throw new Error('expected a snack range')
        expect(r.snackAbsorptionMin).toBe(60)
        const x = Math.min(r.carbAdvice.high, Math.max(r.carbAdvice.low, Math.round((r.carbAdvice.low + r.carbAdvice.high) / 2 / 5) * 5))
        return { ...ctx, trial, x }
      }

      it('按建议吃 applies the grams as 60-min sugar now; the recomputed card agrees', async () => {
        const { wrapper, trial, x } = await make()
        expect(wrapper.find('.plan-card').text()).toContain(`运动前建议先吃 ${x} 克`)
        await btn(wrapper, `按建议吃 ${x} 克`)!.trigger('click')
        await flushPromises()
        expect(trial.form).toMatchObject({ carbs: x, absorptionMin: 60, mealOffsetMin: 0 })
        const card = wrapper.find('.plan-card').text()
        expect(card).not.toContain('运动前建议先吃')
        expect(card).not.toContain('可能会低血糖')
        expect(trial.snackApplied).toBe(true)
        expect(wrapper.find('.plan-card').findAll('button').map(x => x.text()).join()).not.toMatch(/改打 .*单位|这次先不打短效/)
      })

      it('bg 4.5 with insulin on board, jog 45: needs more than the cap, so the card shows the alert, not grams', async () => {
        const ctx = await setup({ beforeMount: onBoard })
        await fillBg(ctx.wrapper, '4.5')
        await btn(ctx.wrapper, '慢跑')!.trigger('click')
        await btn(ctx.wrapper, '45')!.trigger('click')
        await flushPromises()
        const card = ctx.wrapper.find('.plan-card').text()
        expect(card).toContain('运动可能让血糖降到低血糖：先吃 15 克快糖、复测后再决定，或这次缩短时间、改成走路')
        expect(card).not.toContain('运动前建议先吃')
        expect(ctx.wrapper.findAll('button').some(x => x.text().startsWith('按建议吃'))).toBe(false)
        expect(ctx.wrapper.text()).not.toContain('运动前血糖偏低：先吃 10–20 克')
      })

      it('the confirm sheet records the suggested grams as 60-min sugar now', async () => {
        const { wrapper, x } = await make()
        dialog.show.mockResolvedValue('confirm')
        await btn(wrapper, '确认并记录')!.trigger('click')
        await flushPromises()
        await btn(wrapper, `按建议记录 ${x} 克`)!.trigger('click')
        await vi.waitFor(async () => expect(await useRepository().listMeals(0, Infinity)).toHaveLength(2))
        const meal = (await useRepository().listMeals(0, Infinity)).find(m => m.id !== 'm')!
        expect(meal).toMatchObject({ time: NOW, totalCarbs: x, absorptionMin: 60, items: [{ name: '按建议', carbs: x }] })
        expect(dialog.show).not.toHaveBeenCalledWith({ message: '预测会出现低血糖，确定记录吗？' })
      })
    })

    it('an emptied dose field counts as 0: exercise-only asks 不吃，只记运动', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '6')
      const trial = useTrialStore()
      trial.form = { ...trial.form, units: NaN }
      await btn(wrapper, '慢跑')!.trigger('click')
      await flushPromises()
      await btn(wrapper, '确认并记录')!.trigger('click')
      await flushPromises()
      expect(btn(wrapper, '不吃，只记运动')).toBeDefined()
    })

    it('a bolus without food and with an exercise offers 只记打针和运动', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '7')
      expect(useTrialStore().form.units).toBe(6)
      await btn(wrapper, '走路')!.trigger('click')
      await flushPromises()
      await btn(wrapper, '确认并记录')!.trigger('click')
      await flushPromises()
      expect(btn(wrapper, '只记打针和运动')).toBeDefined()
      expect(btn(wrapper, '只记录打针')).toBeUndefined()
    })

    it('a blocked low hides the whole exercise card, recorded rows included', async () => {
      const { wrapper } = await setup({ beforeMount: () => saveEx(NOW + 30 * MIN) })
      await btn(wrapper, '慢跑')!.trigger('click')
      await fillBg(wrapper, '3.4')
      expect(useTrialStore().result.status).toBe('blocked')
      expect(wrapper.find('.exercise').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('准备运动')
      expect(wrapper.text()).not.toContain('已记：')
      await fillBg(wrapper, '7')
      expect(wrapper.text()).toContain('准备运动')
      expect(wrapper.text()).toContain('已记：12:30 慢跑 30 分钟')
    })

    it('basal insulin still shows the exercise block', async () => {
      const { wrapper } = await setup()
      useTrialStore().setInsulin('glargineU300')
      await flushPromises()
      expect(rowLabels(wrapper)).toContain('准备运动')
      await btn(wrapper, '走路')!.trigger('click')
      expect(rowLabels(wrapper)).toContain('多长时间')
    })
  })

  describe('FR-I2 stale glucose', () => {
    it('clears a glucose older than 15 minutes on the minute tick', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '7')
      const trial = useTrialStore()
      vi.advanceTimersByTime(15 * 60_000)
      await flushPromises()
      expect(trial.form.bg).toBe(7)
      expect(dialog.toast).not.toHaveBeenCalled()
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(trial.form.bg).toBeUndefined()
      expect(dialog.toast).toHaveBeenCalledWith('血糖已过时，请重新输入')
      expect((wrapper.find('input').element as HTMLInputElement).value).toBe('')
      expect(wrapper.text()).toContain('先填当前血糖')
    })

    it('clears it when the app comes back after more than 15 minutes', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '7')
      vi.setSystemTime(NOW + 20 * 60_000) // the interval never fired (app suspended)
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(useTrialStore().form.bg).toBeUndefined()
      expect(dialog.toast).toHaveBeenCalledWith('血糖已过时，请重新输入')
      expect(btn(wrapper, '确认并记录')!.attributes('disabled')).toBeDefined()
    })

    it('a resume within 15 minutes keeps the glucose', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '7')
      vi.setSystemTime(NOW + 10 * 60_000)
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(useTrialStore().form.bg).toBe(7)
      expect(dialog.toast).not.toHaveBeenCalled()
    })
  })

  describe('FR-I4 / M10 / M11', () => {
    it('opening the page right after a bolus prefills 0 units and shows hours since it', async () => {
      const t0 = new Date(2026, 0, 5, 12, 0).getTime()
      const { wrapper } = await setup({
        beforeMount: () => useRepository().saveDose({ id: 'b', time: t0 - 2 * 3600_000, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' }),
      })
      expect(useTrialStore().form.units).toBe(0)
      expect(wrapper.text()).toMatch(/短效剩余 \d+\.\d 单位 · 2\.0 小时前/)
    })

    it('no bolus in history: no time suffix', async () => {
      const { wrapper } = await setup()
      expect(wrapper.text()).not.toContain('短效剩余')
      expect(wrapper.text()).not.toContain('小时前')
    })

    it('history load failure still shows the low-glucose block (it does not depend on history)', async () => {
      const { wrapper } = await setup({
        beforeMount: () => { vi.spyOn(useRecordsStore(), 'loadRecent').mockRejectedValueOnce(new Error('idb')) },
      })
      await fillBg(wrapper, '3.5')
      expect(wrapper.text()).toContain('近期记录读取失败')
      expect(wrapper.text()).toContain('当前低血糖：先吃 15 克快糖，15 分钟后复测')
      expect(wrapper.text()).toContain('预测仅供参考，不能替代医生建议')
      expect(wrapper.find('.plan-card').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('怎么调')
      expect(btn(wrapper, '确认并记录')!.attributes('disabled')).toBeDefined()
    })

    it('读取失败时不显示未经核对的预填剂量或建议，不能记录', async () => {
      const { wrapper } = await setup({
        beforeMount: () => { vi.spyOn(useRecordsStore(), 'loadRecent').mockRejectedValueOnce(new Error('idb')) },
      })
      expect(wrapper.text()).toContain('近期记录读取失败')
      await fillBg(wrapper, '7')
      expect(wrapper.find('.dose-row').exists()).toBe(false)
      expect(useTrialStore().result.status).toBe('ok')
      expect(wrapper.find('.plan-card').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('怎么调')
      expect(wrapper.text()).not.toContain('参考')
      expect(wrapper.text()).not.toContain('短效剩余')
      expect(btn(wrapper, '确认并记录')!.attributes('disabled')).toBeDefined()
      await btn(wrapper, '确认并记录')!.trigger('click')
      await flushPromises()
      expect(await useRepository().listTrials()).toHaveLength(0)
    })

    it('点重新读取会保留有效的血糖，读到刚记过的短效后才预填 0', async () => {
      const { wrapper } = await setup({
        async beforeMount() {
          await useRepository().saveDose({ id: 'b', time: NOW - 3600_000, insulinId: 'aspart', units: 4, role: 'bolus', source: 'manual' })
          vi.spyOn(useRecordsStore(), 'loadRecent').mockRejectedValueOnce(new Error('idb'))
        },
      })
      await fillBg(wrapper, '7.5')
      await btn(wrapper, '重新读取')!.trigger('click')
      await vi.waitFor(() => expect(wrapper.find('.plan-card').exists()).toBe(true))
      expect(wrapper.text()).not.toContain('近期记录读取失败')
      expect(useTrialStore().form).toMatchObject({ bg: 7.5, units: 0 })
      expect(wrapper.text()).toContain('短效剩余')
    })
  })

  describe('FR-I6 iOS browser banner', () => {
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
    const banner = '请从主屏幕图标打开，否则数据会分成两份'
    it('shows a persistent banner in iOS Safari', async () => {
      vi.stubGlobal('navigator', { userAgent: IPHONE, standalone: false, platform: 'iPhone', maxTouchPoints: 5 })
      vi.stubGlobal('matchMedia', () => ({ matches: false }))
      const { wrapper } = await setup()
      expect(wrapper.text()).toContain(banner)
      await fillBg(wrapper, '7')
      expect(wrapper.text()).toContain(banner)
    })
    it('no banner from the home screen or elsewhere', async () => {
      vi.stubGlobal('navigator', { userAgent: IPHONE, standalone: true, platform: 'iPhone', maxTouchPoints: 5 })
      expect((await setup()).wrapper.text()).not.toContain(banner)
      vi.unstubAllGlobals()
      expect((await setup()).wrapper.text()).not.toContain(banner)
    })
  })
  describe('low sugar sheet', () => {
    const exact = (w: Awaited<ReturnType<typeof setup>>['wrapper'], t: string) => w.findAll('button').find(b => b.text() === t)
    const openSheet = async (w: Awaited<ReturnType<typeof setup>>['wrapper']) => {
      await fillBg(w, '3.4')
      await btn(w, '记一下吃了什么')!.trigger('click')
      await flushPromises()
    }
    it('blocked low shows equivalents and records the sugar with the glucose', async () => {
      const { wrapper } = await setup()
      await fillBg(wrapper, '3.4')
      expect(wrapper.text()).toContain('15 克快糖约等于：葡萄糖约 16 克、可乐 ½ 罐、蜂蜜 1 汤匙')
      await openSheet(wrapper)
      expect(wrapper.text()).toContain('会同时记下当前血糖 3.4')
      expect(exact(wrapper, '记录')!.attributes('disabled')).toBeDefined()
      await wrapper.findAll('button.match').find(b => b.text().includes('可乐'))!.trigger('click')
      await exact(wrapper, '记录')!.trigger('click')
      await vi.waitFor(() => expect(dialog.success).toHaveBeenCalledWith('已记录，15 分钟后复测'), { timeout: 5000 })
      const repo = useRepository()
      const meals = await repo.listMeals(0, NOW + 1e9)
      expect(meals).toHaveLength(1)
      expect(meals[0].absorptionMin).toBeCloseTo(60, 6)
      expect(meals[0].items[0].foodId).toBe('cola')
      const bgs = await repo.listBg(0, NOW + 1e9)
      expect(bgs).toHaveLength(1)
      expect(bgs[0]).toMatchObject({ value: 3.4, source: 'manual' })
    })
    it('honey in the low sheet absorbs over 120 minutes, so it is marked as taken for a low', async () => {
      const { wrapper } = await setup()
      await openSheet(wrapper)
      await wrapper.findAll('button.match').find(b => b.text().includes('蜂蜜'))!.trigger('click')
      await exact(wrapper, '记录')!.trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listMeals(0, NOW + 1e9)).toHaveLength(1), { timeout: 5000 })
      expect((await useRepository().listMeals(0, NOW + 1e9))[0]).toMatchObject({ absorptionMin: 120, forLow: true })
    })
    it('grams in the low sheet are saved as 60-minute absorption', async () => {
      const { wrapper } = await setup()
      await openSheet(wrapper)
      await wrapper.find('.low-sheet .to-grams').trigger('click')
      await wrapper.find('.low-sheet .f-carbs').setValue('15')
      await exact(wrapper, '记录')!.trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listMeals(0, NOW + 1e9)).toHaveLength(1), { timeout: 5000 })
      const m = (await useRepository().listMeals(0, NOW + 1e9))[0]
      expect(m).toMatchObject({ totalCarbs: 15, absorptionMin: 60 })
    })
    it('a failed save shows the error and keeps the sheet open; the retry saves one meal with the edits', async () => {
      const { wrapper } = await setup()
      await openSheet(wrapper)
      const spy = vi.spyOn(useRecordsStore(), 'logTreatment').mockRejectedValueOnce(new Error('坏了'))
      await wrapper.findAll('button.match').find(b => b.text().includes('可乐'))!.trigger('click')
      await exact(wrapper, '记录')!.trigger('click')
      await flushPromises()
      expect(dialog.fail).toHaveBeenCalledWith('坏了')
      expect(wrapper.text()).toContain('会同时记下当前血糖 3.4')
      // 重试前改一下：再加一份可乐
      await wrapper.findAll('button.match').find(b => b.text().includes('可乐'))!.trigger('click')
      await exact(wrapper, '记录')!.trigger('click')
      await vi.waitFor(() => expect(dialog.success).toHaveBeenCalledWith('已记录，15 分钟后复测'), { timeout: 5000 })
      expect(spy).toHaveBeenCalledTimes(2)
      const meals = await useRepository().listMeals(0, NOW + 1e9)
      expect(meals).toHaveLength(1)
      expect(meals[0].items[0]).toMatchObject({ foodId: 'cola', portions: 2 })
      expect(await useRepository().listBg(0, NOW + 1e9)).toHaveLength(1)
    })

    it('picked sugar shows above the quick list; the total, the glucose line and 记录 sit in a sticky footer', async () => {
      const { wrapper } = await setup()
      await openSheet(wrapper)
      await wrapper.findAll('button.match').find(b => b.text().includes('可乐'))!.trigger('click')
      const sheet = wrapper.find('.low-sheet')
      const picked = sheet.find('.picked').element
      const quickList = sheet.find('.matches').element
      expect(picked.compareDocumentPosition(quickList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      const foot = sheet.find('.low-foot')
      expect(foot.text()).toContain('约 35.3 克碳水')
      expect(foot.text()).toContain('会同时记下当前血糖 3.4')
      expect(foot.findAll('button').some(b => b.text() === '记录')).toBe(true)
      expect(sheet.text().match(/约 35\.3 克碳水/g)).toHaveLength(1) // 总量只显示在底部
    })
  })
})

describe('手机试算指引', () => {
  it('查看和关闭本页帮助保留输入，且不保存试算', async () => {
    const { wrapper: w } = await setup()
    await fillBg(w, '7.2')
    const help = btn(w, '怎么用')
    expect(help).toBeDefined()
    await help!.trigger('click')
    expect(w.get('.page-guide').text()).toContain('小数点')
    expect(w.get('.page-guide').text()).toContain('确认并记录')
    await btn(w, '知道了')!.trigger('click')
    expect(w.find('.page-guide').exists()).toBe(false)
    expect(useTrialStore().form.bg).toBe(7.2)
    expect(await useRepository().listTrials()).toHaveLength(0)
  })
})

describe('手机试算核对', () => {
  it('当前低血糖时隐藏打针、吃饭表单，改回正常实测值不丢之前的计划', async () => {
    const { wrapper: w } = await setup()
    await fillCarbs(w, '43')
    await fillBg(w, '3.5')
    expect(w.find('.dose-row').exists()).toBe(false)
    expect(w.find('.to-grams').exists()).toBe(false)
    expect(w.get('[role=alert]').text()).toContain('当前低血糖')
    await fillBg(w, '7')
    expect(w.find('.dose-row').exists()).toBe(true)
    expect(w.get('.verify-plan').text()).toContain('43 克')
  })
  it('常吃主食可以直接加，核对区跟随剂量、食物和运动更新，点看结果不保存', async () => {
    const { wrapper: w } = await setup()
    expect(w.text()).toContain('预填')
    await fillBg(w, '7.1')
    await btn(w, '米饭')!.trigger('click')
    await w.get('.dose-row .van-stepper__plus').trigger('click')
    await btn(w, '走路')!.trigger('click')
    await btn(w, '看试算结果')!.trigger('click')
    const check = w.get('.verify-plan').text()
    expect(check).toContain('7.1 mmol/L')
    expect(check).toContain('门冬')
    expect(check).toContain('7 单位')
    expect(check).toContain('38.9 克')
    expect(check).toContain('走路 30 分钟')
    expect(await useRepository().listTrials()).toHaveLength(0)
    await w.get('.picked .del').trigger('click')
    expect(w.get('.verify-plan').text()).not.toContain('38.9 克')
  })
  it('血糖过时后在输入旁持续提示重新测量，重新填写后消失', async () => {
    const { wrapper: w } = await setup()
    await fillBg(w, '7.1')
    vi.setSystemTime(NOW + 16 * 60_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(w.text()).toContain('血糖已过时')
    await fillBg(w, '7.5')
    expect(w.text()).not.toContain('血糖已过时')
  })
})

it('计划碳水超限时仍优先显示当前低血糖和补糖入口，实测值恢复后再改碳水', async () => {
  const { wrapper: w } = await setup()
  await fillCarbs(w, '500')
  await fillBg(w, '3.2')
  expect(w.text()).toContain('当前低血糖：先吃 15 克快糖')
  expect(w.find('.low-btn').exists()).toBe(true)
  expect(w.find('.dose-row').exists()).toBe(false)
  expect(w.find('.exercise').exists()).toBe(false)
  await fillBg(w, '7')
  expect(w.text()).toContain('碳水应在 0–300 克之间')
  expect(w.find('.low-btn').exists()).toBe(false)
  expect(btn(w, '确认并记录')!.attributes('disabled')).toBeDefined()
})

it('等待历史记录时先拦截低血糖，直到读取完成才显示建议、提醒或允许记录', async () => {
  let finish!: () => void
  const wait = new Promise<void>(resolve => { finish = resolve })
  const { wrapper: w } = await setup({
    beforeMount() { vi.spyOn(useRecordsStore(), 'loadRecent').mockReturnValueOnce(wait) },
  })
  await fillBg(w, '7.5')
  expect(w.find('.plan-card').exists()).toBe(false)
  expect(w.find('.verify-plan').exists()).toBe(false)
  expect(w.text()).not.toContain('的长效打了吗')
  expect(btn(w, '确认并记录')!.attributes('disabled')).toBeDefined()
  await fillBg(w, '3.2')
  expect(w.find('.low-btn').exists()).toBe(true)
  await fillBg(w, '7.5')
  finish()
  await flushPromises()
  expect(w.find('.plan-card').exists()).toBe(true)
  expect(btn(w, '确认并记录')!.attributes('disabled')).toBeUndefined()
})

it('读屏可区分打针、食物和运动的加减按钮与数字框', async () => {
  const { wrapper: w } = await setup()
  await btn(w, '米饭')!.trigger('click')
  await btn(w, '走路')!.trigger('click')
  for (const name of ['胰岛素单位数', '米饭份数', '运动分钟数']) {
    expect(w.find('button[aria-label="减少' + name + '"]').exists()).toBe(true)
    expect(w.find('input[aria-label="' + name + '"]').exists()).toBe(true)
    expect(w.find('button[aria-label="增加' + name + '"]').exists()).toBe(true)
  }
})

it.each(['3.2', '6.8'])('新记的血糖 %s 与试算不一致时停止旧建议，必须重新核对当前实测', async value => {
  const { wrapper: w } = await setup()
  await fillBg(w, '9.0')
  await fillCarbs(w, '50')
  expect(w.find('.plan-card').exists()).toBe(true)
  vi.setSystemTime(NOW + 60_000)
  await btn(w, '记血糖')!.trigger('click')
  await w.get('.c-bg').setValue(value)
  await w.get('.c-save').trigger('click')
  await vi.waitFor(() => expect(w.text()).toContain('刚记的血糖'))
  expect(useTrialStore().form.bg).toBeUndefined()
  expect(w.find('.plan-card').exists()).toBe(false)
  expect(w.find('.verify-plan').exists()).toBe(false)
  expect(btn(w, '确认并记录')!.attributes('disabled')).toBeDefined()
  if (value === '3.2') {
    expect(w.find('.dose-row').exists()).toBe(false)
    await w.get('.correct-sheet button').trigger('click')
    expect(w.text()).toContain('低血糖')
  }
  await w.get('#bg-field').setValue('7.2')
  await flushPromises()
  expect(w.text()).not.toContain('刚记的血糖')
  expect(w.find('.plan-card').exists()).toBe(true)
  expect(await useRepository().listTrials()).toHaveLength(0)
})

it('记血糖与当前试算分开，可取消、补记历史，不填回当前血糖也不延长有效期', async () => {
  const { wrapper: w } = await setup()
  const trial = useTrialStore()
  await btn(w, '记血糖')!.trigger('click')
  await w.get('.c-bg').setValue('5.2')
  await w.get('.correct-sheet button').trigger('click')
  expect(await useRepository().listBg(0, NOW)).toEqual([])
  expect(trial.form.bg).toBeUndefined()
  await w.get('.bg-input input').setValue('7.2')
  vi.setSystemTime(NOW + 60_000)
  await btn(w, '记血糖')!.trigger('click')
  expect((w.get('.c-bg').element as HTMLInputElement).value).toBe('')
  await w.get('.c-bg').setValue('6.3')
  await w.get('.c-time').setValue('2026-01-03T11:00')
  await w.get('.c-save').trigger('click')
  await vi.waitFor(() => expect(dialog.success).toHaveBeenCalled())
  expect(trial.form.bg).toBe(7.2)
  expect(trial.bgEnteredAt).toBe(NOW)
  expect(await useRepository().listBg(0, NOW)).toEqual([
    expect.objectContaining({ value: 6.3, time: new Date(2026, 0, 3, 11).getTime(), source: 'manual' }),
  ])
  expect(await useRepository().listTrials()).toEqual([])
})

describe('启用了「早上会升」', () => {
  const day = (d: number, h: number) => new Date(2026, 0, d, h).getTime()
  const HABIT = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 }
  const AB: DawnRise = { basal: HABIT, points: [{ min: 485, left: 3 }, { min: 600, left: 1.8 }, { min: 720, left: 0 }] }
  const REMIND = '最近测的和现在用的对不上，可能会打多，请先到「专项校准」核对「早上会升」'
  const REVIEW = '早餐可能打多了，请先到「复盘 → 我的系数」核对「早上会升」'
  const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 })
  /** 那天 8:00 测的，升得比现在用的少 */
  const less = (d: number): CalibRecord => ({
    id: 'am' + d, kind: 'dawn', insulinId: 'aspart', startedAt: day(d, 8), dueAt: day(d, 12), finishedAt: day(d, 12),
    startBg: 6, readings: [6.2, 6.6, 7.4, 7.6], basal: HABIT, status: 'done',
  })
  const enable = async () => {
    await saveDawnVersion(useRepository(), AB, NOW - 20 * DAY)
    await useProfileStore().load()
  }
  /** 填好血糖、剂量和碳水，等计划卡片出来 */
  async function plan(w: Awaited<ReturnType<typeof setup>>['wrapper'], bg: string, units: number, carbs: number) {
    await fillBg(w, bg)
    const trial = useTrialStore()
    trial.form = { ...trial.form, units, carbs }
    await until(() => expect(w.find('.plan-card').exists()).toBe(true))
    await flushPromises()
    return w.get('.plan-card')
  }

  it('没升才会低血糖：标题、上面的提示和确认框都写明，最低仍写显示的曲线', async () => {
    const { wrapper: w } = await setup({ now: day(5, 8), beforeMount: enable })
    const card = await plan(w, '8', 5, 40)
    expect(card.classes()).toContain('lv-hypo')
    expect(card.get('.title').text()).toBe('今早没升的话可能会低血糖')
    expect(card.get('.dawn-line').text()).toBe('已算上早上会升约 3.0（到 12:00）')
    expect(Number(/预测最低 ([\d.]+)/.exec(card.get('.stats').text())![1])).toBeGreaterThanOrEqual(5)
    expect(card.text()).not.toMatch(/这个方案合适|餐后可能偏高/)
    expect(w.get('.warning.red').text()).toContain('如果今早没升，预计')
    dialog.show.mockRejectedValueOnce(new Error('cancel'))
    await btn(w, '确认并记录')!.trigger('click')
    await until(() => expect(dialog.show).toHaveBeenCalledWith({ message: '今早没升的话可能会低血糖，确定记录吗？' }))
    await flushPromises()
    expect(await useRepository().listTrials()).toEqual([])
  })

  it('算上会升也会低血糖：标题和确认框照旧', async () => {
    const { wrapper: w } = await setup({ now: day(5, 8), beforeMount: enable })
    const card = await plan(w, '7', 9, 40)
    expect(card.get('.title').text()).toBe('可能会低血糖')
    dialog.show.mockRejectedValueOnce(new Error('cancel'))
    await btn(w, '确认并记录')!.trigger('click')
    await until(() => expect(dialog.show).toHaveBeenCalledWith({ message: '预测会出现低血糖，确定记录吗？' }))
  })

  it('最近测出升得少：晚上试算也提醒，用不到早上会升就不写那一行', async () => {
    const { wrapper: w } = await setup({ now: day(5, 18), beforeMount: async () => {
      await enable()
      await useRepository().saveCalibTest(less(4))
    } })
    const card = await plan(w, '8', 3, 40)
    expect(card.findAll('.alert-line').map(a => a.text())).toEqual([REMIND])
    expect(card.find('.dawn-line').exists()).toBe(false)
  })

  it('测试和系数在别的页面改过：再打开或切回试算时重新读', async () => {
    const { wrapper: w, pinia } = await setup({ now: day(5, 18), beforeMount: enable })
    expect((await plan(w, '8', 3, 40)).text()).not.toContain(REMIND)
    await useRepository().saveCalibTest(less(4))
    document.dispatchEvent(new Event('visibilitychange'))
    await until(() => expect(w.get('.plan-card').text()).toContain(REMIND))
    w.unmount()

    await useRepository().deleteCalibTests(['am4'])
    const again = mount(TrialPage, { global: { plugins: [pinia, Vant], stubs: { BgChart: true, InsulinChart: true } } })
    expect((await plan(again, '8', 3, 40)).text()).not.toContain(REMIND)
    await useRepository().saveCalibTest(less(4))
    again.unmount()
    const third = mount(TrialPage, { global: { plugins: [pinia, Vant], stubs: { BgChart: true, InsulinChart: true } } })
    expect((await plan(third, '8', 3, 40)).text()).toContain(REMIND)
    // 停用以后就不提醒了
    await useProfileStore().setParams({ icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: undefined }, NOW)
    await until(() => expect(third.get('.plan-card').text()).not.toContain(REMIND))
  })

  describe('复盘里说要改小或停用', () => {
    type W = Awaited<ReturnType<typeof setup>>['wrapper']
    const alerts = (w: W) => w.findAll('.plan-card .alert-line').map(a => a.text())
    const low = { time: day(4, 10) + 30 * 60_000, value: 3.4, source: 'manual' as const }
    /** 01-04 8:00 按试算打了早餐 */
    async function breakfast() {
      await enable()
      const trial = useTrialStore()
      trial.resetForm(day(4, 8))
      trial.form = { ...trial.form, bg: 8, units: 4, carbs: 45 }
      expect(await trial.confirm(day(4, 8))).toBeDefined()
    }
    const lowBreakfast = async () => { await breakfast(); await useRecordsStore().addBg(low, low.time) }
    /** 记一条血糖，等它存好 */
    async function logBg(w: W, value: string, time?: string) {
      const count = (await useRepository().listBg(0, Date.now())).length
      await btn(w, '记血糖')!.trigger('click')
      await w.get('.c-bg').setValue(value)
      if (time) await w.get('.c-time').setValue(time)
      await w.get('.c-save').trigger('click')
      await vi.waitFor(async () => expect(await useRepository().listBg(0, Date.now())).toHaveLength(count + 1))
    }

    it('昨天早餐后低过：今天早上计划卡片提醒；两处都说就写两行；停用以后就没有了', async () => {
      const { wrapper: w } = await setup({ now: day(5, 8), beforeMount: lowBreakfast })
      await plan(w, '8', 4, 45)
      await until(() => expect(alerts(w)).toEqual([REVIEW]))
      const back = () => document.dispatchEvent(new Event('visibilitychange'))
      const reading = (await useRepository().listBg(low.time, low.time))[0]!
      await useRepository().deleteBg(reading.id) // 在别处删掉，切回来
      back()
      await until(() => expect(alerts(w)).toEqual([]))
      await useRepository().saveBg(reading)
      await useRepository().saveCalibTest(less(3))
      back()
      await until(() => expect(alerts(w)).toEqual([REMIND, REVIEW]))
      await useProfileStore().setParams({ icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: undefined }, NOW)
      await until(() => expect(alerts(w)).toEqual([]))
    })
    it('复盘的记录读得慢：计划卡片照常先出来，提醒后到', async () => {
      let finish!: () => void
      const wait = new Promise<void>(resolve => { finish = resolve })
      const { wrapper: w } = await setup({ now: day(5, 8), beforeMount: async () => {
        await lowBreakfast()
        const trials = await useRepository().listTrials()
        vi.spyOn(useRepository(), 'listTrials').mockImplementationOnce(() => wait.then(() => trials))
      } })
      await plan(w, '8', 4, 45)
      expect(alerts(w)).toEqual([])
      expect(btn(w, '确认并记录')!.attributes('disabled')).toBeUndefined()
      finish()
      await until(() => expect(alerts(w)).toEqual([REVIEW]))
    })
    it('刚在这里补记了早餐后的低血糖：马上提醒', async () => {
      const { wrapper: w } = await setup({ now: day(5, 8), beforeMount: breakfast })
      await plan(w, '8', 4, 45)
      expect(alerts(w)).toEqual([])
      await logBg(w, '3.4', '2026-01-04T10:30')
      await until(() => expect(alerts(w)).toEqual([REVIEW]))
    })
    it('在这里记下或删掉什么，都重新读一次；没存成的不读', async () => {
      const { wrapper: w } = await setup({ now: day(5, 11), beforeMount: async () => {
        await enable()
        await useRepository().saveExercise({ id: 'walk', time: day(5, 11) + 30 * 60_000, kind: 'walk', durationMin: 30, source: 'trial' })
      } })
      const read = vi.spyOn(useRepository(), 'listParamVersions')
      const readsOnce = async (act: () => Promise<unknown>) => {
        await flushPromises()
        read.mockClear()
        await act()
        await until(() => expect(read).toHaveBeenCalledTimes(1))
      }
      await readsOnce(() => btn(w, '打了，按习惯补记')!.trigger('click'))
      await readsOnce(() => btn(w, '没去，删掉')!.trigger('click'))
      await readsOnce(async () => {
        await plan(w, '8', 4, 45)
        vi.spyOn(useTrialStore(), 'confirm').mockRejectedValueOnce(new Error('存不下'))
        await btn(w, '确认并记录')!.trigger('click')
        await until(() => expect(dialog.fail).toHaveBeenCalledWith('保存失败，请重试'))
        expect(read).not.toHaveBeenCalled()
        await btn(w, '确认并记录')!.trigger('click')
        await until(() => expect(dialog.success).toHaveBeenCalledWith('已记录'))
      })
      await readsOnce(async () => {
        await fillBg(w, '3.4')
        await btn(w, '记一下吃了什么')!.trigger('click')
        await flushPromises()
        await w.findAll('button.match').find(b => b.text().includes('可乐'))!.trigger('click')
        await w.get('.low-save').trigger('click')
        await until(() => expect(dialog.success).toHaveBeenCalledWith('已记录，15 分钟后复测'))
      })
    })
    it('点「还没打」以后也重新读', async () => {
      const { wrapper: w } = await setup({ now: day(5, 11), beforeMount: enable })
      await flushPromises()
      const read = vi.spyOn(useRepository(), 'listParamVersions')
      await btn(w, '还没打')!.trigger('click')
      await until(() => expect(read).toHaveBeenCalledTimes(1))
    })
    it('没启用：打开、切回来、记录以后都不读复盘的记录', async () => {
      const { wrapper: w } = await setup({ now: day(5, 8), beforeMount: () => {
        vi.spyOn(useRepository(), 'listTrials'); vi.spyOn(useRepository(), 'listParamVersions')
      } })
      document.dispatchEvent(new Event('visibilitychange'))
      await plan(w, '8', 4, 45)
      await btn(w, '确认并记录')!.trigger('click')
      await until(() => expect(dialog.success).toHaveBeenCalledWith('已记录'))
      await flushPromises()
      expect(useRepository().listTrials).not.toHaveBeenCalled()
      expect(useRepository().listParamVersions).not.toHaveBeenCalled()
      expect(alerts(w)).toEqual([])
    })
  })
})

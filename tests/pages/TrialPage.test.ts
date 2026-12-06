// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import { useProfileStore } from '../../src/stores/profile'
import { useRecordsStore } from '../../src/stores/records'
import { useTrialStore } from '../../src/stores/trial'
import TrialPage from '../../src/pages/TrialPage.vue'
import { freshRepo } from '../helpers'

const dialog = vi.hoisted(() => ({ show: vi.fn(), fail: vi.fn(), success: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()), showConfirmDialog: dialog.show,
  showFailToast: dialog.fail, showSuccessToast: dialog.success,
}))

const DAY = 86_400_000
let NOW = 0
async function setup(opts: { calibration?: boolean; now?: number; setupAt?: number } = {}) {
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

beforeEach(() => { vi.useRealTimers(); dialog.show.mockReset(); dialog.fail.mockReset(); dialog.success.mockReset() })

describe('TrialPage', () => {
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
    expect(wrapper.text()).toContain('建议吃')
    expect(wrapper.text()).toContain('短效剩余')
  })

  it('shows the calibration tag only in calibration mode', async () => {
    expect((await setup()).wrapper.text()).toContain('校准期')
    expect((await setup({ calibration: false })).wrapper.text()).not.toContain('校准期')
  })

  it('blocked state hides advice and disables confirm', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '3.5')
    expect(wrapper.text()).toContain('先吃 15 克快糖')
    expect(wrapper.text()).not.toContain('建议吃')
    expect(btn(wrapper, '确认并记录')!.attributes('disabled')).toBeDefined()
  })

  it('asks before recording when over the max single dose', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
    const trial = useTrialStore()
    trial.form = { ...trial.form, units: 20 }
    await flushPromises()
    dialog.show.mockRejectedValueOnce(new Error('cancel'))
    await btn(wrapper, '确认并记录')!.trigger('click')
    await flushPromises()
    expect(dialog.show).toHaveBeenCalledTimes(1)
    expect(await useRepository().listDoses(0, Infinity)).toHaveLength(0)
    dialog.show.mockResolvedValueOnce('confirm')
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

  it('shows IOB before glucose is entered', async () => {
    const { wrapper } = await setup()
    expect(wrapper.text()).toContain('短效剩余 0.0 单位')
  })

  it('blocked card shows the fixed footer', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '3.5')
    expect(wrapper.text()).toContain('预测仅供参考，不能替代医生建议')
  })

  it('shows the fail toast when saving throws', async () => {
    const { wrapper } = await setup()
    await fillBg(wrapper, '7')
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
})

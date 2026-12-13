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

const ui = vi.hoisted(() => ({ fail: vi.fn(), success: vi.fn(), toast: vi.fn(), confirm: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()),
  showFailToast: ui.fail, showSuccessToast: ui.success, showToast: ui.toast, showConfirmDialog: ui.confirm,
}))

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
  vi.restoreAllMocks()
  ui.fail.mockReset(); ui.success.mockReset(); ui.toast.mockReset(); ui.confirm.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Wrapper = Awaited<ReturnType<typeof setup>>['wrapper']
const btn = (w: Wrapper, text: string) => w.findAll('button').find(b => b.text().includes(text))
const btnExact = (w: Wrapper, text: string) => w.findAll('button').find(b => b.text() === text)
const popup = (w: Wrapper, cls: string) => w.findAllComponents({ name: 'VanPopup' }).find(p => String(p.vm.$attrs.class ?? '').includes(cls))!
async function openImport(w: Wrapper) {
  await btnExact(w, '导入血糖仪')!.trigger('click'); await flushPromises()
}
async function openSheet(w: Wrapper) {
  await btn(w, '订正血糖')!.trigger('click'); await flushPromises()
}

describe('CurvePage', () => {
  it('no reading in 24 h → empty-state copy, insulin chart shown', async () => {
    const { wrapper } = await setup()
    expect(wrapper.text()).toContain('最近 24 小时没有血糖。导入血糖仪数据，或点「订正血糖」填一个读数，就能开始推算')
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
    expect(wrapper.text()).toContain('隔得越久越不准，导入血糖仪数据或订正一下')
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
  describe('CGM', () => {
    const cgmPts = (n: number) => Array.from({ length: n }, (_, i) => ({ time: NOW - (18 - i) * MIN, value: Math.round((6 + 0.08 * i) * 100) / 100 }))
    it('latest CGM reading drives the estimate card', async () => {
      const { wrapper } = await setup({
        beforeMount: async () => { await saveBg(NOW - 200 * MIN, 7); await useRepository().putCgm(cgmPts(16)) },
      })
      expect(wrapper.text()).toContain('按 11:57 血糖仪的 7.2（上升）推算，已过 3 分钟')
    })
    it('a CGM anchor older than 4 h greys the estimate with the stale hint', async () => {
      const { wrapper } = await setup({ beforeMount: () => useRepository().putCgm([{ time: NOW - 300 * MIN, value: 7 }]) })
      expect(wrapper.find('.est-from').exists()).toBe(true)
      expect(wrapper.find('.est-value').classes()).toContain('stale')
      expect(wrapper.text()).toContain('隔得越久越不准，导入血糖仪数据或订正一下')
    })
    it('visibilitychange to visible reloads CGM readings', async () => {
      const { wrapper } = await setup()
      expect(wrapper.find('.est-from').exists()).toBe(false)
      await useRepository().putCgm([{ time: NOW - 5 * MIN, value: 6.3 }])
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.waitFor(() => expect(wrapper.find('.est-from').exists()).toBe(true))
      expect(wrapper.find('.est-from').text()).toContain('按 11:55 血糖仪的 6.3')
      expect(wrapper.findComponent(CurveChart).props().cgm).toEqual([{ time: NOW - 5 * MIN, value: 6.3 }])
    })
    it('CGM comparisons show under 和血糖仪比', async () => {
      const { wrapper } = await setup({
        beforeMount: async () => { await saveBg(NOW - 200 * MIN, 7); await useRepository().putCgm([{ time: NOW - 140 * MIN, value: 8 }]) },
      })
      const card = wrapper.find('.stats')
      expect(card.text()).toContain('和血糖仪比（最近 24 小时）')
      expect(card.text()).toContain('1 小时后（1 次）')
      expect(card.find('.cgm-stats-title').exists()).toBe(true)
      expect(card.findAll('.cgm-stats-line').length).toBeGreaterThan(0)
    })
    it('CGM read failure keeps the page working', async () => {
      const { wrapper } = await setup({
        beforeMount: async () => {
          await saveBg(NOW - 60 * MIN, 7)
          vi.spyOn(useRepository(), 'listCgm').mockRejectedValue(new Error('boom'))
        },
      })
      expect(wrapper.find('.est-value').exists()).toBe(true)
      expect(wrapper.text()).not.toContain('读取记录失败')
    })
    it('CurveChart gets the CGM points', async () => {
      const pts = cgmPts(16)
      const { wrapper } = await setup({
        beforeMount: async () => { await saveBg(NOW - 60 * MIN, 7); await useRepository().putCgm(pts) },
      })
      expect(wrapper.findComponent(CurveChart).props().cgm).toEqual(pts)
    })
  })
  describe('import sheet', () => {
    it('both buttons show in the empty state', async () => {
      const { wrapper } = await setup()
      expect(btnExact(wrapper, '导入血糖仪')!.classes()).toContain('import-btn')
      expect(btnExact(wrapper, '订正血糖')).toBeTruthy()
    })
    it('imports pasted lines, closes the sheet, toasts, switches the card to the CGM', async () => {
      const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 200 * MIN, 7) })
      await openImport(wrapper)
      expect(popup(wrapper, 'import-sheet').props('show')).toBe(true)
      await wrapper.find('.imp-text').setValue('2026-01-05 11:50 6\n2026-01-05 11:51 6.1')
      await btnExact(wrapper, '导入')!.trigger('click'); await flushPromises()
      await vi.waitFor(() => expect(ui.toast).toHaveBeenCalled())
      await flushPromises()
      expect(ui.toast).toHaveBeenCalledWith({ message: '已导入 2 条，01-05 11:50 到 01-05 11:51，其中新的 2 条', duration: 4000 })
      expect(popup(wrapper, 'import-sheet').props('show')).toBe(false)
      expect(wrapper.find('.est-from').text()).toContain('按 11:51 血糖仪的 6.1（趋势不明）推算')
      expect(await useRepository().listCgm(NOW - DAY, NOW + DAY)).toHaveLength(2)
    })
    it('nothing readable keeps the sheet open and stores nothing', async () => {
      const { wrapper } = await setup()
      await openImport(wrapper)
      await wrapper.find('.imp-text').setValue('hello')
      await btnExact(wrapper, '导入')!.trigger('click'); await flushPromises()
      expect(ui.fail).toHaveBeenCalledWith('没读到血糖。先运行快捷指令「导出血糖」，再粘贴')
      expect(popup(wrapper, 'import-sheet').props('show')).toBe(true)
      expect(await useRepository().listCgm(NOW - DAY, NOW + DAY)).toHaveLength(0)
    })
    it('all-future readings show the future message', async () => {
      const { wrapper } = await setup()
      await openImport(wrapper)
      await wrapper.find('.imp-text').setValue('2026-01-05 13:00 6')
      await btnExact(wrapper, '导入')!.trigger('click'); await flushPromises()
      expect(ui.fail).toHaveBeenCalledWith('时间都在未来，看一下手机时间或快捷指令里的日期格式')
      expect(popup(wrapper, 'import-sheet').props('show')).toBe(true)
      expect(await useRepository().listCgm(NOW - DAY, NOW + DAY)).toHaveLength(0)
    })
    it('clipboard button is hidden outside a secure context', async () => {
      const { wrapper } = await setup()
      await openImport(wrapper)
      expect(btnExact(wrapper, '从剪贴板粘贴')).toBeUndefined()
    })
    it('clipboard button fills the textarea when available', async () => {
      vi.stubGlobal('isSecureContext', true)
      vi.stubGlobal('navigator', { clipboard: { readText: vi.fn().mockResolvedValue('2026-01-05 11:50 6') } })
      const { wrapper } = await setup()
      await openImport(wrapper)
      await btnExact(wrapper, '从剪贴板粘贴')!.trigger('click'); await flushPromises()
      expect((wrapper.find('.imp-text').element as HTMLTextAreaElement).value).toBe('2026-01-05 11:50 6')
    })
    it('clipboard failure shows the fallback hint', async () => {
      vi.stubGlobal('isSecureContext', true)
      vi.stubGlobal('navigator', { clipboard: { readText: vi.fn().mockRejectedValue(new Error('denied')) } })
      const { wrapper } = await setup()
      await openImport(wrapper)
      await btnExact(wrapper, '从剪贴板粘贴')!.trigger('click'); await flushPromises()
      expect(ui.fail).toHaveBeenCalledWith('读不了剪贴板，请长按输入框粘贴')
    })
    it('clear deletes the readings after confirm', async () => {
      const { wrapper } = await setup({ beforeMount: () => useRepository().putCgm([{ time: NOW - 5 * MIN, value: 6 }]) })
      ui.confirm.mockResolvedValue('confirm')
      await openImport(wrapper)
      await wrapper.find('.imp-clear').trigger('click'); await flushPromises()
      expect(ui.confirm).toHaveBeenCalledWith({ title: '清空血糖仪数据', message: '已导入的血糖仪读数都会删掉，记的血糖不受影响。之后可以用快捷指令再导入。' })
      expect(await useRepository().listCgm(NOW - DAY, NOW + DAY)).toHaveLength(0)
      expect(ui.success).toHaveBeenCalledWith('已清空')
    })
    it('cancelling the confirm deletes nothing', async () => {
      const { wrapper } = await setup({ beforeMount: () => useRepository().putCgm([{ time: NOW - 5 * MIN, value: 6 }]) })
      ui.confirm.mockRejectedValue('cancel')
      await openImport(wrapper)
      await wrapper.find('.imp-clear').trigger('click'); await flushPromises()
      expect(await useRepository().listCgm(NOW - DAY, NOW + DAY)).toHaveLength(1)
      expect(ui.success).not.toHaveBeenCalled()
    })
    it('help lists the six shortcut steps', async () => {
      const { wrapper } = await setup()
      await openImport(wrapper)
      const items = wrapper.findAll('.import-sheet details ol li')
      expect(items).toHaveLength(6)
      expect(items[0].text()).toBe('打开「快捷指令」，点右上角「+」新建，名字叫「导出血糖」。')
    })
  })
  it('does not show the empty state or estimate before loading finishes', async () => {
    const { wrapper } = await setup({ noFlush: true })
    expect(wrapper.text()).not.toContain('最近 24 小时没有血糖')
    expect(wrapper.find('.est-value').exists()).toBe(false)
    await flushPromises()
    expect(wrapper.text()).toContain('最近 24 小时没有血糖。导入')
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
    expect(wrapper.text()).toContain('隔得越久越不准，导入血糖仪数据或订正一下')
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
    // 打针和吃饭隔 10 分钟：合成一个标记
    expect(props.markers).toEqual([{ t: NOW - 40 * MIN, text: '门冬 4 · 吃 45 克' }])
    expect(props.exercises).toEqual([{ from: NOW - 20 * MIN, to: NOW + 10 * MIN, label: '走路' }])
  })

  it('saves a manual reading with time and trend, then recomputes', async () => {
    const { wrapper } = await setup()
    await btn(wrapper, '订正血糖')!.trigger('click'); await flushPromises()
    await wrapper.find('.c-bg').setValue('6.2')
    await wrapper.find('button[aria-label="下降"]').trigger('click')
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    await vi.waitFor(() => expect(ui.success).toHaveBeenCalledWith('已订正'))
    await flushPromises()
    expect(popup(wrapper, 'correct-sheet').props('show')).toBe(false)
    const saved = await useRepository().listBg(NOW - DAY, NOW + DAY)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ time: NOW, value: 6.2, trend: 'down', source: 'manual' })
    expect(wrapper.text()).toContain('按 12:00 的 6.2 推算')
  })
  it.each([
    ['0.5', null, '血糖应在 1.1–33.3 之间'],
    ['', null, '血糖应在 1.1–33.3 之间'],
    ['6', '2026-01-05T12:10', '时间不能晚于现在'],
    ['6', '2026-01-04T11:59', '只能订正 24 小时以内的血糖'],
    ['6', '2026-01-04T12:00', '只能订正 24 小时以内的血糖'],
  ])('rejects bg %s at %s', async (bg, time, message) => {
    const { wrapper } = await setup()
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue(bg)
    if (time) await wrapper.find('.c-time').setValue(time)
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    expect(ui.fail).toHaveBeenCalledWith(message)
    expect(ui.success).not.toHaveBeenCalled()
    expect(await useRepository().listBg(NOW - 2 * DAY, NOW + DAY)).toHaveLength(0)
  })
  it('a later correction in the same minute wins over an earlier one', async () => {
    const { wrapper } = await setup()
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue('6.2')
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    await vi.waitFor(() => expect(ui.success).toHaveBeenCalledTimes(1))
    vi.setSystemTime(NOW + 10_000)
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue('3.2')
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    await vi.waitFor(() => expect(ui.success).toHaveBeenCalledTimes(2))
    await flushPromises()
    const saved = await useRepository().listBg(NOW - DAY, NOW + DAY)
    expect(saved.map(r => r.time).sort()).toEqual([NOW, NOW + 10_000])
    expect(wrapper.text()).toContain('的 3.2 推算')
  })
  it('a correction beats a trial reading saved earlier in the same minute', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW + 5_000, 7.7) })
    vi.setSystemTime(NOW + 20_000)
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue('4.0')
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    await vi.waitFor(() => expect(ui.success).toHaveBeenCalledTimes(1))
    await flushPromises()
    expect(wrapper.text()).toContain('的 4.0 推算')
  })
  it('an untouched time means now, even if the sheet stayed open past the minute', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW + 55_000, 7.7) })
    vi.setSystemTime(NOW + 50_000)
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue('4.0')
    vi.setSystemTime(NOW + 65_000)
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    await vi.waitFor(() => expect(ui.success).toHaveBeenCalledTimes(1))
    await flushPromises()
    const saved = await useRepository().listBg(NOW - DAY, NOW + DAY)
    expect(saved.find(r => r.value === 4)!.time).toBe(NOW + 65_000)
    expect(wrapper.text()).toContain('的 4.0 推算')
  })
  it('a time the user picked is stored at that minute', async () => {
    const { wrapper } = await setup()
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue('5.5')
    await wrapper.find('.c-time').setValue('2026-01-05T11:30')
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    await vi.waitFor(() => expect(ui.success).toHaveBeenCalledTimes(1))
    const saved = await useRepository().listBg(NOW - DAY, NOW + DAY)
    expect(saved.map(r => r.time)).toEqual([NOW - 30 * MIN])
  })
  it('missing coefficients → a message instead of a blank page', async () => {
    const { wrapper } = await setup({ beforeMount: () => { useProfileStore().params = undefined } })
    expect(wrapper.text()).toContain('读取设置失败')
    expect(wrapper.find('.estimate').exists()).toBe(false)
  })
  it('a double tap saves once', async () => {
    const { wrapper } = await setup()
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue('6.2')
    const save = btn(wrapper, '保存')!
    void save.trigger('click'); void save.trigger('click')
    await vi.waitFor(() => expect(ui.success).toHaveBeenCalledTimes(1))
    await flushPromises()
    expect(await useRepository().listBg(NOW - DAY, NOW + DAY)).toHaveLength(1)
  })
  it('the sheet opens empty, at the current time, flat', async () => {
    const { wrapper } = await setup()
    await openSheet(wrapper)
    expect((wrapper.find('.c-bg').element as HTMLInputElement).value).toBe('')
    expect((wrapper.find('.c-time').element as HTMLInputElement).value).toBe('2026-01-05T12:00')
    expect(wrapper.find('button[aria-label="平稳"]').attributes('aria-pressed')).toBe('true')
  })
  it('a failed save keeps the sheet open and shows the error', async () => {
    const { wrapper } = await setup()
    vi.spyOn(useRecordsStore(), 'addBg').mockRejectedValue(new Error('boom'))
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue('6.2')
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    expect(ui.fail).toHaveBeenCalledWith('boom')
    expect(popup(wrapper, 'correct-sheet').props('show')).toBe(true)
    expect(ui.success).not.toHaveBeenCalled()
  })
})

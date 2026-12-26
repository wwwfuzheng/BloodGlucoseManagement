// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { newId, setRepository, useRepository } from '../../src/data/repo'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import type { TrialRecord } from '../../src/data/schema'
import { useRecordsStore } from '../../src/stores/records'
import { useProfileStore } from '../../src/stores/profile'
import { useReviewBadge } from '../../src/stores/reviewBadge'
import { useTrialStore } from '../../src/stores/trial'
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
    global: { plugins: [pinia, Vant], stubs: { CurveChart: true, InsulinChart: true, Echarts: true } },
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
  await btn(w, '记血糖')!.trigger('click'); await flushPromises()
}

describe('CurvePage', () => {
  it('no reading in 24 h → empty-state copy, insulin chart shown', async () => {
    const { wrapper } = await setup()
    expect(wrapper.text()).toContain('最近 24 小时没有血糖。导入血糖仪数据，或点「记血糖」填一个读数，就能开始推算')
    expect(wrapper.findComponent({ name: 'InsulinChart' }).exists()).toBe(true)
  })
  it('estimate card from the latest reading', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 130 * MIN, 7.5) })
    expect(wrapper.find('.est-value').text()).toMatch(/^现在估计约 \d+\.\d$/)
    expect(wrapper.text()).toContain('按 09:50 的 7.5 推算，已过 2 小时 10 分')
    expect(wrapper.find('.est-value').classes()).not.toContain('stale')
  })
  it('早餐按早餐系数推算', async () => {
    const at = new Date(2026, 0, 5, 8, 0).getTime()
    for (const [icrBreakfast, text] of [[undefined, '现在估计约 17.0'], [9, '现在估计约 20.5']] as const) {
      const { wrapper } = await setup({ beforeMount: async () => {
        await useProfileStore().setParams({ icr: 12.5, isf: 2.5, icrBreakfast }, NOW - DAY)
        await saveBg(at, 8)
        await useRepository().saveMeal({ id: newId(), time: at, items: [], totalCarbs: 45, absorptionMin: 180 })
      } })
      expect(wrapper.find('.est-value').text()).toBe(text)
      wrapper.unmount()
    }
  })
  it('低血糖时记下的食物不按早餐系数推算', async () => {
    const at = new Date(2026, 0, 5, 8, 0).getTime()
    const { wrapper } = await setup({ beforeMount: async () => {
      await useProfileStore().setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9 }, NOW - DAY)
      await saveBg(at, 3.7)
      await useRepository().saveMeal({ id: newId(), time: at, items: [], totalCarbs: 15, absorptionMin: 120, forLow: true })
    } })
    expect(wrapper.find('.est-value').text()).toBe('现在估计约 6.7') // 按 9 算是 7.9
  })
  it('the "since" text advances with the minute timer', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 130 * MIN, 7.5) })
    vi.advanceTimersByTime(60_000); vi.setSystemTime(NOW + 60_000); await flushPromises()
    expect(wrapper.text()).toContain('已过 2 小时 11 分')
  })
  it('over 4 h → greyed with the stale hint', async () => {
    const { wrapper } = await setup({ beforeMount: () => saveBg(NOW - 300 * MIN, 7.5) })
    expect(wrapper.find('.est-value').classes()).toContain('stale')
    expect(wrapper.text()).toContain('隔得越久越不准，请重新测量并记血糖')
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
      expect(wrapper.text()).toContain('隔得越久越不准，请重新测量并记血糖')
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
      expect(btnExact(wrapper, '记血糖')).toBeTruthy()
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
    expect(wrapper.text()).toContain('隔得越久越不准，请重新测量并记血糖')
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
    expect(props.from).toBe(NOW - 180 * MIN)
    expect(props.to).toBe(NOW + 360 * MIN)
    // 打针和吃饭隔 10 分钟：合成一个标记
    expect(props.markers).toEqual([{ t: NOW - 40 * MIN, text: '门冬 4 · 吃 45 克' }])
    expect(props.exercises).toEqual([{ from: NOW - 20 * MIN, to: NOW + 10 * MIN, label: '走路' }])
  })

  it('默认只看过去 3 小时，把宽度留给预测；可以切到过去 12 小时再切回来，两张图一起变', async () => {
    const { wrapper } = await setup({
      beforeMount: async () => {
        await saveBg(NOW - 60 * MIN, 7)
        await useRepository().saveMeal({ id: newId(), time: NOW - 300 * MIN, items: [], totalCarbs: 45, absorptionMin: 120 })
      },
    })
    const bg = () => wrapper.findComponent(CurveChart).props()
    const insulin = () => wrapper.findComponent({ name: 'InsulinChart' }).props('series') as { t: number }[]
    const tab = (text: string) => btnExact(wrapper, text)!.trigger('click')
    const range = () => wrapper.find('.range')
    expect(bg()).toMatchObject({ from: NOW - 180 * MIN, to: NOW + 360 * MIN, markers: [] })
    await tab('胰岛素作用曲线')
    expect([insulin()[0]!.t, insulin().at(-1)!.t]).toEqual([NOW - 180 * MIN, NOW + 360 * MIN])
    expect(range().text()).toBe('看过去 12 小时')
    await range().trigger('click')
    expect([insulin()[0]!.t, insulin().at(-1)!.t]).toEqual([NOW - 720 * MIN, NOW + 360 * MIN])
    await tab('推算血糖')
    expect(bg()).toMatchObject({ from: NOW - 720 * MIN, to: NOW + 360 * MIN })
    expect(bg().markers).toHaveLength(1)
    expect(range().text()).toBe('只看最近 3 小时')
    await range().trigger('click')
    expect(bg().from).toBe(NOW - 180 * MIN)
  })
  it('用常规胰岛素 R 时往后看 8 小时，预测线画到右边', async () => {
    const { wrapper } = await setup({
      beforeMount: async () => {
        await useProfileStore().updateProfile({ bolusInsulinId: 'regular' })
        await saveBg(NOW - 60 * MIN, 7)
      },
    })
    const props = wrapper.findComponent(CurveChart).props()
    expect(props.to).toBe(NOW + 480 * MIN)
    expect(props.segments.at(-1)!.points.at(-1)!.t).toBe(NOW + 480 * MIN)
  })

  it('saves a manual reading with time and trend, then recomputes', async () => {
    const { wrapper } = await setup()
    await btn(wrapper, '记血糖')!.trigger('click'); await flushPromises()
    await wrapper.find('.c-bg').setValue('6.2')
    await wrapper.find('button[aria-label="下降"]').trigger('click')
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    await vi.waitFor(() => expect(ui.success).toHaveBeenCalledWith('已记血糖'))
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
    ['6', '', '请选择测量时间'],
    ['0x8', null, '血糖应在 1.1–33.3 之间'],
  ])('rejects bg %s at %s', async (bg, time, message) => {
    const { wrapper } = await setup()
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue(bg)
    if (time !== null) await wrapper.find('.c-time').setValue(time)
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
    await vi.waitFor(() => expect(wrapper.get('.correct-sheet [role="alert"]').text()).toContain('3.2 mmol/L'))
    await flushPromises()
    expect(ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('6.2') }))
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
    vi.spyOn(useRecordsStore(), 'addUniqueBg').mockRejectedValue(new Error('boom'))
    await openSheet(wrapper)
    await wrapper.find('.c-bg').setValue('6.2')
    await btn(wrapper, '保存')!.trigger('click'); await flushPromises()
    await vi.waitFor(() => expect(ui.fail).toHaveBeenCalledWith('boom'))
    expect(popup(wrapper, 'correct-sheet').props('show')).toBe(true)
    expect(ui.success).not.toHaveBeenCalled()
  })
})

it('记血糖和导入都能用文字按钮退出，退出不写入记录', async () => {
  const { wrapper: w } = await setup()
  for (const [open, cls] of [[openSheet, '.correct-sheet'], [openImport, '.import-sheet']] as const) {
    await open(w)
    const cancel = w.get(cls).findAll('button').find(b => b.text() === '取消')
    expect(cancel).toBeDefined()
    await cancel!.trigger('click')
    await flushPromises()
    expect(popup(w, cls.slice(1)).props('show')).toBe(false)
  }
  expect(await useRepository().listBg(0, NOW)).toEqual([])
  expect(await useRepository().listCgm(0, NOW)).toEqual([])
})

function trial(id: string, createdAt: number, over: Partial<TrialRecord> = {}): TrialRecord {
  return {
    id, createdAt, paramVersionId: 'old', targets: DEFAULT_TARGETS,
    form: { bg: 8, trend: 'flat', insulinId: 'aspart', units: 3, mealOffsetMin: 0, carbs: 45, absorptionMin: 180 },
    prediction: [{ t: createdAt, bg: 8 }, { t: createdAt + 180 * MIN, bg: 5 }], warnings: [],
    review: { dueAt: createdAt + 180 * MIN }, ...over,
  }
}
async function submitBg(w: Wrapper, value: string, time?: string) {
  await openSheet(w)
  await w.get('.c-bg').setValue(value)
  if (time) await w.get('.c-time').setValue(time)
  await w.get('.c-save').trigger('click')
}

describe('记血糖', () => {
  const confirm = '和计划一样，完成复盘'
  const plan = trial('plan&1', NOW - 180 * MIN)

  it('记完实测先核对原计划，点一次才完成复盘，沿用实测时间并刷新角标', async () => {
    const { wrapper: w } = await setup({ beforeMount: () => useRepository().saveTrial(plan) })
    const badge = useReviewBadge()
    await badge.loadDue(NOW)
    expect(badge.count).toBe(1)
    await submitBg(w, '6.7', '2026-01-05T11:57')
    await vi.waitFor(() => expect(btnExact(w, confirm)).toBeDefined())
    const sheet = w.get('.correct-sheet')
    for (const part of ['11:57', '6.7 mmol/L', '09:00', '门冬胰岛素 3 单位', '碳水 45 克']) {
      expect(sheet.text()).toContain(part)
    }
    expect(sheet.get('a').text()).toContain('详细复盘')
    expect(sheet.get('a').attributes('href')).toBe('#/review?trial=plan%261')
    const repo = useRepository()
    expect((await repo.getTrial(plan.id))?.review).toEqual(plan.review)
    const button = btnExact(w, confirm)!
    void button.trigger('click')
    void button.trigger('click')
    await vi.waitFor(() => expect(badge.count).toBe(0))
    expect(ui.success).toHaveBeenCalledWith('已完成复盘')
    expect(ui.fail).not.toHaveBeenCalled()
    expect(popup(w, 'correct-sheet').props('show')).toBe(false)
    const saved = await repo.listBg(0, NOW)
    expect(saved).toHaveLength(1)
    expect((await repo.getTrial(plan.id))?.review).toMatchObject({
      actualBg: 6.7, measuredAt: NOW - 3 * MIN, bgId: saved[0]!.id, interfered: false,
    })
  })

  it('有一键确认时也可跳过，只保存血糖', async () => {
    const { wrapper: w } = await setup({ beforeMount: () => useRepository().saveTrial(plan) })
    await submitBg(w, '6.7')
    await vi.waitFor(() => expect(btnExact(w, confirm)).toBeDefined())
    await btnExact(w, '以后再说')!.trigger('click')
    expect(popup(w, 'correct-sheet').props('show')).toBe(false)
    expect((await useRepository().getTrial(plan.id))?.review).toEqual(plan.review)
    expect(await useRepository().listBg(0, NOW)).toHaveLength(1)
  })

  it('测到低血糖时先提示风险，保留详细复盘入口', async () => {
    const { wrapper: w } = await setup({ beforeMount: () => useRepository().saveTrial(plan) })
    await submitBg(w, '3.4')
    await vi.waitFor(() => expect(w.find('.correct-sheet a').exists()).toBe(true))
    expect(w.get('.correct-sheet').text()).toContain('低血糖')
    expect(btnExact(w, confirm)).toBeUndefined()
    expect((await useRepository().getTrial(plan.id))?.review).toEqual(plan.review)
  })

  it.each(['没有匹配', '待办未到期', '待办已清理', '待办读取失败'])('%s时独立提醒低血糖，关闭不影响试算和已记血糖', async mode => {
    const { wrapper: w } = await setup()
    const repo = useRepository()
    if (mode === '待办未到期') await repo.saveTrial({ ...plan, review: { dueAt: NOW + MIN } })
    if (mode === '待办已清理') await repo.saveTrial({ ...plan, review: undefined })
    if (mode === '待办读取失败') vi.spyOn(repo, 'listDueReviews').mockRejectedValue(new Error('读取失败'))
    const current = useTrialStore()
    current.form.bg = 7.2
    current.bgEnteredAt = NOW - 3 * MIN
    await submitBg(w, '3.5', '2026-01-05T11:58')
    await vi.waitFor(() => expect(w.find('.correct-sheet [role="alert"]').exists()).toBe(true))
    const sheet = w.get('.correct-sheet')
    expect(popup(w, 'correct-sheet').props('show')).toBe(true)
    for (const part of ['11:58', '3.5 mmol/L', '低血糖']) expect(sheet.get('[role="alert"]').text()).toContain(part)
    expect(sheet.text()).not.toContain('复盘')
    expect(sheet.find('a').exists()).toBe(false)
    await btnExact(w, '关闭')!.trigger('click')
    expect(popup(w, 'correct-sheet').props('show')).toBe(false)
    expect(current.form.bg).toBe(7.2)
    expect(current.bgEnteredAt).toBe(NOW - 3 * MIN)
    expect((await repo.listBg(0, NOW)).map(b => b.value)).toEqual([3.5])
    expect(ui.fail).not.toHaveBeenCalled()
  })

  it('读取待办失败时也检查其他页面上调过的低血糖线', async () => {
    const { wrapper: w } = await setup()
    const repo = useRepository()
    const stored = (await repo.getProfile())!
    await repo.saveProfile({ ...stored, targets: { ...stored.targets, hypo: 4.2 } })
    vi.spyOn(repo, 'listDueReviews').mockRejectedValue(new Error('读取失败'))
    await submitBg(w, '4.1')
    await vi.waitFor(() => expect(w.get('.correct-sheet [role="alert"]').text()).toContain('低血糖'))
    expect(w.get('.correct-sheet').text()).not.toContain('复盘')
  })

  it('另一个页面上调了低血糖线，提示和确认都按较高的线核对', async () => {
    const { wrapper: w } = await setup({ beforeMount: () => useRepository().saveTrial(plan) })
    await submitBg(w, '4.1')
    await vi.waitFor(() => expect(btnExact(w, confirm)).toBeDefined())
    const repo = useRepository()
    const profile = (await repo.getProfile())!
    await repo.saveProfile({ ...profile, targets: { ...profile.targets, hypo: 4.2 } })
    await btnExact(w, confirm)!.trigger('click')
    await vi.waitFor(() => expect(w.get('.correct-sheet').text()).toContain('记录有变化'))
    await btnExact(w, '以后再说')!.trigger('click')
    await submitBg(w, '4.1')
    await vi.waitFor(() => expect(w.get('.correct-sheet').text()).toContain('低血糖'))
    expect(btnExact(w, confirm)).toBeUndefined()
    expect((await repo.getTrial(plan.id))?.review).toEqual(plan.review)
    expect(await repo.listBg(0, NOW)).toHaveLength(1)
  })

  it('核对期间多了一条读数，提示另行核对，保留原血糖和待办', async () => {
    const { wrapper: w } = await setup({ beforeMount: () => useRepository().saveTrial(plan) })
    await submitBg(w, '6.7')
    await vi.waitFor(() => expect(btnExact(w, confirm)).toBeDefined())
    await saveBg(NOW - MIN, 7.1)
    await btnExact(w, confirm)!.trigger('click')
    await vi.waitFor(() => expect(w.get('.correct-sheet').text()).toContain('记录有变化'))
    expect(btnExact(w, confirm)).toBeUndefined()
    expect(w.get('.correct-sheet a').attributes('href')).toBe('#/review')
    expect((await useRepository().getTrial(plan.id))?.review).toEqual(plan.review)
    expect(await useRepository().listBg(0, NOW)).toHaveLength(2)
  })

  it('已有的同分钟同值不重记，原时间和趋势不变。只提示 5 分钟内已到期的复盘，可直接跳过', async () => {
    const { wrapper: w } = await setup({
      beforeMount: async () => {
        const repo = useRepository()
        const measured = NOW - 2 * DAY + 20_000
        await repo.saveBg({ id: 'existing', time: measured, value: 6.4, trend: 'down', source: 'trial' })
        await repo.saveTrial(trial('a&b', measured - 175 * MIN))
        await repo.saveTrial(trial('old', measured - 185 * MIN - 1))
        await repo.saveTrial(trial('deleted', measured - 180 * MIN, { review: undefined }))
        await repo.saveTrial(trial('done', measured - 180 * MIN, { review: { dueAt: measured, actualBg: 6.1 } }))
      },
    })
    await submitBg(w, '6.4', '2026-01-03T12:00')
    await vi.waitFor(() => expect(w.findAll('.correct-sheet a')).toHaveLength(1))
    expect(w.get('.correct-sheet').text()).toContain('已记过')
    expect(w.get('.correct-sheet a').attributes('href')).toBe('#/review?trial=a%26b')
    await btnExact(w, '以后再说')!.trigger('click')
    expect(popup(w, 'correct-sheet').props('show')).toBe(false)
    expect(await useRepository().listBg(0, NOW)).toEqual([
      { id: 'existing', time: NOW - 2 * DAY + 20_000, value: 6.4, trend: 'down', source: 'trial' },
    ])
    expect((await useRepository().getTrial('a&b'))!.review!.actualBg).toBeUndefined()
    expect(w.find('.est-value').exists()).toBe(false)
  })
  it('同分钟不同数值先询问，取消后保留原读数', async () => {
    const { wrapper: w } = await setup({ beforeMount: () => saveBg(NOW, 7.7) })
    ui.confirm.mockRejectedValueOnce('cancel')
    await submitBg(w, '6.8')
    await vi.waitFor(() => expect(ui.confirm).toHaveBeenCalled())
    expect(popup(w, 'correct-sheet').props('show')).toBe(true)
    expect((await useRepository().listBg(0, NOW)).map(b => b.value)).toEqual([7.7])
  })
  it('成功记录后，查询待复盘失败也不会误报保存失败', async () => {
    const { wrapper: w } = await setup()
    vi.spyOn(useRepository(), 'listDueReviews').mockRejectedValue(new Error('读取失败'))
    await submitBg(w, '6，8')
    await vi.waitFor(() => expect(ui.success).toHaveBeenCalled())
    expect(ui.fail).not.toHaveBeenCalled()
    expect((await useRepository().listBg(0, NOW)).map(b => b.value)).toEqual([6.8])
  })
})

describe('回看原预测', () => {
  it('按本地试算日切换，近 7 天可选择每次试算，按实测时刻对照原预测，排除 CGM 和窗口外的手记', async () => {
    const { wrapper: w } = await setup({
      beforeMount: async () => {
        const repo = useRepository()
        const start = NOW - 6 * DAY - 12 * 60 * MIN
        await repo.saveTrial(trial('last', start))
        await repo.saveTrial(trial('too-old', start - 1))
        await repo.saveTrial(trial('yesterday', NOW - 13 * 60 * MIN, { review: undefined }))
        await repo.saveTrial(trial('today', NOW - 3 * 60 * MIN))
        await saveBg(NOW - 120 * MIN, 9.3)
        await repo.putCgm([{ time: NOW - 60 * MIN, value: 14.7 }])
        await saveBg(start + 30 * MIN, 7.2)
        await saveBg(start + 181 * MIN, 15.6)
      },
    })
    await btnExact(w, '回看原预测')!.trigger('click')
    await vi.waitFor(() => expect(w.find('.comparison select').exists()).toBe(true))
    const card = () => w.get('.comparison')
    expect(card().text()).toContain('09:00')
    expect(card().text()).toContain('10:00')
    expect(card().text()).toContain('约 7.0')
    expect(card().text()).toContain('9.3')
    expect(card().text()).not.toContain('14.7')
    expect(card().get('a').attributes('href')).toBe('#/review?trial=today')
    expect(w.find('.estimate').exists()).toBe(false)
    await btnExact(w, '昨天')!.trigger('click')
    expect(card().text()).toContain('23:00')
    expect(card().find('a').exists()).toBe(false)
    await btnExact(w, '近 7 天')!.trigger('click')
    expect(card().findAll('option')).toHaveLength(3)
    await card().get('select').setValue('last')
    expect(card().text()).toContain('约 7.5')
    expect(card().text()).toContain('7.2')
    expect(card().text()).not.toContain('15.6')
    await submitBg(w, '6.8', '2025-12-30T02:00')
    await vi.waitFor(() => expect(card().text()).toContain('6.8'))
    expect(card().text()).toContain('约 6.0')
    await btnExact(w, '最新推算')!.trigger('click')
    expect(w.find('.estimate').exists()).toBe(true)
    expect(w.get('.est-from').text()).toContain('14.7')
  })
  it('没有试算时说明原因，过去已完成复盘仍允许补记，空预测不编造数字', async () => {
    const { wrapper: w } = await setup({
      beforeMount: () => useRepository().saveTrial(trial('done', NOW - DAY, {
        prediction: [], review: { dueAt: NOW - DAY + 180 * MIN, actualBg: 6 },
      })),
    })
    await btnExact(w, '回看原预测')!.trigger('click')
    await vi.waitFor(() => expect(w.text()).toContain('这段时间没有试算记录'))
    await btnExact(w, '昨天')!.trigger('click')
    expect(w.get('.comparison').text()).toContain('没有保存预测曲线')
    expect(w.get('.comparison a').attributes('href')).toBe('#/review?trial=done')
  })
})

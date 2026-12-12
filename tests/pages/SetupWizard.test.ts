// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import { createAppRouter } from '../../src/router'
import SetupWizard from '../../src/pages/SetupWizard.vue'
import { freshRepo } from '../helpers'

const ui = vi.hoisted(() => ({ confirm: vi.fn(), fail: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()), showConfirmDialog: ui.confirm, showFailToast: ui.fail,
}))

function setup() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createAppRouter()
  const wrapper = mount(SetupWizard, { global: { plugins: [pinia, router, Vant] } })
  return { wrapper, router }
}
const btn = (w: ReturnType<typeof setup>['wrapper'], text: string) =>
  w.findAll('button').find(b => b.text().includes(text))

beforeEach(() => {
  setRepository(freshRepo())
  vi.unstubAllGlobals()
  ui.confirm.mockReset(); ui.fail.mockReset()
  ui.confirm.mockResolvedValue('confirm')
})
const settle = () => new Promise(r => setTimeout(r, 20)).then(() => flushPromises())

describe('SetupWizard', () => {
  it('next is disabled until the disclaimer is accepted', async () => {
    const { wrapper } = setup()
    expect(wrapper.text()).toContain('本应用是个人参考工具，不是医疗器械')
    expect(btn(wrapper, '下一步')!.attributes('disabled')).toBeDefined()
    await wrapper.find('.van-checkbox').trigger('click')
    expect(btn(wrapper, '下一步')!.attributes('disabled')).toBeUndefined()
  })

  it('walks all steps and completes setup', async () => {
    const { wrapper, router } = setup()
    await wrapper.find('.van-checkbox').trigger('click')
    await btn(wrapper, '下一步')!.trigger('click') // -> step 2
    expect(wrapper.text()).toContain('门冬胰岛素（诺和锐）')
    expect(wrapper.text()).toContain('超速效门冬胰岛素')
    await btn(wrapper, '下一步')!.trigger('click') // -> step 3
    const inputs = wrapper.findAll('input')
    // basal time, basal units, breakfast, lunch, dinner, weight
    await inputs[1]!.setValue('20')
    await inputs[2]!.setValue('6')
    await inputs[3]!.setValue('6')
    await inputs[4]!.setValue('8')
    await btn(wrapper, '下一步')!.trigger('click') // -> step 4
    expect(wrapper.text()).toContain('12.5')
    expect(wrapper.text()).toContain('2.5')
    await btn(wrapper, '下一步')!.trigger('click') // -> step 5
    expect(wrapper.text()).toContain('5.0')
    await btn(wrapper, '完成')!.trigger('click')
    // /trial is a lazily imported page; under full-suite load its first transform can exceed the 1 s default
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/trial'), { timeout: 5000 })
    const profile = await useRepository().getProfile()
    expect(profile).toMatchObject({ bolusInsulinId: 'aspart', penStep: 1 })
    expect(profile!.basalHabit).toMatchObject({ insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 })
    expect(router.currentRoute.value.path).toBe('/trial')
  })
})

describe('SetupWizard rulings', () => {
  async function toHabits() {
    const ctx = setup()
    await ctx.wrapper.find('.van-checkbox').trigger('click')
    await btn(ctx.wrapper, '下一步')!.trigger('click')
    await btn(ctx.wrapper, '下一步')!.trigger('click')
    return ctx
  }
  it('basal units of 0 blocks step 3', async () => {
    const { wrapper } = await toHabits()
    const inputs = wrapper.findAll('input')
    await inputs[1]!.setValue('0')
    await inputs[2]!.setValue('6')
    expect(btn(wrapper, '下一步')!.attributes('disabled')).toBeDefined()
    await inputs[1]!.setValue('10')
    expect(btn(wrapper, '下一步')!.attributes('disabled')).toBeUndefined()
  })
  it('step 5 states the default targets', async () => {
    const { wrapper } = await toHabits()
    const inputs = wrapper.findAll('input')
    await inputs[1]!.setValue('20'); await inputs[2]!.setValue('6')
    await btn(wrapper, '下一步')!.trigger('click')
    await btn(wrapper, '下一步')!.trigger('click')
    expect(wrapper.text()).toContain('目标血糖 6.5，餐后理想区间 5.5–7.8')
  })
})

describe('SetupWizard FR-I5 coefficient bounds', () => {
  async function toCoefficients() {
    const ctx = setup()
    await ctx.wrapper.find('.van-checkbox').trigger('click')
    await btn(ctx.wrapper, '下一步')!.trigger('click')
    await btn(ctx.wrapper, '下一步')!.trigger('click')
    const inputs = ctx.wrapper.findAll('input')
    await inputs[1]!.setValue('20'); await inputs[2]!.setValue('6'); await inputs[3]!.setValue('6'); await inputs[4]!.setValue('8')
    await btn(ctx.wrapper, '下一步')!.trigger('click') // estimate ICR 12.5 / ISF 2.5
    await settle()
    const [icr, isf] = ctx.wrapper.findAll('input').slice(-2)
    return { ...ctx, icr: icr!, isf: isf! }
  }
  const onStep4 = (w: ReturnType<typeof setup>['wrapper']) => w.text().includes('估算的系数')

  it('out-of-range ICR/ISF is refused with the field and range', async () => {
    const { wrapper, icr, isf } = await toCoefficients()
    await icr.setValue('60')
    await btn(wrapper, '下一步')!.trigger('click'); await settle()
    expect(ui.fail).toHaveBeenLastCalledWith('ICR 应在 2–50 之间')
    expect(onStep4(wrapper)).toBe(true)
    await icr.setValue('12.5'); await isf.setValue('0.3')
    await btn(wrapper, '下一步')!.trigger('click'); await settle()
    expect(ui.fail).toHaveBeenLastCalledWith('ISF 应在 0.5–10 之间')
    expect(onStep4(wrapper)).toBe(true)
  })

  it('more than 2x away from the estimate asks; cancel stays, confirm continues', async () => {
    const { wrapper, isf } = await toCoefficients()
    await isf.setValue('1')
    ui.confirm.mockRejectedValueOnce('cancel')
    await btn(wrapper, '下一步')!.trigger('click'); await settle()
    expect(ui.confirm).toHaveBeenLastCalledWith({ message: '敏感系数 与按习惯估算的 2.5 相差较大，确定吗？' })
    expect(JSON.stringify(ui.confirm.mock.calls)).not.toMatch(/ICR|ISF/)
    expect(onStep4(wrapper)).toBe(true)
    await btn(wrapper, '下一步')!.trigger('click'); await settle()
    expect(onStep4(wrapper)).toBe(false)
    expect(wrapper.text()).toContain('目标值')
  })

  it('the unchanged estimate continues without questions', async () => {
    const { wrapper } = await toCoefficients()
    await btn(wrapper, '下一步')!.trigger('click'); await settle()
    expect(ui.confirm).not.toHaveBeenCalled()
    expect(onStep4(wrapper)).toBe(false)
  })
})

describe('SetupWizard FR-I6 iOS install guide', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
  function stub(opts: { ua: string; standalone?: boolean; displayStandalone?: boolean }) {
    vi.stubGlobal('navigator', { userAgent: opts.ua, standalone: opts.standalone ?? false, platform: 'iPhone', maxTouchPoints: 5 })
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('standalone') && !!opts.displayStandalone }))
  }

  it('iOS Safari: guide first, then the disclaimer after 继续在浏览器里使用', async () => {
    stub({ ua: IPHONE })
    const { wrapper } = setup()
    expect(wrapper.text()).toContain('先添加到主屏幕，再从主屏幕打开完成设置')
    expect(wrapper.text()).toContain('添加到主屏幕')
    expect(wrapper.text()).not.toContain('本应用是个人参考工具')
    await btn(wrapper, '继续在浏览器里使用')!.trigger('click')
    expect(wrapper.text()).toContain('本应用是个人参考工具，不是医疗器械')
    expect(wrapper.text()).not.toContain('先添加到主屏幕，再从主屏幕打开完成设置')
  })

  it('no guide when opened from the home screen or on other platforms', () => {
    stub({ ua: IPHONE, standalone: true })
    expect(setup().wrapper.text()).not.toContain('先添加到主屏幕')
    stub({ ua: IPHONE, displayStandalone: true })
    expect(setup().wrapper.text()).not.toContain('先添加到主屏幕')
    stub({ ua: 'Mozilla/5.0 (Linux; Android 14) Chrome/126 Mobile Safari/537.36' })
    expect(setup().wrapper.text()).toContain('本应用是个人参考工具')
  })

  it('iPadOS (desktop-class UA with touch) counts as iOS', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    expect(setup().wrapper.text()).toContain('先添加到主屏幕，再从主屏幕打开完成设置')
  })

  it('an Android UA on a Mac-backed touch emulator is not iOS', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/156 Mobile Safari/537.36', platform: 'MacIntel', maxTouchPoints: 5 })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    expect(setup().wrapper.text()).not.toContain('先添加到主屏幕')
  })
})

describe('SetupWizard copy polish', () => {
  async function toStep(n: number) {
    const ctx = setup()
    await ctx.wrapper.find('.van-checkbox').trigger('click')
    await btn(ctx.wrapper, '下一步')!.trigger('click')
    await btn(ctx.wrapper, '下一步')!.trigger('click')
    if (n >= 4) {
      const inputs = ctx.wrapper.findAll('input')
      await inputs[1]!.setValue('20'); await inputs[2]!.setValue('6')
      await btn(ctx.wrapper, '下一步')!.trigger('click')
    }
    if (n >= 5) await btn(ctx.wrapper, '下一步')!.trigger('click')
    return ctx
  }
  it('shows the app name and purpose', () => {
    const { wrapper } = setup()
    expect(wrapper.text()).toContain('血糖试算')
    expect(wrapper.text()).toContain('打针前先算一算：预测未来几小时的血糖，告诉你吃多少、打多少')
  })
  it('step 3 helper texts', async () => {
    const { wrapper } = await toStep(3)
    const t = wrapper.text()
    expect(t).toContain('每天几点打长效，比如 08:00')
    expect(t).toContain('每次打几个单位')
    expect(t).toContain('平时这一餐大概打几个单位，不打填 0')
    expect(t).toContain('只在上面都填 0 时用来估算')
  })
  it('step 4 uses plain-language labels', async () => {
    const { wrapper } = await toStep(4)
    expect(wrapper.text()).toContain('碳水系数：1 单位胰岛素抵多少克碳水')
    expect(wrapper.text()).toContain('敏感系数：1 单位胰岛素降多少 mmol/L')
  })
  it('step 5 single calibration paragraph', async () => {
    const { wrapper } = await toStep(5)
    const t = wrapper.text()
    expect(t).toContain('目标血糖 6.5，餐后理想区间 5.5–7.8；低于 5.0 会提醒你先处理低血糖。刚开始的校准期里目标会整体高一点、更保守，积累 10 次有效复盘后可以在设置里关闭。')
    expect(t.split('校准期').length - 1).toBe(1)
  })
})

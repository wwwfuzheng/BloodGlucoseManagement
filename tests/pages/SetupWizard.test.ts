// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import { createAppRouter } from '../../src/router'
import SetupWizard from '../../src/pages/SetupWizard.vue'
import { buildBackup } from '../../src/data/backup'
import { DISCLAIMER } from '../../src/copy'
import { useProfileStore } from '../../src/stores/profile'
import { freshRepo, saveDawnVersion, DAWN } from '../helpers'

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
    expect(wrapper.get('.notice').text()).toBe(DISCLAIMER)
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
    expect(wrapper.text()).toContain('目标血糖 8.0，餐后理想区间 7.0–9.0')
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
    expect(wrapper.text()).toContain('未来几小时的血糖变化')
  })
  it('step 3 helper texts', async () => {
    const { wrapper } = await toStep(3)
    const t = wrapper.text()
    expect(t).toContain('每天几点打长效，比如 08:00')
    expect(t).toContain('每次打几个单位')
    expect(t).toContain('平时这一餐大概打几个单位，不打填 0')
    expect(t).toContain('体重用公斤填写，不清楚可以留空')
  })
  it('step 4 uses plain-language labels', async () => {
    const { wrapper } = await toStep(4)
    expect(wrapper.text()).toContain('碳水系数：1 单位胰岛素抵多少克碳水')
    expect(wrapper.text()).toContain('敏感系数：1 单位胰岛素降多少 mmol/L')
  })
  it('核对页分别说明偏低和低血糖的判定，校准期说明只出现一次', async () => {
    const { wrapper } = await toStep(5)
    const t = wrapper.text()
    expect(t).toContain('安全下限 5.0')
    expect(t).toContain('低于低血糖线 3.9 时会暂停试算')
    expect(t).toContain('10 次有效复盘')
    expect(t.split('校准期').length - 1).toBe(1)
  })
})

describe('首次设置的操作指引', () => {
  it('说明如何继续，选药时提醒核对药盒，返回仍保留勾选', async () => {
    const { wrapper: w } = setup()
    expect(w.text()).toContain('第 1 步，共 5 步')
    expect(w.text()).toContain('请先勾选')
    await w.find('.van-checkbox').trigger('click')
    expect(w.text()).not.toContain('请先勾选')
    await btn(w, '下一步')!.trigger('click')
    expect(w.text()).toContain('第 2 步，共 5 步')
    expect(w.text()).toContain('药盒')
    await btn(w, '上一步')!.trigger('click')
    expect(btn(w, '下一步')!.attributes('disabled')).toBeUndefined()
  })
  it('最后一步核对实际填写的药品、长效时间、单位和三餐，可返回修正', async () => {
    const { wrapper: w } = setup()
    await w.find('.van-checkbox').trigger('click')
    await btn(w, '下一步')!.trigger('click')
    await w.findAll('.van-radio')[1]!.trigger('click')
    await btn(w, '下一步')!.trigger('click')
    const inputs = w.findAll('input')
    await inputs[0]!.setValue('09:30')
    await inputs[1]!.setValue('18')
    await inputs[2]!.setValue('8')
    await inputs[3]!.setValue('7')
    await inputs[4]!.setValue('6')
    await btn(w, '下一步')!.trigger('click')
    await btn(w, '下一步')!.trigger('click')
    expect(w.text()).toContain('赖脯胰岛素（优泌乐）')
    expect(w.text()).toContain('09:30 打 18 单位')
    expect(w.text()).toContain('早 8、午 7、晚 6 单位')
    expect(await useRepository().getProfile()).toBeUndefined()
    await btn(w, '上一步')!.trigger('click')
    expect(w.text()).toContain('估算的系数')
  })
})

describe('重新设置时的早餐系数和早上会升', () => {
  const line = '早餐碳水系数会清空，需要时再到复盘里看推荐'
  const dawnLine = '「早上会升」会停用，需要时到专项校准重新测。'
  async function toLastStep(icrBreakfast?: number, dawn = false) {
    setActivePinia(createPinia())
    const store = useProfileStore()
    await store.completeSetup({
      bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
      bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
    }, 1000)
    if (icrBreakfast !== undefined) await store.setParams({ icr: 12.5, isf: 2.5, icrBreakfast }, 2000)
    if (dawn) { await saveDawnVersion(useRepository(), DAWN, 2000); await store.load() }
    const pinia = getActivePinia()!
    const w = mount(SetupWizard, { global: { plugins: [pinia, createAppRouter(), Vant] } })
    await settle()
    await w.find('.van-checkbox').trigger('click')
    for (let i = 0; i < 2; i++) await btn(w, '下一步')!.trigger('click')
    const inputs = w.findAll('input')
    await inputs[1]!.setValue('20'); await inputs[2]!.setValue('6'); await inputs[3]!.setValue('6'); await inputs[4]!.setValue('8')
    for (let i = 0; i < 2; i++) { await btn(w, '下一步')!.trigger('click'); await settle() }
    expect(w.text()).toContain('最后核对一次')
    return w
  }
  it('现在设了早餐系数时，最后一步写明会清空', async () => {
    expect((await toLastStep(9)).text()).toContain(line)
  })
  it('没设时不写', async () => {
    const text = (await toLastStep()).text()
    expect(text).not.toContain(line)
    expect(text).not.toContain('早上会升')
  })
  it('现在启用了早上会升时，最后一步写明会停用，完成后确实停用', async () => {
    const w = await toLastStep(undefined, true)
    expect(w.findAll('.warn').map(p => p.text())).toEqual([dawnLine])
    await btn(w, '完成')!.trigger('click')
    const store = useProfileStore()
    await vi.waitFor(() => expect(store.params!.source).toBe('estimated'), { timeout: 5000 })
    expect(store.params!.dawn).toBeUndefined()
  })
})

describe('换手机和全部清空后恢复', () => {
  async function sourceFile() {
    setActivePinia(createPinia())
    const now = new Date(2026, 1, 13, 9, 30).getTime()
    await useProfileStore().completeSetup({
      bolusInsulinId: 'lispro', basalHabit: { insulinId: 'glargineU300', times: ['09:30'], unitsPerDose: 18 },
      bolusHabit: { breakfast: 5, lunch: 8, dinner: 7 }, penStep: 1,
    }, now)
    await useRepository().saveBg({ id: 'old', source: 'manual', value: 7.8, time: now })
    const file = await buildBackup(useRepository(), now)
    setRepository(freshRepo())
    return file
  }
  async function choose(w: ReturnType<typeof setup>['wrapper'], content: unknown) {
    const file = w.get('input[type=file]')
    Object.defineProperty(file.element, 'files', { value: [new File([JSON.stringify(content)], '备份.json')], configurable: true })
    await file.trigger('change')
    await settle()
  }
  it('勾选声明后才可选文件，确认前不写入，确认后可直接试算', async () => {
    const file = await sourceFile()
    const { wrapper: w, router } = setup()
    expect(btn(w, '从备份恢复')?.attributes('disabled')).toBeDefined()
    await w.get('.van-checkbox').trigger('click')
    await choose(w, file)
    expect(w.text()).toContain('2026-02-13')
    expect(await useRepository().getProfile()).toBeUndefined()
    await btn(w, '确认恢复')!.trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/trial'), { timeout: 5000 })
    expect(useProfileStore().profile?.bolusInsulinId).toBe('lispro')
    expect(await useRepository().listBg(0, Infinity)).toMatchObject([{ value: 7.8 }])
  })
  it('不能用缺少个人设置的文件跳过设置，取消恢复也不会改数据', async () => {
    const file = await sourceFile()
    const { wrapper: w } = setup()
    await w.get('.van-checkbox').trigger('click')
    await choose(w, { ...file, data: { ...file.data, profile: undefined } })
    expect(w.text()).toContain('没有个人设置')
    await choose(w, file)
    await btn(w, '取消恢复')!.trigger('click')
    expect(await useRepository().getProfile()).toBeUndefined()
    expect(await useRepository().listBg(0, Infinity)).toEqual([])
  })

  it('恢复已写入但重新读取失败时只能重试，不会引导重新设置覆盖备份', async () => {
    const file = await sourceFile()
    const { wrapper: w, router } = setup()
    await w.get('.van-checkbox').trigger('click')
    await choose(w, file)
    vi.spyOn(useRepository(), 'listCustomFoods').mockRejectedValueOnce(new Error('读取失败'))
    await btn(w, '确认恢复')!.trigger('click')
    // 机器忙时 20 毫秒不一定够写完再读
    await vi.waitFor(() => expect(btn(w, '重新读取')).toBeDefined(), { timeout: 5000 })
    expect(btn(w, '下一步')).toBeUndefined()
    await btn(w, '重新读取')!.trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/trial'), { timeout: 5000 })
    expect(useProfileStore().profile?.bolusInsulinId).toBe('lispro')
  })
})

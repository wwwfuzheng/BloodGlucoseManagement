// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import Vant from 'vant'
import { DexieRepository, setRepository, useRepository } from '../../src/data/repo'
import type { TrialRecord } from '../../src/data/schema'
import { DEFAULT_TARGETS } from '../../src/engine/params'
import { useProfileStore } from '../../src/stores/profile'
import { useRecordsStore } from '../../src/stores/records'
import App from '../../src/App.vue'
import ReviewPage from '../../src/pages/ReviewPage.vue'
import { DAWN, freshRepo, saveDawnVersion, saveReviewedMeal } from '../helpers'

const dialog = vi.hoisted(() => ({ show: vi.fn(), fail: vi.fn(), success: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()),
  showConfirmDialog: dialog.show, showFailToast: dialog.fail, showSuccessToast: dialog.success,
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
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/review', component: ReviewPage }] })
  await router.push('/review')
  const w = mount(App, { global: { plugins: [pinia, router, Vant], stubs: { ReviewChart: true } } })
  await settle()
  return { w, profile }
}
const settle = () => new Promise(r => setTimeout(r, 40)).then(() => flushPromises())
const btn = (w: ReturnType<typeof mount>, text: string) => w.findAll('button').find(b => b.text().trim() === text)
const filled = (id: string, actualBg: number, interfered = false): TrialRecord =>
  trial(id, { review: { dueAt: DUE, actualBg, interfered, filledAt: NOW - 1000 } })

beforeEach(() => { dialog.show.mockReset(); dialog.fail.mockReset(); dialog.success.mockReset(); dialog.show.mockResolvedValue('confirm') })
enableAutoUnmount(afterEach)
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('ReviewPage', () => {
  const badge = '.van-tabbar-item .van-badge'
  const midnight = new Date(2026, 0, 5).getTime()
  const at = (id: string, dueAt: number) => trial(id, { createdAt: dueAt - 3 * 3600000, review: { dueAt } })
  const click = async (w: ReturnType<typeof mount>, text: string) => {
    const button = btn(w, text)
    expect(button, text).toBeDefined()
    await button!.trigger('click')
    await settle()
  }

  it('按到期时间倒序分批展示，可展开较早的待办且保留输入', async () => {
    const { w } = await setup(Array.from({ length: 7 }, (_, i) => at(String(i), NOW - i * 3600000)))
    expect(w.text()).toContain('待复盘 7 条')
    expect(w.findAll('.review-card')).toHaveLength(5)
    expect(w.find('.review-card').text()).toContain('2026-01-05 15:00')
    await w.find('.f-actual').setValue('7.4')
    await click(w, '显示更多')
    expect(w.findAll('.review-card')).toHaveLength(7)
    expect((w.find('.f-actual').element as HTMLInputElement).value).toBe('7.4')
    expect(btn(w, '显示更多')).toBeUndefined()
  })

  it('单条删除先确认核对时刻，取消保留草稿，确认后同步底部角标', async () => {
    const { w } = await setup([at('today', midnight), at('earlier', midnight - 60000)])
    expect(w.get(badge).text()).toBe('2')
    await w.find('.f-actual').setValue('6.8')
    dialog.show.mockRejectedValueOnce('cancel')
    await click(w, '删除这条')
    expect(dialog.show.mock.calls[0]![0].message).toContain('2026-01-05 00:00')
    expect((w.find('.f-actual').element as HTMLInputElement).value).toBe('6.8')
    expect((await useRepository().listDueReviews(NOW))).toHaveLength(2)
    await click(w, '删除这条')
    expect(w.get(badge).text()).toBe('1')
    expect(w.find('.review-card').text()).toContain('2026-01-04 23:59')
    expect((await useRepository().getTrial('today'))!).not.toHaveProperty('review')
  })

  it('清理今天以前按本地到期日，清理全部覆盖未展开的待办，均不删已填与未到期项', async () => {
    const old = Array.from({ length: 6 }, (_, i) => at('old' + i, midnight - 1 - 60000 * i))
    const today = Array.from({ length: 7 }, (_, i) => at('today' + i, midnight + 60000 * i))
    const { w } = await setup([...old, ...today, filled('filled', 6.8), at('future', NOW + 1)])
    dialog.show.mockRejectedValueOnce('cancel')
    await click(w, '清理今天以前')
    expect(w.get(badge).text()).toBe('13')
    expect(dialog.show.mock.calls[0]![0].message).toContain('6 条')
    await click(w, '清理今天以前')
    expect(w.get(badge).text()).toBe('7')
    expect((await useRepository().getTrial('today0'))!.review).toEqual({ dueAt: midnight })
    expect((await useRepository().getTrial('old0'))!).not.toHaveProperty('review')
    await click(w, '清理全部待复盘')
    expect(dialog.show.mock.calls.at(-1)![0].message).toContain('7 条')
    expect(w.find(badge).exists()).toBe(false)
    expect(w.text()).toContain('还没有待复盘的试算')
    expect(w.text()).toContain('已复盘 1 次，有效 1 次')
    expect((await useRepository().listDueReviews(NOW + 1)).map(t => t.id)).toEqual(['future'])
    expect((await useRepository().listTrials())).toHaveLength(15)
  })

  it('删除待复盘的确认框开着时按手机的返回键，算取消，按钮还能再点', async () => {
    const { w } = await setup([at('old', midnight - 1), at('today', midnight)])
    let confirm!: () => void
    dialog.show.mockReturnValueOnce(new Promise(resolve => { confirm = () => resolve('confirm') })) // Vant 被返回键关掉时不会有结果
    await btn(w, '清理全部待复盘')!.trigger('click')
    expect(btn(w, '清理全部待复盘')!.attributes('disabled')).toBeDefined()
    window.dispatchEvent(new PopStateEvent('popstate'))
    await vi.waitFor(() => expect(btn(w, '清理全部待复盘')!.attributes('disabled')).toBeUndefined())
    confirm()
    await settle()
    expect(w.get(badge).text()).toBe('2')
    expect(await useRepository().listDueReviews(NOW)).toHaveLength(2)
    await click(w, '清理全部待复盘')
    expect(await useRepository().listDueReviews(NOW)).toHaveLength(0)
  })

  it('隔天回到前台时更新核对日期和待办，保留未变化的草稿', async () => {
    const tomorrow = new Date(2026, 0, 6).getTime()
    const { w } = await setup([trial('t'), at('next', tomorrow)])
    await w.find('.f-actual').setValue('7.1')
    expect(w.get(badge).text()).toBe('1')
    vi.setSystemTime(tomorrow + 60000)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(w.get(badge).text()).toBe('2')
    expect((w.findAll('.f-actual')[1]!.element as HTMLInputElement).value).toBe('7.1')
    await click(w, '清理今天以前')
    expect(w.get(badge).text()).toBe('1')
    expect((await useRepository().getTrial('next'))!.review).toEqual({ dueAt: tomorrow })
    expect((await useRepository().getTrial('t'))!).not.toHaveProperty('review')
  })

  it('待办被清理后，重新导入同一试算不会带回之前的复盘草稿', async () => {
    const { w } = await setup([trial('t')])
    await w.find('.f-actual').setValue('7.1')
    await w.find('.f-interfered').setValue(true)
    await click(w, '删除这条')
    expect(w.find('.review-card').exists()).toBe(false)
    await useRepository().saveTrial(trial('t'))
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect((w.get('.f-actual').element as HTMLInputElement).value).toBe('')
    expect((w.get('.f-interfered').element as HTMLInputElement).checked).toBe(false)
  })

  it.each(['removed', 'filled', 'rescheduled', 'cleared'])('旧输入不能改写变化后的复盘或额外写血糖，%s', async change => {
    const { w } = await setup([trial('t')])
    await w.find('.f-actual').setValue('7.4')
    const repo = useRepository()
    if (change === 'removed') await repo.saveTrial(trial('t', { review: undefined }))
    if (change === 'filled') await repo.saveTrial(filled('t', 9.1))
    if (change === 'rescheduled') await repo.saveTrial(at('t', DUE + 60000))
    if (change === 'cleared') await repo.clearLocalData('records')
    const before = await repo.getTrial('t')
    await click(w, '保存')
    expect(await repo.getTrial('t')).toEqual(before)
    expect(await repo.listBg(0, Infinity)).toEqual([])
    expect(dialog.fail).toHaveBeenCalled()
    if (change === 'rescheduled') expect((w.find('.f-actual').element as HTMLInputElement).value).toBe('')
    else expect(w.find(badge).exists()).toBe(false)
  })

  it('读取失败不冒充空列表，可重试，删除失败不移除待办', async () => {
    vi.spyOn(DexieRepository.prototype, 'listTrials').mockRejectedValueOnce(new Error('读取失败'))
    const { w } = await setup([trial('t')])
    expect(w.text()).not.toContain('还没有待复盘的试算')
    await click(w, '重试')
    expect(w.get(badge).text()).toBe('1')
    vi.spyOn(useRepository(), 'deleteDueReviews').mockRejectedValueOnce(new Error('删除失败'))
    await click(w, '删除这条')
    expect(dialog.fail).toHaveBeenCalled()
    expect(w.get(badge).text()).toBe('1')
    expect(w.findAll('.review-card')).toHaveLength(1)
    await click(w, '删除这条')
    expect(w.find(badge).exists()).toBe(false)
  })

  it('复用已有血糖，确认才结束，不重复写入或抹掉时间', async () => {
    const { w } = await setup([trial('t')])
    const value = { id: 'b', time: DUE-2*60000, value: 8.8, source: 'manual' as const }
    const repo = useRepository()
    await repo.saveBg(value)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(w.text()).toContain('11:58')
    expect(w.text()).toContain('8.8')
    expect(await repo.listDueReviews(NOW)).toHaveLength(1)
    await click(w, '用这条完成复盘')
    expect(await repo.listBg(0, Infinity)).toEqual([value])
    expect((await repo.getTrial('t'))!.review).toMatchObject({ actualBg: 8.8, measuredAt: value.time, bgId:'b' })
    expect(w.find('.review-card').exists()).toBe(false)
    expect(w.text()).toContain('已复盘 1 次，有效 1 次')
  })

  it('只补其他时点，保留待办，之后可看已完成的核对和其他实测', async () => {
    const { w } = await setup([trial('t')])
    await w.get('.extra-reading').setValue('9.3')
    await click(w, '保存')
    expect(await useRepository().listDueReviews(NOW)).toHaveLength(1)
    expect(await useRepository().listBg(0, Infinity)).toHaveLength(1)
    await w.get('.f-actual').setValue('7')
    await w.get('.f-interfered').setValue(true)
    await w.get('.change-kind').setValue('meal')
    await click(w, '保存')
    expect((await useRepository().getTrial('t'))!.review).toMatchObject({ change:'meal', interfered:true })
    expect(w.get('.completed').text()).toContain('实际饮食有变化')
    expect(w.get('.completed').text()).toContain('9.3')
  })

  it('完成复盘再补记时不重复提交主点，新增的低血糖进入风险提示', async () => {
    const { w } = await setup([trial('t')])
    await w.get('.f-actual').setValue('7.4')
    await click(w, '保存')
    const original = (await useRepository().getTrial('t'))!.review
    await w.get('.completed .extra-reading').setValue('3.2')
    await click(w, '保存补记')
    expect(dialog.fail).not.toHaveBeenCalled()
    expect((await useRepository().getTrial('t'))!.review).toEqual(original)
    expect((await useRepository().listBg(0, NOW)).map(b => b.value)).toEqual([3.2, 7.4])
    expect(w.get('.completed').text()).toContain('低血糖')
  })

  it('日常复盘和我的系数分开显示，历史版本不计入当前误差', async () => {
    const { w } = await setup([filled('t', 7.2)])
    await click(w, '我的系数')
    expect(w.find('.insights').exists()).toBe(true)
    expect(w.find('.stats').exists()).toBe(false)
    expect(w.find('a[href="#/calibrate"]').exists()).toBe(true)
    await click(w, '每日复盘')
    expect(w.find('.stats').exists()).toBe(true)
  })

  it('启用了早上会升时，现在用的系数里写它的意思，没有早餐系数', async () => {
    const { w, profile } = await setup([filled('t', 7.2)])
    await saveDawnVersion(useRepository(), DAWN, NOW)
    await profile.load()
    await w.findAll('button').find(b => b.text().includes('我的系数'))!.trigger('click')
    await vi.waitFor(() => expect(w.find('.param-meaning').exists()).toBe(true), { timeout: 5000 })
    expect(w.findAll('.param-meaning h3').map(h => h.text())).toEqual(['碳水系数', '早上会升', '敏感系数'])
    expect(w.get('.param-meaning').text()).toContain('8:00–12:00 不吃不打也会升约 3.7，预测会自动算上。')
  })

  it('我的系数先写现在的系数和意思，统计在后；有低血糖时提醒排在最前', async () => {
    const { w, profile } = await setup([filled('t', 7.2)])
    await profile.setParams({ icr: 10, isf: 2.5 }, NOW)
    await click(w, '我的系数')
    const text = () => w.get('.review-page').text()
    const order = (...parts: string[]) => parts.map(p => { expect(text(), p).toContain(p); return text().indexOf(p) })
    const ascending = (xs: number[]) => expect(xs).toEqual([...xs].sort((a, b) => a - b))
    expect(w.get('.param-meaning').text()).toContain('1 单位短效大约能抵 10 克碳水')
    expect(w.get('.param-meaning').text()).toContain('1 单位短效大约让血糖降 2.5')
    expect(w.get('.param-meaning').text()).toContain('打多少请到试算页算')
    ascending(order('现在用的系数', '碳水系数', '敏感系数', '原来的预测准吗？'))
    expect(text()).toContain('复盘不会自动改系数。早餐系数可以按下面的建议订正，其他系数在设置里改。改之前都请先和医生核对。')
    expect(w.findAll('.param-meaning')).toHaveLength(1)
    await useRepository().saveBg({ id: 'low', time: DUE, value: 3.3, source: 'manual' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    ascending(order('近 14 天出现过低血糖', '现在用的系数', '原来的预测准吗？'))
  })

  it('操作说明写明早餐系数和早上会升可以按建议改，改哪个系数都先和医生核对', async () => {
    const { w } = await setup([])
    await click(w, '怎么用')
    expect(w.get('.page-guide').text()).toContain('复盘不会自动改系数。早餐系数，或启用后的「早上会升」，可以在「我的系数」里按建议改。「早上会升」只会改小或停用，其他系数在设置里改。改之前都请先和医生核对。')
    expect(w.get('.page-guide').text()).toContain('接着是各个系数的意思')
  })

  it('两个日常入口之外，页头常驻专项校准，未到期时明确下次核对时间', async () => {
    const { w } = await setup([at('next', NOW + 2 * 3600000), at('first', NOW + 3600000)])
    expect(w.get('.review-page nav').text()).toBe('每日复盘我的系数')
    expect(w.get('.next-review').text()).toContain('今天 16:00')
    expect(w.get('.next-review').text()).toContain('不用')
    expect(w.find('.review-card').exists()).toBe(false)
    expect(w.get('.page-header a[href="#/calibrate"]').text()).toBe('专项校准')
    await click(w, '我的系数')
    expect(w.get('.page-header a[href="#/calibrate"]').text()).toBe('专项校准')
    await click(w, '每日复盘')
    vi.setSystemTime(NOW + 3600000)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(w.get('.review-card').text()).toContain('16:00')
    expect(w.get('.next-review').text()).toContain('17:00')
  })

  it('自动把有唯一可用实测的待办放到前面，不自动保存', async () => {
    const { w } = await setup([trial('t'), at('later', NOW)])
    await useRepository().saveBg({ id:'ready', time:DUE - 60000, value:7, source:'manual' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(w.get('.queue').text()).toContain('1 条已有实测')
    expect(w.get('.review-card').text()).toContain('用这条完成复盘')
    await click(w, '我的系数')
    expect(w.get('.insights').text()).toContain('去核对已记的血糖')
    expect((await useRepository().getTrial('t'))!.review).toEqual({ dueAt:DUE })
  })

  it('已用于另一条复盘的实测不再预选，可以另填或只补记其他时点', async () => {
    const { w } = await setup([trial('a'), trial('b')])
    await useRepository().saveBg({id:'reading', time:DUE-60000, source:'manual', value:7.3})
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    await click(w, '用这条完成复盘')
    const remaining = w.get('.review-card')
    expect(remaining.text()).toContain('已用于另一条复盘')
    expect(remaining.text()).not.toContain('用这条完成复盘')
    expect(remaining.find('.f-actual').exists()).toBe(true)
  })

  it('回前台重新读取已保存的干扰标记和低血糖线，不能自动清掉干扰', async () => {
    const { w } = await setup([trial('t')])
    const repo = useRepository()
    const stored = (await repo.getProfile())!
    await repo.saveProfile({ ...stored, targets:{ ...stored.targets, hypo:4.3 } })
    await repo.saveTrial(trial('t', {review:{ dueAt:DUE, interfered:true, change:'dose' }}))
    await repo.saveBg({ id:'r',time:DUE,value:4.2,source:'manual' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(w.get('.daily-risk').text()).toContain('低血糖')
    expect((w.get('.f-interfered').element as HTMLInputElement).checked).toBe(true)
    expect((w.get('.change-kind').element as HTMLSelectElement).value).toBe('dose')
    await click(w, '用这条完成复盘')
    expect((await repo.getTrial('t'))!.review).toMatchObject({interfered:true,change:'dose',actualBg:4.2})
  })

  it('已清理待办仍计入试算，独立手记的低血糖在两个页面优先显示', async () => {
    const { w, profile } = await setup([])
    const paramVersionId = profile.params!.id
    await useRepository().saveTrial(trial('gone', { paramVersionId, review: undefined }))
    await useRepository().saveBg({ id:'low', time:DUE, value:3.3, source:'manual' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(w.get('.daily-risk').text()).toContain('低血糖')
    expect(w.get('.daily-risk').text()).toContain('12:00')
    expect(w.find('.review-card').exists()).toBe(false)
    await click(w, '我的系数')
    expect(w.get('.insights .risk').text()).toContain('1 条实测')
    expect(w.get('.insights .counts').text()).toContain('1 次试算')
    expect(w.get('.insights .counts').text()).toContain('0 次已复盘')
    expect(w.get('.insights').text()).not.toContain('继续照常记录')
  })

  it('专项测试进行中时每日复盘给出直接入口及时间', async () => {
    const { w } = await setup([])
    await useRepository().saveCalibTest({ id:'test', kind:'basal', insulinId:'aspart', startedAt:NOW - 60_000,
      status:'running', startBg:8, dueAt:NOW + 3600000 })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(w.get('.running-test').text()).toContain('16:00')
    expect(w.get('.running-test').attributes('href')).toBe('#/calibrate')
  })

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
    expect(w.get(badge).text()).toBe('1')
    await w.find('.f-actual').setValue('7.4')
    await btn(w, '保存')!.trigger('click')
    await settle()
    const repo = useRepository()
    const t = await repo.getTrial('t1')
    expect(t!.review).toMatchObject({ dueAt: DUE, actualBg: 7.4, interfered: false, filledAt: NOW, measuredAt: DUE, bgId: expect.any(String) })
    const bg = await repo.listBg(0, NOW + 1e9)
    expect(bg).toHaveLength(1)
    expect(bg[0]).toMatchObject({ time: DUE, value: 7.4, source: 'review' })
    expect(useRecordsStore().bg).toEqual(bg)
    expect(w.find(badge).exists()).toBe(false)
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

  it('仅有历史版本或低血糖时不提示直接退出校准期', async () => {
    const { w } = await setup(Array.from({ length: 10 }, (_, i) => filled('f' + i, i === 0 ? 3.2 : 6.5)))
    expect(w.text()).not.toContain('可以切换到正常目标值')
    expect(w.text()).toContain('出现低血糖')
    expect(btn(w, '切换')).toBeUndefined()
  })

  it('现用版本积累 10 次也仅提示与医生核对，不自动调整目标', async () => {
    const { w, profile } = await setup([])
    for (let i = 0; i < 10; i++) await useRepository().saveTrial({ ...filled('f' + i, 7), paramVersionId: profile.params!.id })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(w.text()).toContain('已积累 10 次有效复盘')
    expect(w.text()).toContain('和医生核对')
    expect(profile.profile!.calibrationMode).toBe(true)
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

describe('早餐系数卡片', () => {
  const HIGH = [0.6, 1.4, 1, 1.2, 0.8], LOW = [-1, -1, -1]
  const LINK = '早餐系数可以订正，去看看'
  const daysAgo = (days: number, hour: number) => new Date(2026, 0, 5 - days, hour).getTime()
  const card = (w: ReturnType<typeof mount>) => w.get('.breakfast-panel')
  const versions = async () => (await useRepository().listParamVersions()).length
  async function refreshed(done: () => void) {
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(done)
  }
  /** 4 天前起往前每天一次早餐，另有 3 次晚餐；全天 12.5、敏感 2.5。icrBreakfast 为 null 时不设 */
  async function withBreakfasts(errors: number[], icrBreakfast: number | null = 10.9) {
    const { w, profile } = await setup([])
    if (icrBreakfast !== null) await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast }, NOW - 3600000)
    for (const [i, error] of errors.entries()) await saveReviewedMeal(useRepository(), profile.profile!, daysAgo(4 + i, 8), error)
    for (const days of errors.length ? [4, 5, 6] : []) await saveReviewedMeal(useRepository(), profile.profile!, daysAgo(days, 18))
    await refreshed(() => expect(w.text()).toContain(`已复盘 ${errors.length ? errors.length + 3 : 0} 次`))
    return { w, profile }
  }
  async function openParams(w: ReturnType<typeof mount>) {
    await btn(w, '我的系数')!.trigger('click')
    await vi.waitFor(() => expect(w.find('.breakfast-panel').exists()).toBe(true))
  }

  it('排在现用系数后面、候选前面；读取中和读取失败时不出现', async () => {
    const { w } = await withBreakfasts([])
    const repo = useRepository(), stored = (await repo.getProfile())!
    await repo.saveProfile({ ...stored, candidate: {
      id: 'c', createdAt: NOW, baseVersionId: stored.currentParamVersionId, icr: 12.5, isf: 2, insulinId: 'aspart', contextKey: 'k', testIds: [],
    } })
    await refreshed(() => expect(w.text()).toContain('正在观察候选系数'))
    await openParams(w)
    const text = w.get('.review-page').text(), order = ['现在用的系数', '现在 10.9', '候选系数观察中', '原来的预测准吗？'].map(s => text.indexOf(s))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))

    const read = vi.spyOn(repo, 'listParamVersions').mockRejectedValueOnce(new Error('读取失败'))
    await refreshed(() => expect(w.text()).toContain('复盘读取失败'))
    expect(w.find('.breakfast-panel').exists()).toBe(false)
    let finish!: () => void
    read.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve([]) }))
    await btn(w, '重试')!.trigger('click')
    expect(w.text()).toContain('正在读取复盘')
    expect(w.find('.breakfast-panel').exists()).toBe(false)
    finish()
    await vi.waitFor(() => expect(w.find('.breakfast-panel').exists()).toBe(true))
  })

  it('专项测试读不出来：写读取失败，不能当成没测过；测出过会升就不推荐多打', async () => {
    const { w } = await withBreakfasts(HIGH)
    await openParams(w)
    expect(card(w).text()).toContain('建议改成 10.1')
    const startedAt = daysAgo(1, 8)
    await useRepository().saveCalibTest({
      id: 'am', kind: 'dawn', insulinId: 'aspart', startedAt, dueAt: startedAt + 4 * 3600000, startBg: 6.1, readings: [6.7, 7.1, 9.4, 9.8], status: 'done',
    })
    vi.spyOn(useRepository(), 'listCalibTests').mockRejectedValueOnce(new Error('读取失败'))
    await refreshed(() => expect(w.text()).toContain('复盘读取失败'))
    expect(w.find('.breakfast-panel').exists()).toBe(false)
    await btn(w, '重试')!.trigger('click')
    await vi.waitFor(() => expect(w.find('.breakfast-panel').exists()).toBe(true))
    expect(card(w).text()).toContain('先测早上会升多少')
    expect(card(w).text()).not.toContain('改成 10.1')
    expect(card(w).find('button').exists()).toBe(false)
    expect(card(w).get('a[href="#/calibrate"]').text()).toBe('先测早上不吃不打会升多少')
    expect(w.find('.dawn-panel').exists()).toBe(false)
  })

  it('确认框写清新旧系数和剂量，取消不保存，确认后存成新版本，卡片跟着更新', async () => {
    const { w, profile } = await withBreakfasts(HIGH)
    await openParams(w)
    expect(card(w).text()).toContain('建议改成 10.1')
    dialog.show.mockRejectedValueOnce('cancel')
    await btn(w, '改成 10.1')!.trigger('click')
    await vi.waitFor(() => expect(btn(w, '改成 10.1')!.attributes('disabled')).toBeUndefined())
    expect(dialog.show.mock.calls[0]![0].message.split('\n')).toEqual([
      '早餐碳水系数 10.9 → 10.1', '同样吃 45 克碳水，早餐短效从约 4.1 单位变成约 4.5 单位。',
      '全天碳水系数和敏感系数不变。', '请先和医生核对。',
    ])
    expect(profile.params!.icrBreakfast).toBe(10.9)
    expect(await versions()).toBe(2)

    await btn(w, '改成 10.1')!.trigger('click')
    await vi.waitFor(() => expect(card(w).text()).toContain('记录还不够'))
    expect(card(w).text()).toContain('现在 10.1')
    expect(card(w).find('button').exists()).toBe(false)
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, icrBreakfast: 10.1 })
    expect(await versions()).toBe(3)
    expect(dialog.success).toHaveBeenCalledOnce()
    expect(dialog.fail).not.toHaveBeenCalled()
  })

  it('有候选在观察时，确认框写明会结束', async () => {
    const { w, profile } = await withBreakfasts([], null)
    const repo = useRepository(), stored = (await repo.getProfile())!
    await repo.saveProfile({ ...stored, candidate: {
      id: 'c', createdAt: NOW, baseVersionId: stored.currentParamVersionId, icr: 12.5, isf: 2, insulinId: 'aspart', contextKey: 'k', testIds: [],
    } })
    await refreshed(() => expect(w.text()).toContain('正在观察候选系数'))
    await openParams(w)
    await btn(w, '设为 10.9')!.trigger('click')
    await vi.waitFor(() => expect(card(w).text()).toContain('现在 10.9'))
    expect(dialog.show.mock.calls[0]![0].message).toContain('早餐碳水系数 12.5（和全天一样）→ 10.9')
    expect(dialog.show.mock.calls[0]![0].message).toContain('会结束候选观察')
    expect(profile.profile!.candidate).toBeUndefined()
    expect(w.find('.candidate-panel').exists()).toBe(false)
  })

  it('连点两下只弹一次、只存一个版本', async () => {
    const { w } = await withBreakfasts(HIGH)
    await openParams(w)
    let confirm!: () => void
    dialog.show.mockReturnValueOnce(new Promise(resolve => { confirm = () => resolve('confirm') }))
    const button = btn(w, '改成 10.1')!
    void button.trigger('click')
    void button.trigger('click')
    await vi.waitFor(() => expect(button.attributes('disabled')).toBeDefined())
    confirm()
    await vi.waitFor(() => expect(card(w).text()).toContain('记录还不够'))
    expect(dialog.show).toHaveBeenCalledOnce()
    expect(await versions()).toBe(3)
  })

  it('确认框开着时按手机的返回键，算取消，按钮还能再点', async () => {
    const { w, profile } = await withBreakfasts(HIGH)
    await openParams(w)
    let confirm!: () => void
    dialog.show.mockReturnValueOnce(new Promise(resolve => { confirm = () => resolve('confirm') })) // Vant 被返回键关掉时不会有结果
    await btn(w, '改成 10.1')!.trigger('click')
    expect(btn(w, '改成 10.1')!.attributes('disabled')).toBeDefined()
    window.dispatchEvent(new PopStateEvent('popstate'))
    await vi.waitFor(() => expect(btn(w, '改成 10.1')!.attributes('disabled')).toBeUndefined())
    confirm()
    await flushPromises()
    expect(await versions()).toBe(2)
    await btn(w, '改成 10.1')!.trigger('click')
    await vi.waitFor(() => expect(profile.params!.icrBreakfast).toBe(10.1))
  })

  it('确认时记录已经变了：不保存，说明原因，卡片换成最新的', async () => {
    const { w, profile } = await withBreakfasts(HIGH)
    await openParams(w)
    dialog.show.mockImplementationOnce(async () => {
      await useRepository().saveBg({ id: 'low', time: daysAgo(4, 10), value: 3.4, source: 'manual' })
      return 'confirm'
    })
    await btn(w, '改成 10.1')!.trigger('click')
    await vi.waitFor(() => expect(card(w).text()).toContain('建议先改回和全天一样'))
    expect(dialog.fail).toHaveBeenCalledWith('记录已变化，请重新核对')
    expect(dialog.success).not.toHaveBeenCalled()
    expect(profile.params!.icrBreakfast).toBe(10.9)
    expect(await versions()).toBe(2)

    await btn(w, '改回和全天一样')!.trigger('click')
    await vi.waitFor(() => expect(card(w).text()).toContain('现在和全天一样'))
    expect(dialog.show.mock.lastCall![0].message).toContain('早餐碳水系数 10.9 → 12.5（和全天一样）')
    expect(profile.params!.icrBreakfast).toBeUndefined()
    expect(card(w).find('button').exists()).toBe(false)
  })

  it('保存失败时告诉使用者，系数不变，可以再试', async () => {
    const { w, profile } = await withBreakfasts(HIGH)
    await openParams(w)
    vi.spyOn(useRepository(), 'saveProfile').mockRejectedValueOnce(new Error('存储空间不足'))
    await btn(w, '改成 10.1')!.trigger('click')
    await vi.waitFor(() => expect(dialog.fail).toHaveBeenCalledWith('存储空间不足'))
    await vi.waitFor(() => expect(btn(w, '改成 10.1')!.attributes('disabled')).toBeUndefined())
    expect(profile.params!.icrBreakfast).toBe(10.9)
    expect(await versions()).toBe(2)
  })

  it('每日复盘：可以订正时有入口，只是推荐起点时没有', async () => {
    const link = (w: ReturnType<typeof mount>) => w.findAll('.daily a').find(a => a.text() === LINK)
    for (const errors of [HIGH, LOW]) {
      const { w } = await withBreakfasts(errors)
      expect(link(w)!.attributes('href')).toBe('#/review?tab=params')
    }
    const { w } = await withBreakfasts([], null)
    expect(link(w)).toBeUndefined()
    await openParams(w)
    expect(card(w).text()).toContain('推荐先用 10.9')
  })

  it('每日复盘有低血糖提醒时，不提多打，改回和全天一样的照样提', async () => {
    const { w } = await withBreakfasts(HIGH)
    const shown = () => w.get('.daily').text().includes(LINK)
    expect(shown()).toBe(true)
    await useRepository().saveBg({ id: 'low', time: daysAgo(1, 15), value: 3.4, source: 'manual' })
    await refreshed(() => expect(w.find('.daily-risk').exists()).toBe(true))
    expect(shown()).toBe(false)
    await useRepository().saveBg({ id: 'breakfast', time: daysAgo(4, 10), value: 3.4, source: 'manual' })
    await refreshed(() => expect(shown()).toBe(true))
    expect(w.find('.daily-risk').exists()).toBe(true)
  })
})

describe('早上会升卡片', () => {
  const REDUCE = [-1, -0.5, -0.5], SMALL = [-2.5, -2.5, -2], HIGH = [1, 1, 1]
  const LINK = '「早上会升」可以改小，去看看', STOP = '停用「早上会升」'
  const daysAgo = (days: number, hour: number) => new Date(2026, 0, 5 - days, hour).getTime()
  const until = (check: () => unknown) => vi.waitFor(check, { timeout: 5000 })
  const card = (w: ReturnType<typeof mount>) => w.get('.dawn-panel')
  const versions = async () => (await useRepository().listParamVersions()).length
  /** 正在读取时回到前台不会再读，所以没读到就再试 */
  const refreshed = (done: () => void) => until(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    done()
  })
  /** 两张卡片永远只有一张 */
  const only = (w: ReturnType<typeof mount>, shown: 'dawn-panel' | 'breakfast-panel') =>
    expect(['dawn-panel', 'breakfast-panel'].filter(c => w.find('.' + c).exists())).toEqual([shown])
  /** 已启用 DAWN；4 天前起往前每天一次早餐，预测里都算了 3.3 */
  async function withDawn(errors: number[]) {
    const { w, profile } = await setup([]), repo = useRepository()
    await saveDawnVersion(repo, DAWN, NOW - 3600000)
    await profile.load()
    for (const [i, error] of errors.entries()) await saveReviewedMeal(repo, profile.profile!, daysAgo(4 + i, 8), error)
    await refreshed(() => expect(w.text()).toContain(`已复盘 ${errors.length} 次`))
    return { w, profile, repo }
  }
  async function openParams(w: ReturnType<typeof mount>) {
    await btn(w, '我的系数')!.trigger('click')
    await until(() => expect(w.find('.param-meaning').exists()).toBe(true))
  }
  const observe = async () => {
    const repo = useRepository(), stored = (await repo.getProfile())!
    await repo.saveProfile({ ...stored, candidate: {
      id: 'c', createdAt: NOW, baseVersionId: stored.currentParamVersionId, icr: 12.5, isf: 2, insulinId: 'aspart', contextKey: 'k', testIds: [],
    } })
  }
  /** 等这一次点按钮的事都做完 */
  const settled = (w: ReturnType<typeof mount>, text: string) => until(() => expect(btn(w, text)!.attributes('disabled')).toBeUndefined())

  it('启用后代替早餐系数的卡片，排在现用系数后面、候选前面；没启用时反过来', async () => {
    const { w, profile } = await withDawn([])
    await observe()
    await refreshed(() => expect(w.text()).toContain('正在观察候选系数'))
    await openParams(w)
    only(w, 'dawn-panel')
    expect(card(w).text()).toContain('现在用的：8:00–12:00 约 3.7')
    expect(card(w).text()).toContain('要有 3 天能比较的早餐，现在有 0 天。')
    const text = w.get('.review-page').text()
    expect(text).toContain('复盘不会自动改系数。早上会升可以按下面的建议改小或停用，其他系数在设置里改。改之前都请先和医生核对。')
    expect(text).not.toContain('早餐系数')
    const order = ['现在用的系数', '现在用的：8:00', '候选系数观察中', '原来的预测准吗？'].map(s => text.indexOf(s))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: undefined, dawn: undefined }, NOW)
    await until(() => only(w, 'breakfast-panel'))
    expect(w.get('.review-page').text()).toContain('复盘不会自动改系数。早餐系数可以按下面的建议订正，其他系数在设置里改。改之前都请先和医生核对。')
  })

  it('改小：确认框写新旧两段和剂量，取消不保存，确认后换成新版本，候选观察结束', async () => {
    const { w, profile, repo } = await withDawn(REDUCE), before = profile.params!.id
    await observe()
    await refreshed(() => expect(w.text()).toContain('正在观察候选系数'))
    await openParams(w)
    expect(card(w).text()).toContain('近 14 天有 3 天早餐能比较，实测平均比预计低约 0.7，早餐可能打多了。')
    dialog.show.mockRejectedValueOnce('cancel')
    await btn(w, '改成约升 2.9')!.trigger('click')
    await settled(w, '改成约升 2.9')
    expect(dialog.show.mock.calls[0]![0]).toMatchObject({ title: '改成约升 2.9', confirmButtonText: '已核对，保存' })
    expect(dialog.show.mock.calls[0]![0].message.split('\n')).toEqual([
      '早上会升 8:00–12:00 约 3.7 → 8:00–12:00 约 2.9，之后都这样算进预测。',
      expect.stringMatching(/^同样 8:00、血糖 8\.0、吃 40 克碳水，参考剂量.*单位。$/),
      '保存后马上生效。请先和医生核对。', '保存后会结束候选观察。',
    ])
    expect(profile.params!.id).toBe(before)
    expect(await versions()).toBe(2)

    await btn(w, '改成约升 2.9')!.trigger('click')
    await until(() => expect(card(w).text()).toContain('记录还不够'))
    only(w, 'dawn-panel')
    expect(card(w).text()).toContain('现在用的：8:00–12:00 约 2.9')
    expect(card(w).find('button').exists()).toBe(false)
    expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, source: 'calibrated' })
    expect(profile.params!.dawn!.points.map(p => p.left)).toEqual([2.9, 2.4, 2.1, 0.3, 0])
    expect((await repo.getProfile())!.currentParamVersionId).toBe(profile.params!.id)
    expect(await versions()).toBe(3)
    expect(profile.profile!.candidate).toBeUndefined()
    await until(() => expect(w.find('.candidate-panel').exists()).toBe(false))
    expect(dialog.success).toHaveBeenCalledExactlyOnceWith('已保存')
    expect(dialog.fail).not.toHaveBeenCalled()
  })

  it('停用：确认后换回早餐系数的卡片', async () => {
    const { w, profile } = await withDawn(SMALL)
    await openParams(w)
    expect(card(w).text()).toContain('实测平均比预计低约 2.3，改小后就不到 1.1 了。')
    await btn(w, STOP)!.trigger('click')
    await until(() => only(w, 'breakfast-panel'))
    const shown = dialog.show.mock.calls[0]![0]
    expect(shown).toMatchObject({ title: STOP, confirmButtonText: '已核对，停用' })
    expect(shown.message.split('\n')).toEqual([
      '停用后，预测不再算早上会升的部分。', '早餐和全天用同一个碳水系数 12.5。',
      expect.stringMatching(/^同样 8:00.*参考剂量从约 .+ 单位变成约 .+ 单位。$/), '保存后马上生效。请先和医生核对。',
    ])
    expect(profile.params!.dawn).toBeUndefined()
    await until(() => expect(dialog.success).toHaveBeenCalledOnce())
  })

  it('停用前只改了碳水系数：建议还在，照样能停用', async () => {
    const { w, profile } = await withDawn(SMALL)
    await profile.setParams({ icr: 11, isf: 2.5, icrBreakfast: undefined, dawn: profile.params!.dawn }, NOW)
    await openParams(w)
    await refreshed(() => expect(card(w).text()).toContain('建议先停用'))
    await settled(w, STOP)
    await btn(w, STOP)!.trigger('click')
    await until(() => expect(profile.params!.dawn).toBeUndefined())
    expect(profile.params!.icr).toBe(11)
    expect(dialog.fail).not.toHaveBeenCalled()
  })

  it('页面开着时又记了一次早餐后低血糖：不保存，提示重新核对，卡片换成先停用', async () => {
    const { w, profile, repo } = await withDawn(REDUCE), before = profile.params!.id
    await openParams(w)
    await repo.saveBg({ id: 'low', time: daysAgo(4, 10), value: 3.4, source: 'manual' })
    await btn(w, '改成约升 2.9')!.trigger('click')
    await until(() => expect(card(w).text()).toContain('近 14 天早餐后有过低血糖。'))
    expect(dialog.fail).toHaveBeenCalledExactlyOnceWith('记录已变化，请重新核对')
    expect(dialog.success).not.toHaveBeenCalled()
    expect(profile.params!.id).toBe(before)
    expect(await versions()).toBe(2)
    await settled(w, STOP)
    await btn(w, STOP)!.trigger('click')
    await until(() => expect(profile.params!.dawn).toBeUndefined())
  })

  it('保存失败时告诉使用者，什么都不变，可以再试', async () => {
    const { w, profile, repo } = await withDawn(REDUCE)
    await openParams(w)
    vi.spyOn(repo, 'saveProfile').mockRejectedValueOnce(new Error('存储空间不足'))
    await btn(w, '改成约升 2.9')!.trigger('click')
    await until(() => expect(dialog.fail).toHaveBeenCalledWith('存储空间不足'))
    await settled(w, '改成约升 2.9')
    expect(profile.params!.dawn).toEqual(DAWN)
    expect(await versions()).toBe(2)
  })

  it('连点两下只弹一次；确认框开着时按返回键算取消，按钮还能再点', async () => {
    const { w, profile } = await withDawn(REDUCE)
    await openParams(w)
    let confirm!: () => void
    dialog.show.mockReturnValueOnce(new Promise(resolve => { confirm = () => resolve('confirm') })) // Vant 被返回键关掉时不会有结果
    const button = btn(w, '改成约升 2.9')!
    void button.trigger('click')
    await button.trigger('click')
    expect(button.attributes('disabled')).toBeDefined()
    expect(dialog.show).toHaveBeenCalledOnce()
    window.dispatchEvent(new PopStateEvent('popstate'))
    await settled(w, '改成约升 2.9')
    confirm()
    await flushPromises()
    expect(await versions()).toBe(2)
    await btn(w, '改成约升 2.9')!.trigger('click')
    await until(() => expect(profile.params!.dawn!.points[0]!.left).toBe(2.9))
    expect(await versions()).toBe(3)
  })

  it('每日复盘：要改小或停用时才有入口', async () => {
    const link = (w: ReturnType<typeof mount>) => w.findAll('.daily a').find(a => a.text() === LINK)
    for (const [errors, shown] of [[REDUCE, true], [SMALL, true], [HIGH, false], [[-0.2, -0.1, -0.1], false], [[-1, -1], false]] as const) {
      const { w } = await withDawn([...errors])
      expect(link(w)?.attributes('href'), errors.join()).toBe(shown ? '#/review?tab=params' : undefined)
      expect(w.get('.daily').text()).not.toContain('早餐系数')
      w.unmount()
    }
  })
})

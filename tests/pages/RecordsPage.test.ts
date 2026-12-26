// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { routeLocationKey } from 'vue-router'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import { useProfileStore } from '../../src/stores/profile'
import RecordsPage from '../../src/pages/RecordsPage.vue'
import { freshRepo } from '../helpers'

const dialog = vi.hoisted(() => ({ show: vi.fn(), fail: vi.fn(), toast: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()), showConfirmDialog: dialog.show, showFailToast: dialog.fail, showToast: dialog.toast,
}))

const NOW = new Date(2026, 0, 5, 12, 0).getTime()
const at = (d: number, h: number, m: number) => new Date(2026, 0, d, h, m).getTime()

async function setup() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  setRepository(freshRepo())
  const pinia = createPinia()
  setActivePinia(pinia)
  await useProfileStore().completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, NOW - 86400000)
  return pinia
}
async function mountPage(pinia: ReturnType<typeof createPinia>) {
  const w = mount(RecordsPage, { global: { plugins: [pinia, Vant] }, attachTo: document.body })
  await flushPromises()
  return w
}
const settle = () => new Promise(r => setTimeout(r, 40)).then(() => flushPromises())
const btn = (w: ReturnType<typeof mount>, text: string) => w.findAll('button, a').find(b => b.text().trim() === text)
const byLabel = (w: ReturnType<typeof mount>, label: string) => w.find(`button[aria-label="${label}"]`)

beforeEach(() => { dialog.show.mockReset(); dialog.fail.mockReset(); dialog.toast.mockReset(); dialog.show.mockResolvedValue('confirm'); document.body.innerHTML = '' })

describe('RecordsPage', () => {
  it('从风险提示进入时，能找到超过三天的独立实测或试算卡片内的读数', async () => {
    const pinia = await setup()
    const repo = useRepository()
    const time = at(1, 10, 0)
    await repo.saveBg({ id: 'low', time, value: 3.5, source: 'manual' })
    const open = async () => {
      const w = mount(RecordsPage, { global: { plugins: [pinia, Vant], provide: { [routeLocationKey as symbol]: { query: { at: String(time) } } } } })
      await settle()
      return w
    }
    const separate = await open()
    expect(separate.get('.focused').text()).toContain('3.5 mmol/L')
    separate.unmount()
    await repo.saveTrial({ id:'trial', createdAt:time, paramVersionId:'v', targets:useProfileStore().targets, warnings:[],
      form:{bg:3.5, trend:'flat', insulinId:'aspart',units:0,mealOffsetMin:0,absorptionMin:180}, prediction:[], bgId:'low' })
    const combined = await open()
    expect(combined.get('.occasion.focused').text()).toContain('3.5 mmol/L')
    combined.unmount()
  })

  it('lists the three kinds with exact row copy', async () => {
    const pinia = await setup()
    const repo = useRepository()
    await repo.saveDose({ id: 'd1', time: at(5, 8, 5), insulinId: 'aspart', units: 6, role: 'bolus', source: 'manual' })
    await repo.saveMeal({ id: 'm1', time: at(5, 8, 10), items: [{ name: '米饭', portions: 1, carbs: 25 }, { name: '馒头', portions: 1, carbs: 25 }], totalCarbs: 50, absorptionMin: 180 })
    await repo.saveBg({ id: 'b1', time: at(5, 9, 0), value: 7.2, source: 'manual' })
    const w = await mountPage(pinia)
    const t = w.text()
    expect(t).toContain('08:05 门冬 6 单位')
    expect(t).toContain('08:10 50 克碳水（米饭、馒头）')
    expect(t).toContain('09:00 7.2 mmol/L')
    expect(t.indexOf('09:00')).toBeLessThan(t.indexOf('08:10'))
  })

  it('splits 23:30 and 00:10 into two local days, newest first', async () => {
    const pinia = await setup()
    const repo = useRepository()
    await repo.saveMeal({ id: 'm1', time: at(4, 23, 30), items: [{ name: '米饭', portions: 1, carbs: 25 }], totalCarbs: 25, absorptionMin: 180 })
    await repo.saveBg({ id: 'b1', time: at(5, 0, 10), value: 6.1, source: 'manual' })
    const w = await mountPage(pinia)
    const titles = w.findAll('.day-title').map(x => x.text())
    expect(titles).toHaveLength(2)
    expect(titles[0]).toContain('2026-01-05')
    expect(titles[1]).toContain('2026-01-04')
    const days = w.findAll('.day')
    expect(days[0]!.text()).toContain('00:10 6.1')
    expect(days[1]!.text()).toContain('23:30 25 克碳水')
  })

  it('loads earlier days on demand', async () => {
    const pinia = await setup()
    await useRepository().saveBg({ id: 'old', time: at(1, 10, 0), value: 5.5, source: 'manual' }) // 4 天前
    const w = await mountPage(pinia)
    expect(w.text()).not.toContain('5.5 mmol/L')
    await btn(w, '加载更早')!.trigger('click')
    await settle()
    expect(w.text()).toContain('10:00 5.5 mmol/L')
  })

  it('adds a dose, a meal and a glucose reading via 补记', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    await w.find('.f-units').setValue('5')
    await btn(w, '保存')!.trigger('click')
    // save + reload go through IndexedDB: wait for the row itself (a fixed delay flakes under full-suite load)
    await vi.waitFor(() => expect(w.text()).toContain('12:00 门冬 5 单位'), { timeout: 5000 })

    await btn(w, '补记')!.trigger('click')
    await btn(w, '吃东西')!.trigger('click')
    expect(w.find('.f-carbs').exists()).toBe(false) // 默认选食物
    await w.find('.to-grams').trigger('click')
    await w.find('.f-carbs').setValue('40')
    await btn(w, '保存')!.trigger('click')
    // save + reload go through IndexedDB: wait for the row itself (a fixed delay flakes under full-suite load)
    await vi.waitFor(() => expect(w.text()).toContain('12:00 40 克碳水'), { timeout: 5000 })

    await btn(w, '补记')!.trigger('click')
    await btn(w, '血糖')!.trigger('click')
    await w.find('.f-bg').setValue('6.8')
    await btn(w, '保存')!.trigger('click')
    // save + reload go through IndexedDB: wait for the row itself (a fixed delay flakes under full-suite load)
    await vi.waitFor(() => expect(w.text()).toContain('12:00 6.8 mmol/L'), { timeout: 5000 })
    expect(await useRepository().listDoses(0, NOW + 1e9)).toHaveLength(1)
  })

  it('kind buttons read 打针 吃东西 运动 血糖', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    expect(w.findAll('.kinds button').map(b => b.text())).toEqual(['打针', '吃东西', '运动', '血糖'])
  })

  it('occasion card shows 慢跑 30 分钟（18:30 开始）', async () => {
    const pinia = await setup()
    const repo = useRepository()
    await repo.saveExercise({ id: 'e1', time: at(5, 10, 30), kind: 'jog', durationMin: 30, source: 'trial' })
    await repo.saveDose({ id: 'd1', time: at(5, 10, 0), insulinId: 'aspart', units: 6, role: 'bolus', source: 'trial' })
    await repo.saveTrial({
      id: 't1', createdAt: at(5, 10, 0), doseId: 'd1', exerciseId: 'e1', prediction: [{ t: at(5, 10, 0), bg: 7 }], warnings: [],
    } as never)
    const w = await mountPage(pinia)
    const card = w.find('.occasion')
    expect(card.text()).toContain('慢跑 30 分钟（10:30 开始）')
    expect(card.text()).toContain('运动')
  })

  it('adds, edits and deletes an exercise via 补记', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    await btn(w, '运动')!.trigger('click')
    expect((w.find('.f-duration').element as HTMLInputElement).value).toBe('30')
    await btn(w, '慢跑')!.trigger('click')
    await btn(w, '保存')!.trigger('click')
    await vi.waitFor(() => expect(w.text()).toContain('12:00 慢跑 30 分钟'), { timeout: 5000 })
    expect(w.find('.day-sum').text()).toContain('运动 30 分钟')

    await w.find('.record-row').trigger('click')
    expect((w.find('.f-duration').element as HTMLInputElement).value).toBe('30')
    await w.find('.f-duration').setValue('45')
    await btn(w, '走路')!.trigger('click')
    await btn(w, '保存')!.trigger('click')
    await vi.waitFor(() => expect(w.text()).toContain('12:00 走路 45 分钟'), { timeout: 5000 })
    expect((await useRepository().listExercises(0, NOW + 1e9))[0]).toMatchObject({ kind: 'walk', durationMin: 45, source: 'manual' })

    await w.find('.record-row').trigger('click')
    expect(w.findAll('.ex-kinds button').map(b => b.text())).toEqual(['走路', '慢跑', '擦地', '椭圆机'])
    await btn(w, '椭圆机')!.trigger('click')
    await btn(w, '保存')!.trigger('click')
    await vi.waitFor(() => expect(w.text()).toContain('12:00 椭圆机 45 分钟'), { timeout: 5000 })
    expect((await useRepository().listExercises(0, NOW + 1e9))[0]).toMatchObject({ kind: 'elliptical', durationMin: 45 })

    await w.find('.record-row').trigger('click')
    await w.find('.f-duration').setValue('abc')
    await btn(w, '保存')!.trigger('click')
    await settle()
    expect(dialog.fail).toHaveBeenLastCalledWith('数值无效')
    await w.find('.f-duration').setValue('3')
    await btn(w, '保存')!.trigger('click')
    await settle()
    expect(dialog.fail).toHaveBeenLastCalledWith('运动时长应在 5–180 分钟之间')

    await byLabel(w, '删除 12:00 椭圆机 45 分钟').trigger('click')
    await vi.waitFor(async () => expect(await useRepository().listExercises(0, NOW + 1e9)).toHaveLength(0), { timeout: 5000 })
  })

  it('rejects future times and invalid numbers with a toast', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    await w.find('.f-units').setValue('5')
    await w.find('.f-time').setValue('2026-01-05T15:00')
    await btn(w, '保存')!.trigger('click')
    await settle()
    expect(dialog.fail).toHaveBeenCalledWith('时间不能晚于现在')
    await w.find('.f-time').setValue('2026-01-05T11:00')
    await w.find('.f-units').setValue('')
    await btn(w, '保存')!.trigger('click')
    await settle()
    expect(dialog.fail).toHaveBeenLastCalledWith('数值无效')
    expect(await useRepository().listDoses(0, NOW + 1e9)).toHaveLength(0)
  })

  it('edits a record by tapping the row', async () => {
    const pinia = await setup()
    await useRepository().saveDose({ id: 'd1', time: at(5, 8, 5), insulinId: 'aspart', units: 6, role: 'bolus', source: 'manual' })
    const w = await mountPage(pinia)
    await w.find('.record-row').trigger('click')
    expect((w.find('.f-units').element as HTMLInputElement).value).toBe('6')
    await w.find('.f-units').setValue('4')
    await btn(w, '保存')!.trigger('click')
    await settle()
    expect(w.text()).toContain('08:05 门冬 4 单位')
    expect(w.text()).not.toContain('6 单位')
    expect((await useRepository().listDoses(0, NOW + 1e9))[0]!.units).toBe(4)
  })

  it('deletes after confirmation, and keeps the record when cancelled', async () => {
    const pinia = await setup()
    await useRepository().saveBg({ id: 'b1', time: at(5, 9, 0), value: 7.2, source: 'manual' })
    const w = await mountPage(pinia)
    dialog.show.mockRejectedValueOnce('cancel')
    await byLabel(w, '删除 09:00 7.2 mmol/L').trigger('click')
    await settle()
    expect(w.text()).toContain('7.2 mmol/L')
    await byLabel(w, '删除 09:00 7.2 mmol/L').trigger('click')
    await settle()
    expect(dialog.show).toHaveBeenLastCalledWith(expect.objectContaining({ title: '删除这条记录？', message: '09:00 7.2 mmol/L' }))
    expect(w.text()).not.toContain('7.2 mmol/L')
    expect(await useRepository().listBg(0, NOW + 1e9)).toHaveLength(0)
  })

  it('asks to confirm a bolus above maxBolus; cancel saves nothing, confirm saves', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    const max = useProfileStore().profile!.maxBolus
    dialog.show.mockRejectedValueOnce('cancel')
    await btn(w, '补记')!.trigger('click')
    await w.find('.f-units').setValue('20')
    await btn(w, '保存')!.trigger('click')
    await settle()
    expect(dialog.show).toHaveBeenCalledWith({ message: '剂量超过单次上限 ' + max + ' 单位，请再确认' })
    expect(await useRepository().listDoses(0, NOW + 1e9)).toHaveLength(0)
    await btn(w, '保存')!.trigger('click')
    await settle()
    expect(await useRepository().listDoses(0, NOW + 1e9)).toHaveLength(1)
  })

  it('review-source glucose rows are read-only', async () => {
    const pinia = await setup()
    await useRepository().saveBg({ id: 'r1', time: at(5, 9, 0), value: 7.2, source: 'review' })
    const w = await mountPage(pinia)
    expect(w.find('.record-row').text()).toContain('复盘')
    expect(w.find('.item-edit').exists()).toBe(false)
    expect(w.find('.item-delete').exists()).toBe(false)
    await w.find('.record-row').trigger('click')
    await settle()
    expect(dialog.toast).toHaveBeenCalledWith('复盘记录请在复盘页查看')
    expect(w.find('.f-bg').exists()).toBe(false)
  })

  it('loadMore failures toast', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    vi.spyOn(useRepository(), 'listBg').mockRejectedValueOnce(new Error('读取失败'))
    await btn(w, '加载更早')!.trigger('click')
    await settle()
    expect(dialog.fail).toHaveBeenCalledWith('读取失败')
  })

  it('day header shows the summary', async () => {
    const pinia = await setup()
    const repo = useRepository()
    await repo.saveDose({ id: 'd1', time: at(5, 8, 5), insulinId: 'aspart', units: 6, role: 'bolus', source: 'manual' })
    await repo.saveBg({ id: 'b1', time: at(5, 9, 0), value: 7.0, source: 'manual' })
    const w = await mountPage(pinia)
    expect(w.find('.day-title').text()).toContain('打针 6 单位 · 血糖 1 次')
  })

  it('add form has a cancel button that closes it', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    expect(w.find('.f-units').exists()).toBe(true)
    await btn(w, '取消')!.trigger('click')
    await settle()
    expect(w.find('.record-form').isVisible()).toBe(false)
    expect(await useRepository().listDoses(0, NOW + 1e9)).toHaveLength(0)
  })

  it('dose units default to the habit', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    expect((w.find('.f-units').element as HTMLInputElement).value).toBe('6')
    await w.find('.f-insulin').setValue('glargineU300')
    expect((w.find('.f-units').element as HTMLInputElement).value).toBe('20')
  })

  it('save error is shown inline', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    await w.find('.f-units').setValue('51')
    await btn(w, '保存')!.trigger('click')
    await settle()
    expect(w.find('.form-error').text()).toBe('剂量应在 0–50 单位之间')
    expect(dialog.fail).toHaveBeenCalledWith('剂量应在 0–50 单位之间')
  })

  it('typed units survive an insulin switch', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    await w.find('.f-units').setValue('8')
    await w.find('.f-insulin').setValue('glargineU300')
    expect((w.find('.f-units').element as HTMLInputElement).value).toBe('8')
  })

  async function seedOccasion() {
    const repo = useRepository()
    const t = at(4, 13, 9)
    await repo.saveDose({ id: 'od', time: t, insulinId: 'aspart', units: 5, role: 'bolus', source: 'trial' })
    await repo.saveMeal({ id: 'om', time: t + 30 * 60_000, items: [{ name: '米饭', portions: 1, carbs: 40 }], totalCarbs: 40, absorptionMin: 180 })
    await repo.saveBg({ id: 'ob', time: t, value: 7.5, trend: 'up', source: 'trial' })
    await repo.saveTrial({
      id: 'ot', createdAt: t, doseId: 'od', mealId: 'om', bgId: 'ob', warnings: [],
      prediction: [{ t, bg: 7.5 }, { t: t + 3 * 3600_000, bg: 8 }],
      review: { dueAt: t + 3 * 3600_000 },
    } as never)
  }

  it('renders one card per occasion with slot title and items', async () => {
    const pinia = await setup()
    await seedOccasion()
    const w = await mountPage(pinia)
    const occ = w.findAll('.occasion')
    expect(occ).toHaveLength(1)
    const t = occ[0]!.text()
    expect(t).toContain('午餐 13:09')
    expect(t).toContain('门冬 5 单位')
    expect(t).toContain('7.5 mmol/L 上升')
    expect(t).toContain('40 克碳水（米饭）')
    expect(t).toContain('待复盘')
    expect(w.findAll('.record-row')).toHaveLength(0)
  })

  it('editing from a card opens the editor; delete button removes the record after confirm', async () => {
    const pinia = await setup()
    await seedOccasion()
    const w = await mountPage(pinia)
    await w.find('.occasion .item-dose').trigger('click')
    expect((w.find('.f-units').element as HTMLInputElement).value).toBe('5')
    await w.find('.form-delete').trigger('click')
    await settle()
    expect(dialog.show).toHaveBeenLastCalledWith(expect.objectContaining({ title: '删除这条记录？', message: '13:09 门冬 5 单位' }))
    expect(await useRepository().listDoses(0, NOW + 1e9)).toHaveLength(0)
    expect(w.find('.occasion').text()).not.toContain('门冬')
    expect(w.find('.occasion').text()).toContain('40 克')
  })

  it('every item in a card has its own 删除 that removes only that record', async () => {
    const pinia = await setup()
    await seedOccasion()
    const w = await mountPage(pinia)
    const lines = () => w.findAll('.occasion .item-line')
    expect(lines().map(l => l.find('.item-delete').attributes('aria-label'))).toEqual(['删除 13:09 7.5 mmol/L 上升', '删除 13:09 门冬 5 单位', '删除 13:39 40 克碳水（米饭）'])
    expect(lines().map(l => l.find('.item-edit').attributes('aria-label'))).toEqual(['修改 13:09 7.5 mmol/L 上升', '修改 13:09 门冬 5 单位', '修改 13:39 40 克碳水（米饭）'])
    const mealLine = lines().find(l => l.find('.item-meal').exists())!
    await mealLine.find('.item-delete').trigger('click')
    await settle()
    expect(dialog.show).toHaveBeenLastCalledWith(expect.objectContaining({ message: '13:39 40 克碳水（米饭）' }))
    await vi.waitFor(async () => expect(await useRepository().listMeals(0, NOW + 1e9)).toHaveLength(0), { timeout: 5000 })
    expect(await useRepository().listDoses(0, NOW + 1e9)).toHaveLength(1)
    expect(await useRepository().listBg(0, NOW + 1e9)).toHaveLength(1)
    await vi.waitFor(() => expect(lines()).toHaveLength(2), { timeout: 5000 })
    expect(w.find('.occasion').text()).not.toContain('米饭')
  })

  it('a single row has 修改 and 删除 icon buttons named after the record', async () => {
    const pinia = await setup()
    await useRepository().saveDose({ id: 'd1', time: at(5, 8, 5), insulinId: 'aspart', units: 6, role: 'bolus', source: 'manual' })
    const w = await mountPage(pinia)
    const card = w.find('.single-card')
    expect(card.find('.record-row').text()).toContain('08:05 门冬 6 单位')
    expect(card.find('.item-edit').attributes('aria-label')).toBe('修改 08:05 门冬 6 单位')
    expect(card.find('.item-delete').attributes('aria-label')).toBe('删除 08:05 门冬 6 单位')
    expect(card.find('.item-edit svg.action-icon').exists()).toBe(true)
    expect(card.find('.item-delete svg.action-icon').exists()).toBe(true)
    expect(card.find('.item-edit').text()).toBe('')
    expect(card.find('.item-delete').text()).toBe('')
    await card.find('.item-edit').trigger('click')
    expect(w.find('.record-form h3').text()).toBe('编辑记录')
    expect((w.find('.f-units').element as HTMLInputElement).value).toBe('6')
  })

  it("a card line's 修改 opens the editor for that line's record", async () => {
    const pinia = await setup()
    await seedOccasion()
    const w = await mountPage(pinia)
    const mealLine = w.findAll('.occasion .item-line').find(l => l.find('.item-meal').exists())!
    await mealLine.find('.item-edit').trigger('click')
    expect(w.find('.record-form h3').text()).toBe('编辑记录')
    expect(w.find('.f-units').exists()).toBe(false)
    expect((w.find('.f-carbs').element as HTMLInputElement).value).toBe('40')
  })

  it('hides an occasion whose records are all gone, and its review reading', async () => {
    const pinia = await setup()
    const d = at(4, 13, 9)
    await useRepository().saveBg({ id: 'rv', time: d + 3 * 3600_000, value: 9, source: 'review' })
    await useRepository().saveTrial({
      id: 'gt', createdAt: d, doseId: 'nope', warnings: [], prediction: [{ t: d, bg: 7 }],
      review: { dueAt: d + 3 * 3600_000, actualBg: 9 },
    } as never)
    const w = await mountPage(pinia)
    expect(w.findAll('.occasion')).toHaveLength(0)
    expect(w.text()).not.toContain('相关记录已删除')
    expect(w.findAll('.day-title')).toHaveLength(0)
  })

  it('keeps a meal planned just after midnight in the occasion of the previous-day trial', async () => {
    const pinia = await setup()
    await useRepository().saveMeal({ id: 'em', time: at(3, 0, 20), items: [{ name: '米饭', portions: 1, carbs: 40 }], totalCarbs: 40, absorptionMin: 180 })
    await useRepository().saveTrial({
      id: 'et', createdAt: at(2, 23, 50), mealId: 'em', warnings: [], prediction: [{ t: at(2, 23, 50), bg: 7 }],
    } as never)
    const w = await mountPage(pinia) // loaded range starts Jan 3 00:00; the trial (Jan 2 23:50) is just before it
    expect(w.findAll('.record-row')).toHaveLength(0)
    expect(w.find('.occasion').text()).toContain('40 克')
  })
})

describe('RecordsPage eat form', () => {
  it('补记 吃东西 can pick foods', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    await btn(w, '吃东西')!.trigger('click')
    await w.find('.record-form input[type="search"]').setValue('可乐')
    await w.findAll('button.match').find(b => b.text().includes('可乐'))!.trigger('click')
    await btn(w, '保存')!.trigger('click')
    await vi.waitFor(async () => expect(await useRepository().listMeals(0, NOW + 1e9)).toHaveLength(1), { timeout: 5000 })
    const m = (await useRepository().listMeals(0, NOW + 1e9))[0]
    expect(m.items[0].foodId).toBe('cola')
    expect(m.absorptionMin).toBeCloseTo(60, 6)
  })

  it('editing a meal whose food was deleted opens in grams mode', async () => {
    const pinia = await setup()
    await useRepository().saveMeal({ id: 'm1', time: at(5, 8, 10), items: [{ foodId: 'gone', name: '没了的食物', portions: 1, carbs: 33 }], totalCarbs: 33, absorptionMin: 120 })
    const w = await mountPage(pinia)
    await w.find('.occ-item, .record-row').trigger('click')
    expect((w.find('.f-carbs').element as HTMLInputElement).value).toBe('33')
    await btn(w, '保存')!.trigger('click')
    await vi.waitFor(async () => expect((await useRepository().listMeals(0, NOW + 1e9))[0].time).toBe(at(5, 8, 10)), { timeout: 5000 })
    const m = (await useRepository().listMeals(0, NOW + 1e9))[0]
    expect(m.items[0].name).toBe('没了的食物')
    expect(m.absorptionMin).toBe(120)
  })

  it.each([['食物', { foodId: 'honey', name: '蜂蜜', portions: 1, carbs: 15.1 }], ['克数', { name: '手动记录', portions: 1, carbs: 15.1 }]])(
    '低血糖时记下的%s改过以后，还是算低血糖时吃的', async (how, item) => {
      const pinia = await setup()
      const repo = useRepository()
      await repo.saveMeal({ id: 'm1', time: at(5, 8, 10), items: [item], totalCarbs: 15.1, absorptionMin: 120, forLow: true })
      const w = await mountPage(pinia)
      await w.find('.occ-item, .record-row').trigger('click')
      if (how === '食物') {
        await w.find('.record-form input[type="search"]').setValue('可乐')
        await w.findAll('button.match').find(b => b.text().includes('可乐'))!.trigger('click')
      } else await w.find('.f-carbs').setValue('20')
      await btn(w, '保存')!.trigger('click')
      const saved = async () => (await repo.listMeals(0, NOW + 1e9))[0]!
      await vi.waitFor(async () => expect((await saved()).totalCarbs).toBe(how === '食物' ? 50.4 : 20), { timeout: 5000 })
      expect((await saved()).forLow).toBe(true)
    })

  it('editing a meal of known foods opens in food mode', async () => {
    const pinia = await setup()
    await useRepository().saveMeal({ id: 'm1', time: at(5, 8, 10), items: [{ foodId: 'cola', name: '可乐', portions: 1, carbs: 35.3 }], totalCarbs: 35.3, absorptionMin: 60 })
    const w = await mountPage(pinia)
    await w.find('.occ-item, .record-row').trigger('click')
    expect(w.find('.f-carbs').exists()).toBe(false)
    expect(w.find('.record-form').text()).toContain('可乐')
  })
  it('按克重记的餐写出克重，再打开还是按克，改克数后重新算碳水', async () => {
    const pinia = await setup()
    await useRepository().saveMeal({ id: 'm1', time: at(5, 8, 10), items: [{ foodId: 'rice', name: '米饭', portions: 200 / 150, grams: 200, carbs: 51.9 }], totalCarbs: 51.9, absorptionMin: 180 })
    const w = await mountPage(pinia)
    expect(w.text()).toContain('51.9 克碳水（米饭 200 克）')
    await w.find('.occ-item, .record-row').trigger('click')
    const grams = w.find('.record-form .f-grams')
    expect((grams.element as HTMLInputElement).value).toBe('200')
    await grams.setValue('150')
    await btn(w, '保存')!.trigger('click')
    await vi.waitFor(async () => expect((await useRepository().listMeals(0, NOW + 1e9))[0].totalCarbs).toBe(38.9), { timeout: 5000 })
    expect((await useRepository().listMeals(0, NOW + 1e9))[0].items[0]).toMatchObject({ grams: 150, portions: 1 })
  })
  for (const [label, carbs] of [['different total', 20], ['same total as the old one', 35.3]] as const) {
    it(`legacy gram meal switched to 选食物 saves the picked foods (${label})`, async () => {
      const pinia = await setup()
      await useRepository().saveMeal({ id: 'm1', time: at(5, 8, 10), items: [{ name: '手动记录', portions: 1, carbs }], totalCarbs: carbs, absorptionMin: 180 })
      const w = await mountPage(pinia)
      await w.find('.occ-item, .record-row').trigger('click')
      await w.find('.to-food').trigger('click')
      await w.find('.record-form input[type="search"]').setValue('可乐')
      await w.findAll('button.match').find(b => b.text().includes('可乐'))!.trigger('click')
      await btn(w, '保存')!.trigger('click')
      await vi.waitFor(async () => expect((await useRepository().listMeals(0, NOW + 1e9))[0].items[0].foodId).toBe('cola'), { timeout: 5000 })
      const m = (await useRepository().listMeals(0, NOW + 1e9))[0]
      expect(m.totalCarbs).toBe(35.3)
      expect(m.absorptionMin).toBeCloseTo(60, 6)
    })
  }
})

it('读取失败时不显示没有记录，用户能重试', async () => {
  const pinia = await setup()
  const repo = useRepository()
  await repo.saveBg({ id: 'b', time: NOW, value: 6.8, source: 'manual' })
  vi.spyOn(repo, 'listBg').mockRejectedValueOnce(new Error('读取失败'))
  const w = await mountPage(pinia)
  expect(w.text()).not.toContain('还没有记录')
  await btn(w, '重新读取')!.trigger('click')
  await settle()
  expect(w.text()).toContain('6.8 mmol/L')
  expect(w.text()).not.toContain('重新读取')
})

it('复盘时间按当时的试算显示，当前改成 3 小时不影响早先 2.5 小时的记录', async () => {
  const pinia = await setup()
  const repo = useRepository()
  const start = at(4, 20, 0)
  await repo.saveBg({ id: 'b', time: start, value: 8, source: 'trial' })
  await repo.saveTrial({
    id: 't', createdAt: start, bgId: 'b', prediction: [],
    review: { dueAt: at(4, 22, 30), actualBg: 7 },
  } as never)
  const w = await mountPage(pinia)
  expect(w.text()).toContain('2.5 小时后实际 7.0')
})

it('删除后重读失败，不再提供已删除记录的编辑按钮', async () => {
  const pinia = await setup()
  const repo = useRepository()
  await repo.saveBg({ id: 'old', time: NOW, value: 6.8, source: 'manual' })
  const w = await mountPage(pinia)
  vi.spyOn(repo, 'listTrials').mockRejectedValueOnce(new Error('重新读取失败'))
  await w.get('.item-delete').trigger('click')
  await settle()
  expect(w.text()).toContain('重新读取')
  expect(w.find('.item-edit').exists()).toBe(false)
  expect(await repo.listBg(0, NOW)).toEqual([])
})

it('关联手记按实测时刻展示，只算一次，改动后不沿用原数值', async () => {
  const pinia = await setup()
  const repo = useRepository()
  const start = at(4, 17, 0), measured = at(4, 19, 57)
  const b = { id: 'r', time: measured, value: 8.1, source: 'manual' as const }
  await repo.saveBg({ id: 'b', time: start, value: 8, source: 'trial' })
  await repo.saveBg(b)
  await repo.saveTrial({
    id: 't', createdAt: start, bgId: 'b', prediction: [{ t: start, bg: 8 }, { t: at(4, 20, 0), bg: 14 }],
    review: { dueAt: at(4, 20, 0), measuredAt: measured, bgId: 'r', actualBg: b.value },
  } as never)
  const w = await mountPage(pinia)
  expect(w.get('.day-sum').text()).toContain('血糖 2 次')
  expect(w.get('.occ-review').text()).toContain('19:57')
  expect(w.get('.occ-review').text()).toContain('13.9')
  expect(w.get('.occ-review').attributes('href')).toEqual('#/review?trial=t')
  await repo.saveBg({ ...b, value: 7 })
  const changed = await mountPage(pinia)
  expect(changed.get('.occ-review').text()).toContain('已修改或删除')
  expect(changed.get('.occ-review').text()).not.toContain('8.1')
  expect(changed.get('.day-sum').text()).toContain('血糖 2 次')
})

it('记录页补记已有的同一分钟同值血糖只保留一条', async () => {
  const pinia = await setup()
  const repo = useRepository()
  await repo.saveBg({ id: 'old', time: NOW, value: 6.8, source: 'manual' })
  const w = await mountPage(pinia)
  await btn(w, '补记')!.trigger('click')
  await btn(w, '血糖')!.trigger('click')
  await w.get('.f-bg').setValue('6.8')
  await w.get('.save-btn').trigger('click')
  await settle()
  expect(await repo.listBg(0, NOW)).toHaveLength(1)
})

it('未调整时间时保留手记的秒数，避免核对后原复盘失效', async () => {
  const pinia = await setup()
  const repo = useRepository()
  const time = NOW - 42632
  await repo.saveBg({ id: 'old', time, value: 6.8, source: 'manual' })
  const w = await mountPage(pinia)
  await w.get('.record-row').trigger('click')
  await w.get('.save-btn').trigger('click')
  await settle()
  expect((await repo.listBg(0, NOW))[0]?.time).toBe(time)
})

describe('血糖趋势', () => {
  const trendOn = (w: ReturnType<typeof mount>) => w.findAll('.trend-btn[aria-pressed="true"]').map(b => b.attributes('aria-label'))

  it('补记血糖时能选趋势，默认平稳，保存后列表里能看到', async () => {
    const pinia = await setup()
    const w = await mountPage(pinia)
    await btn(w, '补记')!.trigger('click')
    expect(w.find('.trend-btn').exists()).toBe(false) // 打针不问趋势
    await btn(w, '血糖')!.trigger('click')
    expect(trendOn(w)).toEqual(['平稳'])
    await w.get('.f-bg').setValue('6.8')
    await byLabel(w, '快速下降').trigger('click')
    await w.get('.save-btn').trigger('click')
    await vi.waitFor(() => expect(w.find('.record-row').text()).toContain('12:00 6.8 mmol/L 快降'), { timeout: 5000 })
    expect((await useRepository().listBg(0, NOW))[0]).toMatchObject({ value: 6.8, trend: 'downFast' })
    // 上一次选的趋势不能带到下一次补记
    await btn(w, '补记')!.trigger('click')
    await btn(w, '血糖')!.trigger('click')
    expect(trendOn(w)).toEqual(['平稳'])
  })

  it('修改血糖时带出原来的趋势，改完保存', async () => {
    const pinia = await setup()
    await seedTrendBg('up')
    const w = await mountPage(pinia)
    await w.get('.record-row').trigger('click')
    expect(trendOn(w)).toEqual(['上升'])
    await byLabel(w, '下降').trigger('click')
    await w.get('.save-btn').trigger('click')
    await vi.waitFor(async () => expect((await useRepository().listBg(0, NOW))[0]).toMatchObject({ value: 6.8, trend: 'down' }), { timeout: 5000 })
  })

  it('原来没记趋势的，不选就保持没记，不当成平稳', async () => {
    const pinia = await setup()
    await seedTrendBg()
    const w = await mountPage(pinia)
    await w.get('.record-row').trigger('click')
    expect(trendOn(w)).toEqual([])
    expect(w.get('.record-form').text()).toContain('没记过，可以不选')
    await w.get('.f-bg').setValue('7')
    await w.get('.save-btn').trigger('click')
    await vi.waitFor(async () => expect((await useRepository().listBg(0, NOW))[0]?.value).toBe(7), { timeout: 5000 })
    expect((await useRepository().listBg(0, NOW))[0]?.trend).toBeUndefined()
  })

  async function seedTrendBg(trend?: 'up') {
    await useRepository().saveBg({ id: 'b', time: at(5, 9, 0), value: 6.8, ...(trend ? { trend } : {}), source: 'manual' })
  }
})

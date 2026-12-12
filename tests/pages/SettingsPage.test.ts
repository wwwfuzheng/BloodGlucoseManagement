// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import { buildBackup } from '../../src/data/backup'
import { createAppRouter } from '../../src/router'
import { useProfileStore } from '../../src/stores/profile'
import SettingsPage from '../../src/pages/SettingsPage.vue'
import { DISCLAIMER } from '../../src/copy'
import { readFileSync } from 'node:fs'
import { dose, freshRepo } from '../helpers'

const ui = vi.hoisted(() => ({ confirm: vi.fn(), fail: vi.fn(), success: vi.fn(), dialog: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()),
  showConfirmDialog: ui.confirm, showFailToast: ui.fail, showSuccessToast: ui.success, showDialog: ui.dialog,
}))

async function setup() {
  setRepository(freshRepo())
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createAppRouter()
  const profile = useProfileStore()
  await profile.completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, 1000)
  const w = mount(SettingsPage, { global: { plugins: [pinia, router, Vant] } })
  await settle()
  return { w, profile, router }
}
type W = Awaited<ReturnType<typeof setup>>['w']
const settle = () => new Promise(r => setTimeout(r, 40)).then(() => flushPromises())
const field = (w: W, name: string) => w.find(`input[name="${name}"]`)
const btn = (w: W, text: string) => w.findAll('button').find(b => b.text().trim() === text)!
const click = async (w: W, text: string) => { await btn(w, text).trigger('click'); await settle() }
const open = async (w: W, title: string) => {
  await w.findAll('.van-collapse-item__title').find(t => t.text().startsWith(title))!.trigger('click')
  await settle()
}
async function feedFile(w: W, text: string) {
  const input = w.find('input[type="file"]')
  Object.defineProperty(input.element, 'files', { value: [new File([text], 'b.json')], configurable: true })
  await input.trigger('change')
  await settle()
}

beforeEach(() => {
  vi.unstubAllGlobals()
  for (const m of Object.values(ui)) m.mockReset()
  ui.confirm.mockResolvedValue('confirm')
})

describe('SettingsPage', () => {
  it('editing ICR creates a manual param version', async () => {
    const { w, profile } = await setup()
    await open(w, '计算系数')
    expect(w.text()).toContain('按习惯估算：碳水系数 12.5 · 敏感系数 2.5')
    await field(w, 'icr').setValue('11')
    await click(w, '保存系数')
    await settle()
    const list = await useRepository().listParamVersions()
    expect(list[0]).toMatchObject({ icr: 11, source: 'manual' })
    expect(profile.params).toMatchObject({ icr: 11, source: 'manual' })
    expect(w.findAll('.history li').length).toBe(2)
    expect(w.text()).toContain('手动设置')
  })

  it('rejects non-positive ICR', async () => {
    const { w } = await setup()
    await open(w, '计算系数')
    await field(w, 'icr').setValue('0')
    await click(w, '保存系数')
    expect(ui.fail).toHaveBeenCalled()
    expect((await useRepository().listParamVersions()).length).toBe(1)
  })

  it('invalid curve tweak is rejected with the validator message', async () => {
    const { w, profile } = await setup()
    await open(w, '高级：胰岛素曲线')
    await field(w, 'curve-aspart-tp').setValue('160')
    await w.find('[name="save-curve-aspart"]').trigger('click')
    await settle()
    expect(w.find('[data-test="curve-err-aspart"]').text()).toContain('峰值时间必须大于 0 且小于作用总时长的一半')
    expect(profile.profile!.curveOverrides).toEqual({})
    expect((await useRepository().getProfile())!.curveOverrides).toEqual({})
  })

  it('valid curve tweak saves, reset deletes the override; trapezoid keeps p=1440', async () => {
    const { w, profile } = await setup()
    await open(w, '高级：胰岛素曲线')
    await field(w, 'curve-aspart-tp').setValue('70')
    await w.find('[name="save-curve-aspart"]').trigger('click')
    await settle()
    await field(w, 'curve-glargineU300-r').setValue('400')
    await w.find('[name="save-curve-glargineU300"]').trigger('click')
    await settle()
    expect(profile.profile!.curveOverrides).toEqual({
      aspart: { type: 'exponential', tp: 70, td: 300 },
      glargineU300: { type: 'trapezoid', r: 400, p: 1440, e: 1840 },
    })
    await w.find('[name="reset-curve-aspart"]').trigger('click')
    await settle()
    expect(Object.keys(profile.profile!.curveOverrides)).toEqual(['glargineU300'])
  })

  it('target values: invalid ordering is rejected, valid saved', async () => {
    const { w, profile } = await setup()
    await open(w, '目标值')
    await field(w, 't-safeLow').setValue('5.8') // within 3.9–6.0 but above the band's low end
    await click(w, '保存目标值')
    expect(ui.fail).toHaveBeenCalledWith('目标值不合理')
    expect(profile.profile!.targets.safeLow).toBe(5)
    await field(w, 't-safeLow').setValue('5')
    await field(w, 't-hypo').setValue('4')
    await field(w, 't-high').setValue('11')
    await click(w, '保存目标值')
    expect(profile.profile!.targets).toMatchObject({ hypo: 4, high: 11 })
  })

  it('FR-I5 target bounds name the field and its range', async () => {
    const { w, profile } = await setup()
    await open(w, '目标值')
    const cases: [string, string, string][] = [
      ['t-hypo', '5.5', '低血糖线应在 3.0–4.5 之间'],
      ['t-hypo', '2.9', '低血糖线应在 3.0–4.5 之间'],
      ['t-safeLow', '6.5', '安全下限应在 3.9–6.0 之间'],
      ['t-bandLow', '3.5', '理想区间下界应在 4.0–12.0 之间'],
      ['t-bandHigh', '13', '理想区间上界应在 4.0–12.0 之间'],
      ['t-target', '9', '目标血糖应在理想区间内（5.5–7.8）'],
      ['t-high', '20', '高血糖线应在 8.0–15.0 之间'],
    ]
    for (const [name, value, message] of cases) {
      const before = (field(w, name).element as HTMLInputElement).value
      await field(w, name).setValue(value)
      await click(w, '保存目标值')
      expect(ui.fail).toHaveBeenLastCalledWith(message)
      await field(w, name).setValue(before)
    }
    expect(profile.profile!.targets).toMatchObject({ hypo: 3.9, safeLow: 5, bandLow: 5.5, bandHigh: 7.8, target: 6.5, high: 10 })
  })

  it('FR-I5 ICR/ISF bounds', async () => {
    const { w } = await setup()
    await open(w, '计算系数')
    await field(w, 'icr').setValue('1.5')
    await click(w, '保存系数')
    expect(ui.fail).toHaveBeenLastCalledWith('ICR 应在 2–50 之间')
    await field(w, 'icr').setValue('12')
    await field(w, 'isf').setValue('11')
    await click(w, '保存系数')
    expect(ui.fail).toHaveBeenLastCalledWith('ISF 应在 0.5–10 之间')
    expect((await useRepository().listParamVersions()).length).toBe(1)
  })

  it('FR-I5 ICR/ISF more than 2x away from the habit estimate asks first', async () => {
    const { w, profile } = await setup() // estimate ICR 12.5 / ISF 2.5
    await open(w, '计算系数')
    await field(w, 'isf').setValue('6')
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '保存系数')
    expect(ui.confirm).toHaveBeenLastCalledWith({ message: '敏感系数 与按习惯估算的 2.5 相差较大，确定吗？' })
    expect((await useRepository().listParamVersions()).length).toBe(1)
    await click(w, '保存系数')
    expect(profile.params).toMatchObject({ isf: 6, source: 'manual' })
    ui.confirm.mockClear()
    await field(w, 'isf').setValue('2.5')
    await field(w, 'icr').setValue('6')
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '保存系数')
    expect(ui.confirm).toHaveBeenLastCalledWith({ message: '碳水系数 与按习惯估算的 12.5 相差较大，确定吗？' })
    expect(profile.params).toMatchObject({ isf: 6 })
    ui.confirm.mockClear()
    await field(w, 'icr').setValue('25') // exactly 2x: no question
    await click(w, '保存系数')
    expect(ui.confirm).not.toHaveBeenCalled()
    expect(profile.params).toMatchObject({ icr: 25, isf: 2.5 })
  })

  it('FR-I5 max bolus 1–50', async () => {
    const { w, profile } = await setup()
    await open(w, '用药与习惯')
    for (const v of ['0.5', '51']) {
      await field(w, 'maxBolus').setValue(v)
      await click(w, '保存用药与习惯')
      expect(ui.fail).toHaveBeenLastCalledWith('单次短效上限应在 1–50 之间')
    }
    expect(profile.profile!.maxBolus).toBe(15)
  })

  it('turning calibration off asks for confirmation', async () => {
    const { w, profile } = await setup()
    await open(w, '目标值')
    ui.confirm.mockRejectedValueOnce('cancel')
    await w.find('.van-switch').trigger('click')
    await settle()
    expect(profile.profile!.calibrationMode).toBe(true)
    await w.find('.van-switch').trigger('click')
    await settle()
    expect(ui.confirm).toHaveBeenCalledTimes(2)
    expect(profile.profile!.calibrationMode).toBe(false)
  })

  it('habits: basal units must be > 0; saving updates profile', async () => {
    const { w, profile } = await setup()
    await open(w, '用药与习惯')
    await field(w, 'basalUnits').setValue('0')
    await click(w, '保存用药与习惯')
    expect(ui.fail).toHaveBeenCalledWith('长效单位必须大于 0')
    expect(profile.profile!.basalHabit.unitsPerDose).toBe(20)
    await field(w, 'basalUnits').setValue('18')
    await field(w, 'maxBolus').setValue('12')
    await click(w, '保存用药与习惯')
    expect(profile.profile).toMatchObject({ maxBolus: 12 })
    expect(profile.profile!.basalHabit.unitsPerDose).toBe(18)
  })

  it('custom foods: add, edit, delete; staples toggle', async () => {
    const { w, profile } = await setup()
    await open(w, '食物')
    await field(w, 'food-name').setValue('燕麦')
    await field(w, 'food-unit').setValue('碗')
    await field(w, 'food-carbs').setValue('0')
    await click(w, '添加食物')
    expect(profile.customFoods.length).toBe(0)
    await field(w, 'food-carbs').setValue('27')
    await click(w, '添加食物')
    expect(profile.customFoods).toHaveLength(1)
    expect(profile.customFoods[0]).toMatchObject({ name: '燕麦', carbsPerPortion: 27, absorptionMin: 180, builtin: false })
    await click(w, '编辑')
    await field(w, 'food-carbs').setValue('30')
    await click(w, '保存修改')
    expect(profile.customFoods).toHaveLength(1)
    expect(profile.customFoods[0]!.carbsPerPortion).toBe(30)
    expect(await useRepository().listCustomFoods()).toHaveLength(1)
    await click(w, '删除')
    expect(await useRepository().listCustomFoods()).toHaveLength(0)
    expect(profile.customFoods).toHaveLength(0)
  })

  it('custom foods: very fast tier and the 快速升糖 category', async () => {
    const { w, profile } = await setup()
    await open(w, '食物')
    const select = w.find('select.cat')
    expect(select.findAll('option').map(o => o.text())[0]).toBe('快速升糖')
    expect(w.findAll('.van-radio').map(r => r.text())[0]).toBe('很快（约 1 小时）')
    await field(w, 'food-name').setValue('我的葡萄糖片')
    await field(w, 'food-unit').setValue('片')
    await field(w, 'food-carbs').setValue('4')
    await select.setValue('快速升糖')
    await w.findAll('.van-radio').find(r => r.text() === '很快（约 1 小时）')!.trigger('click')
    await click(w, '添加食物')
    expect(profile.customFoods[0]).toMatchObject({ name: '我的葡萄糖片', absorptionMin: 60, category: '快速升糖' })
    await click(w, '编辑')
    expect((select.element as HTMLSelectElement).value).toBe('快速升糖')
  })

  it('custom food aliases: split, dedupe, save, prefill on edit, empty clears', async () => {
    const { w, profile } = await setup()
    await open(w, '食物')
    await field(w, 'food-name').setValue('地三鲜')
    await field(w, 'food-unit').setValue('份')
    await field(w, 'food-carbs').setValue('20')
    await field(w, 'food-aliases').setValue(' 土豆，茄子,青椒、茄子  土豆 ')
    await click(w, '添加食物')
    expect(profile.customFoods[0]!.aliases).toEqual(['土豆', '茄子', '青椒'])
    await click(w, '编辑')
    expect((field(w, 'food-aliases').element as HTMLInputElement).value).toBe('土豆、茄子、青椒')
    await field(w, 'food-aliases').setValue('')
    await click(w, '保存修改')
    expect(profile.customFoods[0]!.aliases).toBeUndefined()
  })

  it('backup interval must be an integer >= 1; review delay saves', async () => {
    const { w, profile } = await setup()
    await open(w, '复盘与备份')
    await field(w, 'backupInterval').setValue('0.5')
    await click(w, '保存提醒间隔')
    expect(ui.fail).toHaveBeenCalled()
    expect(profile.profile!.backupIntervalDays).toBe(7)
    await field(w, 'backupInterval').setValue('3')
    await click(w, '保存提醒间隔')
    expect(profile.profile!.backupIntervalDays).toBe(3)
    await w.findAll('.van-radio').find(r => r.text() === '210 分钟')!.trigger('click')
    await settle()
    expect(profile.profile!.reviewDelayMin).toBe(210)
  })

  it('importing a bad file shows the error and keeps data', async () => {
    const { w } = await setup()
    await open(w, '复盘与备份')
    await useRepository().saveDose(dose('keep'))
    await feedFile(w, '{oops')
    expect(ui.fail).toHaveBeenCalledWith('不是有效的备份文件')
    expect((await useRepository().listDoses(0, Infinity)).map(d => d.id)).toEqual(['keep'])
  })

  it('importing a newer-version backup is rejected and keeps data', async () => {
    const { w } = await setup()
    await open(w, '复盘与备份')
    await useRepository().saveDose(dose('keep'))
    await feedFile(w, JSON.stringify({ app: 'bg-trial', schemaVersion: 99, exportedAt: 1, data: {} }))
    expect(ui.fail).toHaveBeenCalledWith('备份来自更新版本的应用，请先升级')
    expect((await useRepository().listDoses(0, Infinity)).map(d => d.id)).toEqual(['keep'])
  })

  it('import: replace needs both confirmations, then reloads', async () => {
    const { w } = await setup()
    await open(w, '复盘与备份')
    const repo = useRepository()
    await repo.saveDose(dose('inBackup'))
    const file = await buildBackup(repo, 5)
    await repo.deleteDose('inBackup')
    await repo.saveDose(dose('local'))
    ui.confirm.mockResolvedValueOnce('confirm') // 覆盖
    await feedFile(w, JSON.stringify(file))
    expect(ui.confirm.mock.calls[0]![0]).toMatchObject({ confirmButtonText: '覆盖', cancelButtonText: '合并' })
    expect(ui.confirm.mock.calls[1]![0].message).toBe('导入会覆盖当前数据，确定吗？')
    expect(ui.success).toHaveBeenCalledWith('导入成功')
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['inBackup'])
  })

  it('import: merge keeps local data; declining the final confirm imports nothing', async () => {
    const { w } = await setup()
    await open(w, '复盘与备份')
    const repo = useRepository()
    await repo.saveDose(dose('inBackup'))
    const file = await buildBackup(repo, 5)
    await repo.deleteDose('inBackup')
    await repo.saveDose(dose('local'))
    ui.confirm.mockRejectedValueOnce('cancel') // 合并
    ui.confirm.mockRejectedValueOnce('cancel') // final: no
    await feedFile(w, JSON.stringify(file))
    expect(ui.confirm.mock.calls[1]![0].message).toBe('导入会合并当前数据，确定吗？')
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['local'])
    ui.confirm.mockRejectedValueOnce('cancel')
    ui.confirm.mockResolvedValueOnce('confirm')
    await feedFile(w, JSON.stringify(file))
    expect((await repo.listDoses(0, Infinity)).map(d => d.id).sort()).toEqual(['inBackup', 'local'])
  })

  it('export marks lastBackupAt only after delivery', async () => {
    const { w } = await setup()
    await open(w, '复盘与备份')
    const share = vi.fn().mockRejectedValueOnce(new DOMException('x', 'AbortError')).mockResolvedValueOnce(undefined)
    vi.stubGlobal('navigator', { canShare: () => true, share, storage: undefined })
    await click(w, '导出备份')
    expect((await useRepository().getMeta()).lastBackupAt).toBeUndefined()
    await click(w, '导出备份')
    expect((await useRepository().getMeta()).lastBackupAt).toBeTypeOf('number')
    vi.unstubAllGlobals()
  })

  it('disclaimer view shows the shared text; rerun wizard confirms then navigates', async () => {
    const { w, router } = await setup()
    await open(w, '其他')
    await w.findAll('.van-cell').find(c => c.text().includes('查看免责声明'))!.trigger('click')
    expect(ui.dialog.mock.calls[0]![0].message).toBe(DISCLAIMER)
    ui.confirm.mockRejectedValueOnce('cancel')
    const rerun = () => w.findAll('.van-cell').find(c => c.text().includes('重新运行设置向导'))!.trigger('click')
    await rerun(); await settle()
    expect(router.currentRoute.value.path).not.toBe('/setup')
    await rerun(); await settle()
    expect(router.currentRoute.value.path).toBe('/setup')
  })

  it('group summaries are human readable', async () => {
    const { w } = await setup()
    const t = w.text()
    expect(t).toContain('1 单位抵 12.5 克碳水 · 降 2.5')
    expect(t).toContain('目标 6.5 · 安全下限 5.0')
    expect(t).toContain('门冬 + 来优时 08:00 × 20')
    expect(t).toContain('常吃：米饭、馒头')
    expect(t).toContain('复盘 3 小时后 · 每 7 天提醒备份')
  })

  it('plain-language labels', async () => {
    const { w } = await setup()
    await open(w, '计算系数')
    expect(w.text()).toContain('碳水系数：1 单位胰岛素抵多少克碳水')
    expect(w.text()).not.toContain('ICR（')
    expect(w.text()).not.toContain('ICR')
    expect(w.text()).not.toContain('ISF')
    await open(w, '高级：胰岛素曲线')
    expect(w.text()).toContain('一般不需要改，除非医生或说明书给了不同的数值')
    expect(w.text()).toContain('起效到最强（分钟）')
    expect(w.text()).toContain('平台持续到 24 小时（固定）')
  })

  it('validation toast still appears from a collapsed-then-expanded group', async () => {
    const { w } = await setup()
    await open(w, '计算系数')
    await open(w, '计算系数')
    await open(w, '计算系数')
    await field(w, 'isf').setValue('0.2')
    await click(w, '保存系数')
    expect(ui.fail).toHaveBeenLastCalledWith('ISF 应在 0.5–10 之间')
  })

  it('staples popup edits the selection', async () => {
    const { w, profile } = await setup()
    await open(w, '食物')
    await click(w, '修改')
    await w.findAll('.van-checkbox').find(c => c.text().startsWith('面条'))!.trigger('click')
    await settle()
    await click(w, '完成')
    expect(profile.profile!.stapleFoodIds).toContain('noodles')
    expect(w.findAll('.van-tag').some(t => t.text().startsWith('面条'))).toBe(true)
  })

  it('staples popup search also matches aliases', async () => {
    const { w, profile } = await setup()
    await useRepository().saveFood({ id: 'al', name: '某主食', unit: '份', portionDesc: '每份', carbsPerPortion: 10, absorptionMin: 180, builtin: false, category: '主食', aliases: ['测试别名甲'] })
    await profile.reloadFoods()
    await open(w, '食物')
    await click(w, '修改')
    // an alias no builtin food carries, so only the custom food can match, and only through its alias
    await w.find('.popup input[type="search"]').setValue('测试别名甲')
    await settle()
    expect(w.findAll('.van-checkbox').map(c => c.text())).toEqual(['某主食'])
  })

  it('staples popup lists only 主食', async () => {
    const { w } = await setup()
    await open(w, '食物')
    await click(w, '修改')
    const names = w.findAll('.van-checkbox').map(c => c.text())
    expect(names.some(n => n.startsWith('米饭'))).toBe(true)
    expect(names.some(n => n.startsWith('苹果'))).toBe(false)
    expect(names.some(n => n.startsWith('纯牛奶'))).toBe(false)
  })

  it('staples popup keeps already-selected non-主食 staples visible and untickable', async () => {
    const { w, profile } = await setup()
    const base = { unit: '份', portionDesc: '每份', carbsPerPortion: 10, absorptionMin: 180 as const, builtin: false }
    await useRepository().saveFood({ ...base, id: 'old', name: '旧主食' })
    await useRepository().saveFood({ ...base, id: 'fr', name: '怪水果', category: '水果' })
    await useRepository().saveFood({ ...base, id: 'other', name: '没选的水果', category: '水果' })
    await profile.reloadFoods()
    await profile.updateProfile({ stapleFoodIds: ['old', 'fr'] })
    await open(w, '食物')
    await click(w, '修改')
    const boxes = () => w.findAll('.van-checkbox').map(c => c.text())
    expect(boxes()).toContain('旧主食'); expect(boxes()).toContain('怪水果'); expect(boxes()).not.toContain('没选的水果')
    for (const n of ['旧主食', '怪水果'])
      await w.findAll('.van-checkbox').find(c => c.text() === n)!.trigger('click')
    await settle()
    await click(w, '完成')
    expect(profile.profile!.stapleFoodIds).toEqual([])
  })

  it('unsaved curve edits survive saving another group', async () => {
    const { w } = await setup()
    await open(w, '高级：胰岛素曲线')
    await open(w, '目标值')
    await field(w, 'curve-aspart-tp').setValue('77')
    await click(w, '保存目标值')
    expect((field(w, 'curve-aspart-tp').element as HTMLInputElement).value).toBe('77')
  })

  it('staples popup stays open when saving fails', async () => {
    const { w, profile } = await setup()
    await open(w, '食物')
    await click(w, '修改')
    await w.findAll('.van-checkbox').find(c => c.text().startsWith('面条'))!.trigger('click')
    vi.spyOn(profile, 'updateProfile').mockRejectedValueOnce(new Error('boom'))
    await click(w, '完成')
    expect(ui.fail).toHaveBeenCalledWith('boom')
    expect(w.find('.van-popup').isVisible()).toBe(true)
    expect(profile.profile!.stapleFoodIds).not.toContain('noodles')
  })

  it('collapse title styling does not leak onto field labels', async () => {
    const { w } = await setup()
    await open(w, '计算系数')
    const label = w.findAll('.van-field__label').find(l => l.text().startsWith('碳水系数'))!
    expect(label.element.closest('.van-collapse-item__title')).toBeNull()
    const css = readFileSync('src/pages/SettingsPage.vue', 'utf8').split('<style')[1]!
    const selectors = [...css.matchAll(/^\s*(\.groups[^{]*)\{/gm)].map(m => m[1]!)
    expect(selectors.length).toBeGreaterThan(0)
    for (const sel of selectors.filter(x => x.includes('.van-cell'))) expect(sel).toContain('.van-collapse-item__title')
  })

  it('only one group is open at a time', async () => {
    const { w } = await setup()
    const expanded = () => w.findAll('.van-collapse-item__title--expanded').map(t => t.find('.van-cell__title').text())
    await open(w, '计算系数')
    expect(expanded()).toEqual(['计算系数'])
    await open(w, '目标值')
    expect(expanded()).toEqual(['目标值'])
    await open(w, '目标值')
    expect(expanded()).toEqual([])
  })

  it('an open group header is visually distinct from its content', () => {
    const css = readFileSync('src/pages/SettingsPage.vue', 'utf8')
    expect(css).toMatch(/\.van-collapse-item__title--expanded\)\s*\{[^}]*background/)
    expect(css).toMatch(/\.van-collapse-item__content\)\s*\{[^}]*background/)
  })
  it('exercise effect setting saves and reloads', async () => {
    const { w, profile } = await setup()
    await open(w, '用药与习惯')
    expect(btn(w, '一般').classes()).toContain('on')
    await click(w, '偏大')
    expect(profile.profile?.exerciseLevel).toBe('high')
    expect(profile.exerciseScale).toBe(1.5)
    expect(ui.success).toHaveBeenCalled()
    const w2 = mount(SettingsPage, { global: { plugins: [getActivePinia()!, createAppRouter(), Vant] } })
    await settle()
    await open(w2, '用药与习惯')
    expect(btn(w2, '偏大').classes()).toContain('on')
    expect(btn(w2, '一般').classes()).not.toContain('on')
  })
})

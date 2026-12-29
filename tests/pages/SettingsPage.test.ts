// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository, useRepository } from '../../src/data/repo'
import { buildBackup } from '../../src/data/backup'
import { createAppRouter } from '../../src/router'
import { useProfileStore } from '../../src/stores/profile'
import { useRecordsStore } from '../../src/stores/records'
import { useCgmStore } from '../../src/stores/cgm'
import { useTrialStore } from '../../src/stores/trial'
import { useCalibrateStore } from '../../src/stores/calibrate'
import { useLocalDataStore } from '../../src/stores/localData'
import App from '../../src/App.vue'
import SettingsPage from '../../src/pages/SettingsPage.vue'
import { DISCLAIMER } from '../../src/copy'
import { readFileSync } from 'node:fs'
import type { DawnRise } from '../../src/engine/types'
import { candidateKey } from '../../src/ui/candidate'
import { dose, freshRepo, saveDawnVersion } from '../helpers'

const ui = vi.hoisted(() => ({ confirm: vi.fn(), fail: vi.fn(), success: vi.fn(), dialog: vi.fn() }))
vi.mock('vant', async (orig) => ({
  ...(await orig<typeof import('vant')>()),
  showConfirmDialog: ui.confirm, showFailToast: ui.fail, showSuccessToast: ui.success, showDialog: ui.dialog,
}))

const NOW = new Date(2026, 11, 22, 15).getTime()

async function setup(withHistory = false) {
  setRepository(freshRepo())
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createAppRouter()
  const profile = useProfileStore()
  await profile.completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, 1000)
  if (withHistory) {
    const repo = useRepository()
    await repo.saveDose(dose('d', NOW - 100))
    await repo.saveTrial({
      id: 't', createdAt: NOW - 100, paramVersionId: profile.params!.id, targets: { ...profile.targets },
      form: { bg: 8, insulinId: 'aspart', trend: 'flat', units: 4, mealOffsetMin: 0, absorptionMin: 180 },
      warnings: [], prediction: [], review: { dueAt: NOW }, doseId: 'd',
    })
    await repo.saveCalibTest({ id: 'c', kind: 'basal', insulinId: 'aspart', startedAt: NOW, dueAt: NOW + 100, startBg: 6, status: 'running' })
    await repo.saveMeta({ key: 'meta', schemaVersion: 3, basalReminderDismissedOn: '2026-12-22' })
    await repo.putCgm([{ time: NOW, value: 8 }])
    await useCgmStore().load(NOW)
    await useCalibrateStore().load(NOW)
    await useTrialStore().loadMeta()
    useTrialStore().setBg(8, NOW)
    await router.push('/settings')
  }
  const w = mount(withHistory ? App : SettingsPage, { global: { plugins: [pinia, router, Vant] } })
  await settle()
  return { w, profile, router }
}
type W = Awaited<ReturnType<typeof setup>>['w']
const settle = () => new Promise(r => setTimeout(r, 40)).then(() => flushPromises())
const field = (w: W, name: string) => w.find(`input[name="${name}"]`)
const btn = (w: W, text: string) => w.findAll('button').find(b => b.text().trim() === text)!
const click = async (w: W, text: string) => { await btn(w, text).trigger('click'); await settle() }
const open = async (w: W, title: string) => {
  const heading = w.findAll('.van-collapse-item__title').find(t => t.text().startsWith(title))
  expect(heading, title).toBeDefined()
  await heading!.trigger('click')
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
enableAutoUnmount(afterEach)
afterEach(() => { vi.useRealTimers() })

describe('本机数据管理', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
  const badge = '.van-tabbar-item .van-badge'

  it('清理前可直接转到备份，注明 iPhone 存储区别及备份不含导入读数', async () => {
    const { w } = await setup(true)
    await open(w, '本机数据管理')
    expect(w.text()).toContain('Safari')
    expect(w.text()).toContain('主屏幕')
    expect(w.text()).toContain('不含')
    expect(w.text()).toContain('血糖仪')
    await click(w, '去备份')
    expect(w.get('.van-collapse-item__title--expanded').text()).toContain('复盘与备份')
    expect(btn(w, '导出备份')).toBeDefined()
    expect(await useRepository().getTrial('t')).toBeDefined()
  })

  it.each(['保留设置清记录', '全部清空重来'])('%s 的任一步取消都不改存储、角标、草稿和路由', async label => {
    const { w, router, profile } = await setup(true)
    await open(w, '本机数据管理')
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, label)
    expect(ui.confirm).toHaveBeenCalledTimes(1)
    ui.confirm.mockResolvedValueOnce('confirm').mockRejectedValueOnce('cancel')
    await click(w, label)
    expect(ui.confirm).toHaveBeenCalledTimes(3)
    const [first, second] = ui.confirm.mock.calls.slice(1).map(c => c[0])
    expect(first.confirmButtonText).not.toBe(second.confirmButtonText)
    expect(first.message).toContain('备份')
    expect(second.message).toContain('无法撤销')
    expect(second.message).toContain('预测')
    expect(await useRepository().getTrial('t')).toBeDefined()
    expect(await useRepository().getProfile()).toBeDefined()
    expect(profile.isSetup).toBe(true)
    expect(useTrialStore().form.bg).toBe(8)
    expect(w.get(badge).text()).toBe('1')
    expect(router.currentRoute.value.path).toBe('/settings')
  })

  it.each(['保留设置清记录', '全部清空重来'])('%s 清掉历史缓存和草稿，只有全清才回首次设置', async label => {
    const { w, router, profile } = await setup(true)
    expect(w.get(badge).text()).toBe('1')
    expect(useCalibrateStore().running?.id).toBe('c')
    expect(useRecordsStore().doses).toHaveLength(1)
    expect(useCgmStore().points).toHaveLength(1)
    expect(useTrialStore().basalDismissedOn).toBe('2026-12-22')
    await open(w, '本机数据管理')
    await click(w, label)
    expect(ui.confirm).toHaveBeenCalledTimes(2)
    expect(await useRepository().listTrials()).toEqual([])
    expect(useRecordsStore().doses).toEqual([])
    expect(useCgmStore().points).toEqual([])
    expect(useCalibrateStore().running).toBeUndefined()
    expect(useCalibrateStore().basalDismissedOn).toBeUndefined()
    expect(useTrialStore().form.bg).toBeUndefined()
    expect(useTrialStore().basalDismissedOn).toBeUndefined()
    expect(w.find(badge).exists()).toBe(false)
    const keep = label === '保留设置清记录'
    expect(profile.isSetup).toBe(keep)
    expect(profile.params?.icr).toBe(keep ? 12.5 : undefined)
    expect(router.currentRoute.value.path).toBe(keep ? '/settings' : '/setup')
    if (!keep) {
      await router.push('/records')
      expect(router.currentRoute.value.path).toBe('/setup')
    }
  })

  it('清理失败不清空缓存或跳转，能重试', async () => {
    const { w, router } = await setup(true)
    await open(w, '本机数据管理')
    vi.spyOn(useRepository(), 'clearLocalData').mockRejectedValueOnce(new Error('失败'))
    await click(w, '全部清空重来')
    expect(ui.fail).toHaveBeenCalled()
    expect(ui.success).not.toHaveBeenCalled()
    expect(w.get(badge).text()).toBe('1')
    expect(useTrialStore().form.bg).toBe(8)
    expect(router.currentRoute.value.path).toBe('/settings')
    await click(w, '全部清空重来')
    expect(await useRepository().getProfile()).toBeUndefined()
  })

  it('覆盖导入后立即刷新待复盘角标和历史，丢弃旧试算草稿和校准缓存', async () => {
    const { w } = await setup(true)
    await open(w, '复盘与备份')
    const file = await buildBackup(useRepository(), NOW)
    file.data.trials = []
    file.data.doses = [dose('new', NOW)]
    file.data.calibTests = []
    expect(w.get(badge).text()).toBe('1')
    await feedFile(w, JSON.stringify(file))
    expect(w.find(badge).exists()).toBe(false)
    expect(useRecordsStore().doses.map(d => d.id)).toEqual(['new'])
    expect(useTrialStore().form.bg).toBeUndefined()
    expect(useCalibrateStore().running).toBeUndefined()
  })

  it.each([
    ['清理', 1, 'popstate'], ['清理', 2, 'unmount'],
    ['导入', 1, 'popstate'], ['导入', 2, 'unmount'],
  ] as const)('%s 第 %i 次确认时 %s 解除锁定，迟到的弹窗结果失效', async (operation, step, event) => {
    const { w } = await setup(true)
    const repo = useRepository()
    const local = useLocalDataStore()
    const pending = Promise.withResolvers<string>()
    if (step === 2) ui.confirm.mockResolvedValueOnce('confirm')
    ui.confirm.mockReturnValueOnce(pending.promise)
    if (operation === '清理') {
      await open(w, '本机数据管理')
      await click(w, '全部清空重来')
    } else {
      const backup = await buildBackup(repo, NOW)
      backup.data.doses = [dose('imported', NOW)]
      await open(w, '复盘与备份')
      await feedFile(w, JSON.stringify(backup))
    }
    expect(local.busy).toBe(true)
    if (event === 'popstate') window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    else w.unmount()
    await settle()
    expect(local.busy).toBe(false)
    if (operation === '导入' && step === 1) pending.reject('cancel')
    else pending.resolve('confirm')
    await settle()
    expect(ui.confirm).toHaveBeenCalledTimes(step)
    expect(ui.success).not.toHaveBeenCalled()
    expect((await repo.listDoses(0, Infinity)).map(d => d.id)).toEqual(['d'])
    if (event === 'popstate') {
      if (operation === '清理') await click(w, '去备份')
      expect(btn(w, '导出备份').attributes('disabled')).toBeUndefined()
      expect(btn(w, '导入备份').attributes('disabled')).toBeUndefined()
    }
  })

  it('导入选择框异常关闭不能当作主动点了合并', async () => {
    const { w } = await setup(true)
    const file = await buildBackup(useRepository(), NOW)
    file.data.doses = [dose('new', NOW)]
    ui.confirm.mockRejectedValueOnce('close')
    await open(w, '复盘与备份')
    await feedFile(w, JSON.stringify(file))
    expect((await useRepository().listDoses(0, Infinity)).map(d => d.id)).toEqual(['d'])
    expect(ui.confirm).toHaveBeenCalledTimes(1)
  })

  it.each(['getProfile', 'getParamVersion', 'listDoses'] as const)('导入成功但 %s 失败时停用旧设置，可仅重读已导入数据', async method => {
    const { w, profile } = await setup(true)
    const repo = useRepository()
    const file = await buildBackup(repo, NOW)
    file.data.paramVersions[0]!.icr = 9
    file.data.profile!.maxBolus = 12
    file.data.doses = [dose('new', NOW)]
    await open(w, '复盘与备份')
    vi.spyOn(repo, method).mockRejectedValueOnce(new Error('读取失败'))
    await feedFile(w, JSON.stringify(file))
    expect((await repo.getProfile())?.maxBolus).toBe(12)
    expect(profile.loaded).toBe(false)
    expect(profile.isSetup).toBe(false)
    expect(profile.profile).toBeUndefined()
    expect(profile.params).toBeUndefined()
    expect(w.find('.van-collapse').exists()).toBe(false)
    expect(w.get('[role="alert"]').text()).toContain('已导入')
    expect(ui.success).not.toHaveBeenCalled()
    await repo.saveDose(dose('later', NOW + 1))
    await click(w, '重新读取')
    expect(w.find('[role="alert"]').exists()).toBe(false)
    expect(profile.loaded).toBe(true)
    expect(profile.params?.icr).toBe(9)
    expect(profile.profile?.maxBolus).toBe(12)
    expect(useRecordsStore().doses.map(d => d.id)).toEqual(['new', 'later'])
    expect(w.text()).toContain('1 单位抵 9 克碳水')
  })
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
    expect(ui.confirm).not.toHaveBeenCalled() // 前后都没有早餐系数，不多弹窗
    expect(profile.params).toMatchObject({ icr: 11, source: 'manual' })
    expect(w.findAll('.history li').length).toBe(2)
    expect(w.text()).toContain('手动设置')
  })

  it('计算系数先说明两个系数的意思，保存后跟着变', async () => {
    const { w } = await setup()
    await open(w, '计算系数')
    expect(w.get('.param-meaning').text()).toContain('1 单位短效大约能抵 12.5 克碳水')
    await field(w, 'icr').setValue('11')
    expect(w.get('.param-meaning').text()).toContain('12.5') // 没保存就还是现在用的
    await click(w, '保存系数')
    await settle()
    expect(w.get('.param-meaning').text()).toContain('1 单位短效大约能抵 11 克碳水')
  })

  it('先核对再恢复为新版本，失败时保留当前版本和历史', async () => {
    const { w, profile } = await setup()
    const first = profile.params!
    await open(w, '计算系数')
    await field(w, 'icr').setValue('11')
    await click(w, '保存系数')
    const active = profile.params!.id
    ui.confirm.mockRejectedValueOnce('cancel')
    await click(w, '恢复此版本')
    expect(ui.confirm.mock.lastCall![0].message).toContain('医生')
    expect(profile.params!.id).toBe(active)
    vi.spyOn(useRepository(), 'saveProfile').mockRejectedValueOnce(new Error('disk'))
    await click(w, '恢复此版本')
    expect(profile.params!.id).toBe(active)
    expect(await useRepository().listParamVersions()).toHaveLength(2)
    await click(w, '恢复此版本')
    expect(profile.params!.id).not.toBe(first.id)
    expect(profile.params).toMatchObject({ restoredFrom: first.id, icr: first.icr, isf: first.isf })
    expect(await useRepository().listParamVersions()).toHaveLength(3)
    expect((field(w, 'icr').element as HTMLInputElement).value).toBe(String(first.icr))
  })

  it('保存系数沿用现在的早餐系数，恢复历史版本用那一版的早餐系数', async () => {
    const { w, profile } = await setup()
    await profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: 9 }, 2000)
    const withBreakfast = profile.params!
    await open(w, '计算系数')
    await field(w, 'icr').setValue('11')
    await click(w, '保存系数')
    expect(profile.params).toMatchObject({ icr: 11, icrBreakfast: 9 })
    const restore = async (id: string) => {
      const list = await useRepository().listParamVersions() // 新→旧，和页面上的顺序一致
      const row = w.findAll('.history li')[list.findIndex(v => v.id === id)]!
      await row.get('button').trigger('click')
      await settle()
    }
    const first = (await useRepository().listParamVersions()).at(-1)!
    await restore(first.id)
    expect(profile.params).toMatchObject({ restoredFrom: first.id })
    expect(profile.params!.icrBreakfast).toBeUndefined()
    await restore(withBreakfast.id)
    expect(profile.params).toMatchObject({ restoredFrom: withBreakfast.id, icr: 12.5, icrBreakfast: 9 })
  })

  describe('早餐碳水系数', () => {
    const lines = () => (ui.confirm.mock.lastCall![0].message as string).split('\n')
    async function openParams(icrBreakfast?: number) {
      const ctx = await setup() // 估算 12.5 / 2.5
      if (icrBreakfast !== undefined) await ctx.profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast }, 2000)
      await open(ctx.w, '计算系数')
      return ctx
    }
    const breakfast = (w: W) => field(w, 'icrBreakfast').element as HTMLInputElement
    const count = async () => (await useRepository().listParamVersions()).length

    it('选填项写明时段，留空的意思，链接到推荐，并提醒以前改小过的全天系数', async () => {
      const { w } = await openParams()
      expect(w.text()).toContain('早餐碳水系数（选填，04:00–10:59 吃的）')
      expect(w.text()).toContain('留空就和全天一样。')
      expect(w.text()).toContain('如果以前为了早餐把全天的数改小过，请和医生商量要不要改回去。')
      const link = w.findAll('a').find(a => a.text() === '不知道填多少？看推荐')!
      expect(link.attributes('href')).toContain('/review?tab=params')
      expect(breakfast(w).value).toBe('')
    })

    it('新填时弹窗写明系数和剂量变化；取消不新建版本，确认后各处都写出来', async () => {
      const { w, profile } = await openParams()
      await field(w, 'icrBreakfast').setValue('9')
      ui.confirm.mockRejectedValueOnce('cancel')
      await click(w, '保存系数')
      expect(lines()).toEqual([
        '碳水系数 12.5 → 12.5', '敏感系数 2.5 → 2.5', '早餐碳水系数 12.5（和全天一样）→ 9',
        '同样吃 45 克碳水，早餐短效从约 3.6 单位变成约 5 单位。', '请先和医生核对。',
      ])
      expect(await count()).toBe(1)
      await click(w, '保存系数')
      expect(profile.params).toMatchObject({ icr: 12.5, icrBreakfast: 9 })
      expect(await count()).toBe(2)
      expect(breakfast(w).value).toBe('9')
      expect(w.text()).toContain('1 单位抵 12.5 克碳水（早餐 9）· 降 2.5')
      expect(w.get('.history li').text()).toContain('碳水系数 12.5 · 早餐 9 · 敏感系数 2.5')
      expect(w.get('.param-meaning').text()).toContain('早餐碳水系数')
    })

    it('比全天多打超过四成时多一句', async () => {
      const { w } = await openParams()
      const warn = '比全天多打了四成以上，请再核对一遍'
      ui.confirm.mockRejectedValue('cancel')
      await field(w, 'icrBreakfast').setValue('9')
      await click(w, '保存系数')
      expect(ui.confirm.mock.lastCall![0].message).not.toContain(warn)
      await field(w, 'icrBreakfast').setValue('8')
      await click(w, '保存系数')
      expect(ui.confirm.mock.lastCall![0].message).toContain(warn)
    })

    it('清空后保存即停用，弹窗写明', async () => {
      const { w, profile } = await openParams(9)
      expect(breakfast(w).value).toBe('9')
      await field(w, 'icrBreakfast').setValue('')
      await click(w, '保存系数')
      expect(lines()).toContain('早餐碳水系数 9 → 12.5（和全天一样）')
      expect(lines()).toContain('同样吃 45 克碳水，早餐短效从约 5 单位变成约 3.6 单位。')
      expect(lines()).toContain('请先和医生核对。')
      expect(profile.params!.icrBreakfast).toBeUndefined()
    })

    it('只改全天系数时早餐系数不动，弹窗写明', async () => {
      const { w, profile } = await openParams(9)
      await field(w, 'icr').setValue('11')
      ui.confirm.mockRejectedValueOnce('cancel')
      await click(w, '保存系数')
      expect(lines()).toEqual(['碳水系数 12.5 → 11', '敏感系数 2.5 → 2.5', '早餐碳水系数不变，仍是 9'])
      expect(await count()).toBe(2)
      await click(w, '保存系数')
      expect(profile.params).toMatchObject({ icr: 11, icrBreakfast: 9 })
    })

    it('超出范围时拒绝，不弹确认框', async () => {
      const { w } = await openParams()
      await field(w, 'icrBreakfast').setValue('1.5')
      await click(w, '保存系数')
      expect(ui.fail).toHaveBeenLastCalledWith('早餐碳水系数应在 2–50 之间')
      expect(ui.confirm).not.toHaveBeenCalled()
      expect(await count()).toBe(1)
    })

    it('恢复版本时早餐系数一起恢复，确认框写明', async () => {
      const { w, profile } = await openParams(9)
      await click(w, '恢复此版本') // 回到没有早餐系数的首个版本
      expect(lines()).toEqual([
        '碳水系数 12.5 → 12.5', '敏感系数 2.5 → 2.5', '早餐碳水系数 9 → 12.5（和全天一样）',
        '请先和医生核对。仅恢复系数，保存后立即生效，结束候选观察。历史记录保留。',
      ])
      expect(profile.params!.icrBreakfast).toBeUndefined()
      expect(breakfast(w).value).toBe('')
    })

    it('两个版本早餐系数相同时恢复，写明不变', async () => {
      const { w, profile } = await openParams(9)
      await profile.setParams({ icr: 11, isf: 2.5, icrBreakfast: 9 }, 3000)
      await open(w, '计算系数'); await open(w, '计算系数')
      await field(w, 'icr').setValue('10')
      await click(w, '保存系数')
      await w.findAll('.history li')[1]!.get('button').trigger('click')
      await settle()
      expect(lines()).toContain('早餐碳水系数不变，仍是 9')
    })

    it('前后都没有早餐系数时，恢复确认框不提早餐', async () => {
      const { w } = await openParams()
      await field(w, 'icr').setValue('11')
      await click(w, '保存系数')
      await click(w, '恢复此版本')
      expect(lines()).toEqual([
        '碳水系数 11 → 12.5', '敏感系数 2.5 → 2.5',
        '请先和医生核对。仅恢复系数，保存后立即生效，结束候选观察。历史记录保留。',
      ])
    })
  })

  describe('启用了「早上会升」', () => {
    /** setup() 里的长效习惯 */
    const HABIT = { insulinId: 'glargineU300' as const, times: ['08:00'], unitsPerDose: 20 }
    const AB: DawnRise = { basal: HABIT, points: [{ min: 485, left: 3 }, { min: 600, left: 1.8 }, { min: 720, left: 0 }] }
    const SUMMARY = '碳水系数 12.5 · 早上会升 8:05–12:00 约 3.0 · 敏感系数 2.5'
    const KEPT = '早上会升不变，仍是 8:05–12:00 约 3.0'
    const NOT_RESTORED = '「早上会升」不会一起恢复，恢复后是停用的。要用请到专项校准重新启用。'
    const DOCTOR = '请先和医生核对。仅恢复系数，保存后立即生效，结束候选观察。历史记录保留。'
    const ENDS = '保存后会结束候选观察。'
    const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5000 })
    const asked = () => { const c = ui.confirm.mock.lastCall![0]; return { ...c, message: (c.message as string).split('\n') } }
    const press = (w: W, text: string) => btn(w, text).trigger('click')
    const input = (w: W, name: string) => field(w, name).element as HTMLInputElement
    const versions = () => useRepository().listParamVersions()
    /** 点开一组，等里面的内容和版本历史出来 */
    async function show(w: W, title: string, ready: string) {
      await w.findAll('.van-collapse-item__title').find(t => t.text().startsWith(title))!.trigger('click')
      await until(() => expect(w.find(ready).exists()).toBe(true))
    }
    /** 现在用的是 AB 那版，前面还有一版没有它的 */
    async function withDawn(opts: { candidate?: boolean; icrBreakfast?: number } = {}) {
      const ctx = await setup(), repo = useRepository()
      if (opts.icrBreakfast) await ctx.profile.setParams({ icr: 12.5, isf: 2.5, icrBreakfast: opts.icrBreakfast, dawn: undefined }, 1500)
      const v = await saveDawnVersion(repo, AB, 2000)
      const stored = (await repo.getProfile())!
      if (opts.candidate) {
        await repo.saveProfile({ ...stored, candidate: {
          id: 'c', createdAt: 3000, baseVersionId: v.id, icr: 11, isf: 2.5, insulinId: 'aspart', contextKey: candidateKey(stored), testIds: ['t'],
        } })
      }
      await ctx.profile.load()
      return { ...ctx, repo, id: v.id }
    }
    const openParams = async (opts?: Parameters<typeof withDawn>[0]) => {
      const ctx = await withDawn(opts)
      await show(ctx.w, '计算系数', '.history li')
      return ctx
    }

    it('没有早餐系数那一栏，写几点到几点、多少，能重新测和停用；摘要、说明和版本历史都写', async () => {
      const { w } = await openParams()
      expect(field(w, 'icrBreakfast').exists()).toBe(false)
      expect(w.find('.breakfast-help').exists()).toBe(false)
      expect(w.get('.dawn-in-use p').text()).toBe('早上会升：8:05–12:00 约 3.0。已启用「早上会升」，早餐和全天用同一个碳水系数。')
      expect(w.get('.dawn-in-use a').text()).toBe('重新测')
      expect(w.get('.dawn-in-use a').attributes('href')).toBe('#/calibrate')
      expect(btn(w, '停用')).toBeDefined()
      expect(w.text()).toContain('1 单位抵 12.5 克碳水 · 早上会升约 3.0 · 降 2.5')
      expect(w.get('.param-meaning').text()).toContain('8:05–12:00 不吃不打也会升约 3.0，预测会自动算上。')
      expect(w.findAll('.history li')[0]!.text()).toContain(SUMMARY)
    })

    it('改碳水系数：弹窗写明早上会升不变；取消不存；保存后还在，连点两下只存一版', async () => {
      const { w, profile, id } = await openParams()
      await field(w, 'icr').setValue('11')
      ui.confirm.mockRejectedValueOnce('cancel')
      await press(w, '保存系数')
      await until(() => expect(ui.confirm).toHaveBeenCalledTimes(1))
      expect(asked()).toMatchObject({ title: '保存系数', message: ['碳水系数 12.5 → 11', '敏感系数 2.5 → 2.5', KEPT] })
      await flushPromises()
      expect(profile.params!.id).toBe(id)
      void press(w, '保存系数'); void press(w, '保存系数')
      await until(() => expect(ui.success).toHaveBeenCalled())
      expect(profile.params).toMatchObject({ icr: 11, dawn: AB, source: 'manual' })
      expect(profile.params!.icrBreakfast).toBeUndefined()
      await until(() => expect(w.findAll('.history li')).toHaveLength(3))
      expect(await versions()).toHaveLength(3)
      expect(ui.fail).not.toHaveBeenCalled()
      expect(w.find('.dawn-in-use').exists()).toBe(true)
    })

    it('停用：取消不变；确认后早餐系数那一栏回来，是空的；没保存的数不会一起存', async () => {
      const { w, profile, id } = await openParams({ icrBreakfast: 9 })
      await field(w, 'icr').setValue('11')
      ui.confirm.mockRejectedValueOnce('cancel')
      await press(w, '停用')
      await until(() => expect(ui.confirm).toHaveBeenCalledTimes(1))
      expect(asked()).toMatchObject({
        title: '停用「早上会升」', message: ['停用后，早上的参考剂量会变少。要再用，得到专项校准按当时的条件重新启用。'],
      })
      await flushPromises()
      expect(profile.params!.id).toBe(id)
      void press(w, '停用'); void press(w, '停用')
      await until(() => expect(ui.success).toHaveBeenCalled())
      expect(profile.params).toMatchObject({ icr: 12.5, isf: 2.5, source: 'manual' })
      const stored = (await useRepository().getParamVersion(profile.params!.id))!
      expect([stored.dawn, stored.icrBreakfast]).toEqual([undefined, undefined])
      expect(await versions()).toHaveLength(4)
      expect(ui.fail).not.toHaveBeenCalled()
      await until(() => expect(field(w, 'icrBreakfast').exists()).toBe(true))
      expect(input(w, 'icrBreakfast').value).toBe('')
      expect(w.find('.dawn-in-use').exists()).toBe(false)
      expect(w.text()).toContain('1 单位抵 12.5 克碳水 · 降 2.5')
    })

    it('弹窗时系数变过就不存', async () => {
      const { w, profile } = await openParams()
      ui.confirm.mockImplementationOnce(() => profile.setParams({ icr: 10, isf: 2.5, icrBreakfast: undefined, dawn: AB }, 5000))
      await press(w, '停用')
      await until(() => expect(profile.params!.icr).toBe(10))
      await flushPromises()
      expect(profile.params).toMatchObject({ icr: 10, dawn: AB })
      expect(await versions()).toHaveLength(3)
      expect(ui.success).not.toHaveBeenCalled()
    })

    it('有候选在观察：保存、停用的弹窗都写明会结束，保存后也确实结束', async () => {
      const { w, profile, repo } = await openParams({ candidate: true })
      ui.confirm.mockRejectedValue('cancel')
      await press(w, '停用')
      await until(() => expect(asked().title).toBe('停用「早上会升」'))
      expect(asked().message.at(-1)).toBe(ENDS)
      await press(w, '保存系数')
      await until(() => expect(asked().title).toBe('保存系数'))
      expect(asked().message.slice(-2)).toEqual([KEPT, ENDS])
      await flushPromises()
      expect((await repo.getProfile())!.candidate).toBeDefined()
      ui.confirm.mockResolvedValue('confirm')
      await press(w, '保存系数')
      await until(() => expect(ui.success).toHaveBeenCalled())
      expect(profile.profile!.candidate).toBeUndefined()
      expect((await repo.getProfile())!.candidate).toBeUndefined()
    })

    it('恢复没有它的旧版本：两件事都写；早餐系数带回来，早上会升停用', async () => {
      const { w, profile } = await openParams({ icrBreakfast: 9 })
      await until(() => expect(w.findAll('.history li')).toHaveLength(3))
      await w.findAll('.history li')[1]!.get('button').trigger('click')
      await until(() => expect(ui.success).toHaveBeenCalled())
      expect(asked().message).toEqual([
        '碳水系数 12.5 → 12.5', '敏感系数 2.5 → 2.5', '早餐碳水系数 12.5（和全天一样）→ 9', NOT_RESTORED, DOCTOR,
      ])
      expect(profile.params).toMatchObject({ icrBreakfast: 9 })
      expect(profile.params!.dawn).toBeUndefined()
      await until(() => expect(input(w, 'icrBreakfast').value).toBe('9'))
    })

    it('恢复有它的旧版本：写明不会一起恢复，存好后没有；两版都没有时不写', async () => {
      const { w, profile, id } = await openParams()
      await profile.setParams({ icr: 11, isf: 2.5, icrBreakfast: undefined, dawn: undefined }, 5000)
      await until(() => expect(w.findAll('.history li')).toHaveLength(3))
      await w.findAll('.history li')[1]!.get('button').trigger('click')
      await until(() => expect(ui.success).toHaveBeenCalledTimes(1))
      expect(asked().message).toEqual(['碳水系数 11 → 12.5', '敏感系数 2.5 → 2.5', NOT_RESTORED, DOCTOR])
      expect(profile.params).toMatchObject({ restoredFrom: id, icr: 12.5 })
      expect((await useRepository().getParamVersion(profile.params!.id))!.dawn).toBeUndefined()
      await until(() => expect(w.findAll('.history li')).toHaveLength(4))
      await w.findAll('.history li')[3]!.get('button').trigger('click')
      await until(() => expect(ui.success).toHaveBeenCalledTimes(2))
      expect(asked().message).toEqual(['碳水系数 12.5 → 12.5', '敏感系数 2.5 → 2.5', DOCTOR])
    })

    it('改长效：先弹窗；取消时习惯和版本都不变，填的还在；确认后一起改，版本历史也跟着更新', async () => {
      const { w, profile, id } = await openParams({ candidate: true })
      await show(w, '用药与习惯', 'input[name="basalUnits"]')
      await field(w, 'basalUnits').setValue('18')
      await field(w, 'maxBolus').setValue('12')
      ui.confirm.mockRejectedValueOnce('cancel')
      await press(w, '保存用药与习惯')
      await until(() => expect(ui.confirm).toHaveBeenCalledTimes(1))
      expect(asked()).toMatchObject({
        title: '保存用药与习惯', message: ['「早上会升」是按原来的长效测的，要重新测，会先停用。', ENDS],
      })
      await flushPromises()
      expect([profile.profile!.basalHabit, profile.profile!.maxBolus, profile.params!.id]).toEqual([HABIT, 15, id])
      expect([input(w, 'basalUnits').value, input(w, 'maxBolus').value]).toEqual(['18', '12'])
      expect(ui.success).not.toHaveBeenCalled()

      await press(w, '保存用药与习惯')
      await until(() => expect(ui.success).toHaveBeenCalled())
      expect(profile.profile).toMatchObject({ basalHabit: { ...HABIT, unitsPerDose: 18 }, maxBolus: 12 })
      expect(profile.profile!.candidate).toBeUndefined()
      expect(profile.params!.id).not.toBe(id)
      expect(profile.params!.dawn).toBeUndefined()
      await until(() => expect(w.findAll('.history li')).toHaveLength(3))
      expect(w.findAll('.history li')[0]!.text()).toContain('当前使用')
    })

    it('没改长效就不弹窗，早上会升还在；时间换个写法也不算改', async () => {
      const { w, profile, id } = await withDawn()
      await show(w, '用药与习惯', 'input[name="breakfast"]')
      await field(w, 'breakfast').setValue('5')
      await field(w, 'basalTimes').setValue(' 08:00 ')
      await press(w, '保存用药与习惯')
      await until(() => expect(ui.success).toHaveBeenCalled())
      expect(ui.confirm).not.toHaveBeenCalled()
      expect(profile.profile!.bolusHabit.breakfast).toBe(5)
      expect(profile.params).toMatchObject({ id, dawn: AB })
    })

    it('没启用时改长效不弹窗', async () => {
      const { w, profile } = await setup()
      await show(w, '用药与习惯', 'input[name="basalUnits"]')
      await field(w, 'basalUnits').setValue('18')
      await press(w, '保存用药与习惯')
      await until(() => expect(ui.success).toHaveBeenCalled())
      expect(ui.confirm).not.toHaveBeenCalled()
      expect(profile.profile!.basalHabit.unitsPerDose).toBe(18)
      expect(await versions()).toHaveLength(1)
    })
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
    await field(w, 't-high').setValue('8.5') // within 8.0–15.0 but below the band's high end
    await click(w, '保存目标值')
    expect(ui.fail).toHaveBeenCalledWith('目标值不合理')
    expect(profile.profile!.targets.high).toBe(10)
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
      ['t-target', '9.5', '目标血糖应在理想区间内（7–9）'],
      ['t-high', '20', '高血糖线应在 8.0–15.0 之间'],
    ]
    for (const [name, value, message] of cases) {
      const before = (field(w, name).element as HTMLInputElement).value
      await field(w, name).setValue(value)
      await click(w, '保存目标值')
      expect(ui.fail).toHaveBeenLastCalledWith(message)
      await field(w, name).setValue(before)
    }
    expect(profile.profile!.targets).toMatchObject({ hypo: 3.9, safeLow: 5, bandLow: 7, bandHigh: 9, target: 8, high: 10 })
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
    expect(w.find('.van-switch').attributes('aria-label')).toBe('校准期')
    expect(w.text()).toContain('校准期已开启')
    ui.confirm.mockRejectedValueOnce('cancel')
    await w.find('.van-switch').trigger('click')
    await settle()
    expect(profile.profile!.calibrationMode).toBe(true)
    await w.find('.van-switch').trigger('click')
    await settle()
    expect(ui.confirm).toHaveBeenCalledTimes(2)
    expect(profile.profile!.calibrationMode).toBe(false)
    expect(w.text()).toContain('校准期已关闭')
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

  it('自定义食物的每份克数选填，可改可清空，碳水不能比食物还重', async () => {
    const { w, profile } = await setup()
    await open(w, '食物')
    expect(w.text()).toContain('每份碳水和每份重量要按同一种称法')
    await field(w, 'food-name').setValue('全麦馒头')
    await field(w, 'food-unit').setValue('个')
    await field(w, 'food-carbs').setValue('40')
    for (const bad of ['30', '0', '-5']) {
      await field(w, 'food-grams').setValue(bad)
      ui.fail.mockClear()
      await click(w, '添加食物')
      expect(ui.fail, bad).toHaveBeenCalled()
      expect(profile.customFoods, bad).toHaveLength(0)
    }
    await field(w, 'food-grams').setValue('90')
    await click(w, '添加食物')
    expect(profile.customFoods[0]).toMatchObject({ name: '全麦馒头', carbsPerPortion: 40, gramsPerPortion: 90 })
    expect(w.text()).toContain('每个 40 克碳水，重 90 克')
    await click(w, '编辑')
    expect((field(w, 'food-grams').element as HTMLInputElement).value).toBe('90')
    await field(w, 'food-grams').setValue('')
    await click(w, '保存修改')
    expect(profile.customFoods[0]!.gramsPerPortion).toBeUndefined()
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
    expect(t).toContain('目标 8.0 · 安全下限 5.0')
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

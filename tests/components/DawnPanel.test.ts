// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository } from '../../src/data/repo'
import type { DawnAdvice } from '../../src/engine/dawnReview'
import { useProfileStore } from '../../src/stores/profile'
import type { DawnReport } from '../../src/ui/dawn'
import DawnPanel from '../../src/components/DawnPanel.vue'
import { DAWN_HABIT, freshRepo, saveDawnVersion } from '../helpers'

const NOW = new Date(2026, 0, 5, 12).getTime()
const IN_USE = { basal: DAWN_HABIT, points: [{ min: 485, left: 3 }, { min: 600, left: 1.8 }, { min: 720, left: 0 }] }
const REDUCE: DawnAdvice = { kind: 'reduce', dawn: { basal: DAWN_HABIT, points: [{ min: 485, left: 2.3 }, { min: 600, left: 1.4 }, { min: 720, left: 0 }] } }

beforeEach(async () => {
  const repo = freshRepo(), profile = (setRepository(repo), setActivePinia(createPinia()), useProfileStore())
  await profile.completeSetup({
    bolusInsulinId: 'aspart', basalHabit: DAWN_HABIT, bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1, icr: 12.5, isf: 2.5,
  }, NOW - 1)
  await saveDawnVersion(repo, IN_USE, NOW)
  await profile.load()
})
enableAutoUnmount(afterEach)

function show(advice: DawnAdvice, more: Partial<DawnReport> = {}, busy = false) {
  return mount(DawnPanel, { props: { report: { advice, days: 3, meanError: -0.7, ...more }, busy }, global: { plugins: [Vant] } })
}
const lines = (w: ReturnType<typeof show>) => w.findAll('p').map(p => p.text())

it('写现在用的、建议和理由，能去重新测；点按钮只发出事件', async () => {
  const w = show(REDUCE)
  expect(w.get('h2').text()).toBe('早上会升')
  expect(w.get('strong').text()).toBe('建议改成约升 2.3')
  expect(lines(w)).toEqual(['现在用的：8:05–12:00 约 3.0', '近 14 天有 3 天早餐能比较，实测平均比预计低约 0.7，早餐可能打多了。'])
  expect(w.findAll('a').map(a => [a.text(), a.attributes('href')])).toEqual([['重新测', '#/calibrate']])
  await w.get('button').trigger('click')
  expect(w.get('button').text()).toBe('改成约升 2.3')
  expect(w.emitted('adopt')).toHaveLength(1)
  expect(useProfileStore().params!.dawn).toEqual(IN_USE)
})

it('停用也有按钮；不用改、还不够时没有', () => {
  expect(show({ kind: 'stop', reason: 'low' }).get('button').text()).toBe('停用「早上会升」')
  for (const advice of [{ kind: 'keep', reason: 'high' }, { kind: 'keep', reason: 'close' }, { kind: 'wait', days: 2 }] as const) {
    const w = show(advice)
    expect(w.find('button').exists()).toBe(false)
    expect(w.findAll('a')).toHaveLength(1)
  }
})

it('保存中按钮不能点', async () => {
  const w = show(REDUCE, {}, true)
  expect(w.get('button').attributes('disabled')).toBeDefined()
  await w.get('button').trigger('click')
  expect(w.emitted('adopt')).toBeUndefined()
})

it('复盘时间太短、早餐永远没法比较时，写明原因和怎么改', async () => {
  const profile = useProfileStore(), wait: DawnAdvice = { kind: 'wait', days: 0 }
  expect(show(wait).text()).not.toContain('复盘时间')
  await profile.updateProfile({ reviewDelayMin: 120 })
  expect(lines(show(wait))).toContain('复盘时间设的是 2 小时，早餐多半还没吸收完，没法比较。可以在设置里改成 3 小时或更久。')
})

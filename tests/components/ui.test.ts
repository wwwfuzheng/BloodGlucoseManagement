// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Vant from 'vant'
import { setRepository } from '../../src/data/repo'
import { useProfileStore } from '../../src/stores/profile'
import { createAppRouter } from '../../src/router'
import App from '../../src/App.vue'
import PageHeader from '../../src/components/ui/PageHeader.vue'
import EmptyState from '../../src/components/ui/EmptyState.vue'
import ActionIcon from '../../src/components/ui/ActionIcon.vue'
import { freshRepo } from '../helpers'

describe('ui components', () => {
  it('PageHeader renders title and right slot', () => {
    const w = mount(PageHeader, { global: { plugins: [Vant] }, props: { title: '记录' }, slots: { default: '<button>补记</button>' } })
    expect(w.find('h1').text()).toBe('记录')
    expect(w.findAll('button').map(b => b.text())).toEqual(['怎么用', '补记'])
  })
  it('ActionIcon draws a hidden line icon for edit, delete and add', () => {
    const names = ['edit', 'delete', 'add'] as const
    for (const name of names) {
      const svg = mount(ActionIcon, { props: { name } }).find('svg.action-icon')
      expect(svg.attributes('aria-hidden')).toBe('true')
      expect(svg.attributes('stroke')).toBe('currentColor')
      expect(svg.attributes('width')).toBe('20')
      expect(svg.findAll('path').length).toBeGreaterThan(0)
    }
    const html = names.map(name => mount(ActionIcon, { props: { name } }).html())
    expect(new Set(html).size).toBe(3)
  })
  it('EmptyState renders title and description', () => {
    const w = mount(EmptyState, { props: { title: '没有数据', desc: '说明' } })
    expect(w.text()).toContain('没有数据')
    expect(w.text()).toContain('说明')
  })
  it('zone text tokens are defined with readable values', () => {
    const css = readFileSync('src/style.css', 'utf8')
    // 检查实际前景和底色的对比度，避免把测试绑在某一套配色上。
    const luminance = (token: string) => {
      const rgb = css.match(new RegExp('--c-' + token + ': #([0-9a-f]{6});'))![1]!
      const [r, g, b] = rgb.match(/../g)!.map(hex => parseInt(hex, 16) / 255)
        .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    for (const k of ['hypo', 'low', 'high', 'ok', 'primary']) {
      expect((luminance(k + '-bg') + 0.05) / (luminance(k + '-text') + 0.05)).toBeGreaterThanOrEqual(4.5)
    }
  })
  it('every tab has an svg icon', async () => {
    setRepository(freshRepo())
    const pinia = createPinia()
    setActivePinia(pinia)
    await useProfileStore().completeSetup({
      bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
      bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
    }, Date.now())
    const router = createAppRouter()
    router.push('/trial')
    await router.isReady()
    const wrapper = mount(App, { global: { plugins: [pinia, router, Vant], stubs: { BgChart: true, InsulinChart: true } } })
    await flushPromises()
    expect(wrapper.findAll('.van-tabbar-item svg')).toHaveLength(5)
  })
})

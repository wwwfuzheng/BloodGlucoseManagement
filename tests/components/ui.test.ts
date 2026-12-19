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
    const w = mount(PageHeader, { props: { title: '记录' }, slots: { default: '<button>补记</button>' } })
    expect(w.find('h1').text()).toBe('记录')
    expect(w.find('button').text()).toBe('补记')
  })
  it('ActionIcon draws a hidden line icon for edit and delete', () => {
    for (const name of ['edit', 'delete'] as const) {
      const svg = mount(ActionIcon, { props: { name } }).find('svg.action-icon')
      expect(svg.attributes('aria-hidden')).toBe('true')
      expect(svg.attributes('stroke')).toBe('currentColor')
      expect(svg.attributes('width')).toBe('20')
      expect(svg.findAll('path').length).toBeGreaterThan(0)
    }
    const edit = mount(ActionIcon, { props: { name: 'edit' } }).html()
    const del = mount(ActionIcon, { props: { name: 'delete' } }).html()
    expect(edit).not.toBe(del)
  })
  it('EmptyState renders title and description', () => {
    const w = mount(EmptyState, { props: { title: '没有数据', desc: '说明' } })
    expect(w.text()).toContain('没有数据')
    expect(w.text()).toContain('说明')
  })
  it('zone text tokens are defined with readable values', () => {
    const css = readFileSync('src/style.css', 'utf8')
    for (const [k, v] of Object.entries({ hypo: '#c4161c', low: '#9a4d00', high: '#8a5a00', ok: '#237a35' }))
      expect(css).toContain(`--c-${k}-text: ${v};`)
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

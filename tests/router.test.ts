// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository } from '../src/data/repo'
import { createAppRouter, isChunkLoadError, reloadOnceForChunkError } from '../src/router'
import { useProfileStore } from '../src/stores/profile'
import { freshRepo } from './helpers'

beforeEach(() => {
  setRepository(freshRepo())
  setActivePinia(createPinia())
  sessionStorage.clear()
})

describe('router guard', () => {
  it('redirects to /setup without a profile', async () => {
    const router = createAppRouter()
    await router.push('/trial')
    expect(router.currentRoute.value.path).toBe('/setup')
  })
  it('allows pages and defaults to /trial after setup', async () => {
    await useProfileStore().completeSetup({
      bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
      bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
    }, 1000)
    const router = createAppRouter()
    await router.push('/')
    expect(router.currentRoute.value.path).toBe('/trial')
    await router.push('/settings')
    expect(router.currentRoute.value.path).toBe('/settings')
    await router.push('/curve')
    expect(router.currentRoute.value.path).toBe('/curve')
  })
})

describe('M6 chunk load failure', () => {
  const chunkErr = () => new TypeError('Failed to fetch dynamically imported module: https://x/assets/TrialPage-abc.js')
  it('recognises dynamic-import failures from Chrome, Firefox and Safari only', () => {
    expect(isChunkLoadError(chunkErr())).toBe(true)
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: https://x/a.js'))).toBe(true)
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/a.css'))).toBe(true)
    expect(isChunkLoadError(new Error('Loading chunk 3 failed.'))).toBe(true)
    expect(isChunkLoadError(new Error('boom'))).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
  })
  it('reloads once; a second failure does not loop until a navigation succeeds', () => {
    const reload = vi.fn()
    expect(reloadOnceForChunkError(chunkErr(), reload)).toBe(true)
    expect(reloadOnceForChunkError(chunkErr(), reload)).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(reloadOnceForChunkError(new Error('boom'), reload)).toBe(false)
  })
  it('does not reload when sessionStorage is unavailable', () => {
    const reload = vi.fn()
    const denied = () => { throw new Error('denied') }
    vi.stubGlobal('sessionStorage', { getItem: denied, setItem: denied, removeItem: denied })
    try { expect(reloadOnceForChunkError(chunkErr(), reload)).toBe(false) } finally { vi.unstubAllGlobals() }
    expect(reload).not.toHaveBeenCalled()
  })
  it('router.onError reloads on a failed page chunk; a later successful navigation re-arms it', async () => {
    await useProfileStore().completeSetup({
      bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
      bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
    }, 1000)
    const reload = vi.fn()
    const router = createAppRouter({ reload })
    router.addRoute({ path: '/broken', component: () => Promise.reject(chunkErr()) })
    await router.push('/broken').catch(() => {})
    await router.push('/broken').catch(() => {})
    expect(reload).toHaveBeenCalledTimes(1)
    await router.push('/settings')
    await router.push('/broken').catch(() => {})
    expect(reload).toHaveBeenCalledTimes(2)
  })
})

it('离开长表单，切换到下一页时从顶部开始', async () => {
  await useProfileStore().completeSetup({
    bolusInsulinId: 'aspart', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, 1000)
  const router = createAppRouter()
  await router.push('/trial')
  window.scrollTo(0, 800)
  await router.push('/settings')
  await vi.waitFor(() => expect(window.scrollY).toBe(0))
})

it('备份替换期间不以旧设置进入试算，写入完成后恢复导航', async () => {
  const { useLocalDataStore } = await import('../src/stores/localData')
  await useProfileStore().completeSetup({
    bolusInsulinId: 'lispro', basalHabit: { insulinId: 'glargineU300', times: ['08:00'], unitsPerDose: 20 },
    bolusHabit: { breakfast: 6, lunch: 6, dinner: 8 }, penStep: 1,
  }, 1000)
  const router = createAppRouter()
  await router.push('/settings')
  const local = useLocalDataStore()
  local.applying = true
  await router.push('/trial')
  expect(router.currentRoute.value.path).toBe('/settings')
  local.applying = false
  await router.push('/trial')
  expect(router.currentRoute.value.path).toBe('/trial')
})

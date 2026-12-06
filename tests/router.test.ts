// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setRepository } from '../src/data/repo'
import { createAppRouter } from '../src/router'
import { useProfileStore } from '../src/stores/profile'
import { freshRepo } from './helpers'

beforeEach(() => {
  setRepository(freshRepo())
  setActivePinia(createPinia())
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
  })
})

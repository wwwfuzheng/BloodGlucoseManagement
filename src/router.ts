import { createRouter, createWebHashHistory, type Router } from 'vue-router'
import { useProfileStore } from './stores/profile'

export function createAppRouter(): Router {
  const router = createRouter({
    history: createWebHashHistory(),
    routes: [
      { path: '/', redirect: '/trial' },
      { path: '/setup', component: () => import('./pages/SetupWizard.vue'), meta: { title: '首次设置' } },
      { path: '/trial', component: () => import('./pages/PlaceholderPage.vue'), meta: { title: '试算' } },
      { path: '/records', component: () => import('./pages/PlaceholderPage.vue'), meta: { title: '记录' } },
      { path: '/review', component: () => import('./pages/PlaceholderPage.vue'), meta: { title: '复盘' } },
      { path: '/settings', component: () => import('./pages/PlaceholderPage.vue'), meta: { title: '设置' } },
    ],
  })
  router.beforeEach(async (to) => {
    const profile = useProfileStore()
    if (!profile.loaded) await profile.load()
    if (to.path !== '/setup' && !profile.isSetup) return '/setup'
    return true
  })
  return router
}

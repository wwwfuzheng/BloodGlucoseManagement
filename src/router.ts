import { createRouter, createWebHashHistory, type Router } from 'vue-router'
import { useLocalDataStore } from './stores/localData'
import { useProfileStore } from './stores/profile'

// 新版本部署后，旧页面引用的分包已不存在：动态 import 失败
const CHUNK_ERROR = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (CSS )?chunk [\w-]+ failed/i
const RELOAD_KEY = 'bg-trial:chunk-reload'

export function isChunkLoadError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
  return CHUNK_ERROR.test(msg)
}

/**
 * 分包加载失败时刷新一次页面（拿到新版本）。用 sessionStorage 标记防止反复刷新：
 * 标记在下一次导航成功后清除；存储不可用时不刷新。返回是否触发了刷新。
 */
export function reloadOnceForChunkError(e: unknown, reload: () => void = () => location.reload()): boolean {
  if (!isChunkLoadError(e)) return false
  try {
    if (sessionStorage.getItem(RELOAD_KEY) !== null) return false
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
  } catch {
    return false
  }
  reload()
  return true
}

export function createAppRouter(opts: { reload?: () => void } = {}): Router {
  const router = createRouter({
    history: createWebHashHistory(),
    scrollBehavior: () => ({ top: 0, left: 0 }),
    routes: [
      { path: '/', redirect: '/trial' },
      { path: '/setup', component: () => import('./pages/SetupWizard.vue'), meta: { title: '首次设置' } },
      { path: '/trial', component: () => import('./pages/TrialPage.vue'), meta: { title: '试算' } },
      { path: '/curve', component: () => import('./pages/CurvePage.vue'), meta: { title: '曲线' } },
      { path: '/records', component: () => import('./pages/RecordsPage.vue'), meta: { title: '记录' } },
      { path: '/review', component: () => import('./pages/ReviewPage.vue'), meta: { title: '复盘' } },
      { path: '/settings', component: () => import('./pages/SettingsPage.vue'), meta: { title: '设置' } },
      { path: '/calibrate', component: () => import('./pages/CalibratePage.vue'), meta: { title: '专项校准' } },
    ],
  })
  router.beforeEach(async (to, from) => {
    if (useLocalDataStore().applying) return false
    if (to.path === '/calibrate' && from.path === '/review') to.meta.reviewOrigin = from.fullPath
    const profile = useProfileStore()
    if (!profile.loaded) await profile.load()
    if (to.path !== '/setup' && !profile.isSetup) return '/setup'
    return true
  })
  router.onError(e => { reloadOnceForChunkError(e, opts.reload) })
  router.afterEach((_to, _from, failure) => {
    if (failure) return
    try { sessionStorage.removeItem(RELOAD_KEY) } catch { /* 存储不可用 */ }
  })
  return router
}

import { onBeforeUnmount, onMounted } from 'vue'
import { closeDialog, showConfirmDialog, type DialogOptions } from 'vant'

/** Vant 因返回键关闭弹窗时不会结束其 Promise。离开页面要主动取消整轮确认。 */
export function useDataDialogs() {
  let generation = 0
  let dismiss: (() => void) | undefined
  function leave() {
    generation++
    dismiss?.()
  }
  onMounted(() => window.addEventListener('popstate', leave))
  onBeforeUnmount(() => {
    window.removeEventListener('popstate', leave)
    leave()
  })

  return function begin() {
    const current = generation
    return async (options: DialogOptions) => {
      if (generation !== current) return
      const navigation = new Promise<undefined>(resolve => {
        dismiss = () => { resolve(undefined); closeDialog() }
      })
      try {
        // 只有主动点了左按钮才返回 cancel（导入方式选择框的「合并」）。
        const choice = showConfirmDialog({ ...options, closeOnPopstate: false })
          .catch(action => action === 'cancel' ? 'cancel' as const : undefined)
        const action = await Promise.race([navigation, choice])
        if (generation === current) return action
      } finally {
        dismiss = undefined
      }
    }
  }
}

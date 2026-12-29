import { expect, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'

/** 页面安静多久、连着几轮才算做完 */
const QUIET_MS = 50, QUIET_ROUNDS = 3

/**
 * 等页面把异步的读取做完：页面连着几轮都没有变化才算做完，还在变就接着等（最多 5 秒）。
 * 比固定等几十毫秒稳：机器忙的时候读数据库慢，固定等待会提前往下走。
 * vi.waitFor 每轮会推进假时钟，这里拨回去，和原来固定等待时一样，时间不动。
 */
export async function settle(w?: { element: Element }): Promise<void> {
  const clock = vi.isFakeTimers() ? Date.now() : undefined
  const keepTime = () => { if (clock !== undefined) vi.setSystemTime(clock) }
  let changed = false
  const watch = new MutationObserver(() => { changed = true })
  // 已经卸载的页面看不到变化，只等异步收尾
  try { if (w) watch.observe(w.element, { subtree: true, childList: true, attributes: true, characterData: true }) } catch { /* 已卸载 */ }
  try {
    let quietFrom: number | undefined
    let quietRounds = 0
    await vi.waitFor(async () => {
      keepTime()
      await flushPromises()
      if (changed) { quietFrom = undefined; quietRounds = 0 } else { quietFrom ??= performance.now(); quietRounds++ }
      changed = false
      // 读数据库要好几个回合，中间页面不变，所以安静够久、也够多轮才算做完（机器忙时每轮更慢，等得也更久）
      expect(quietRounds >= QUIET_ROUNDS && performance.now() - (quietFrom ?? Infinity) >= QUIET_MS).toBe(true)
    }, { timeout: 5000, interval: 2 })
  } finally {
    watch.disconnect()
    keepTime()
  }
}

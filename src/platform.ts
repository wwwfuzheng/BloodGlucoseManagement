/**
 * iOS 上用浏览器（Safari）打开、而不是从主屏幕图标打开。
 * iOS 的 Safari 和主屏幕应用各有一份存储，数据不互通。
 */
export function isIosBrowser(): boolean {
  if (typeof navigator === 'undefined') return false
  const nav = navigator as Navigator & { standalone?: boolean }
  const ua = nav.userAgent ?? ''
  // iPadOS 13+ 的 Safari 报告为 Mac，用触摸点区分
  const ios = /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1)
  if (!ios) return false
  const standalone = nav.standalone === true
    || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches)
  return !standalone
}

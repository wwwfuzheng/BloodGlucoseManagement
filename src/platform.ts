/**
 * iOS 上用浏览器（Safari）打开、而不是从主屏幕图标打开。
 * iOS 的 Safari 和主屏幕应用各有一份存储，数据不互通。
 */
export function isIosBrowser(): boolean {
  if (typeof navigator === 'undefined') return false
  const nav = navigator as Navigator & { standalone?: boolean }
  const ua = nav.userAgent ?? ''
  // iPadOS 13+ 的 Safari 报告为 Mac（UA 含 Macintosh），用触摸点区分；只改了 UA 的模拟器（如 Android）不算
  const ipadOs = /Macintosh/.test(ua) && nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1
  const ios = /iPad|iPhone|iPod/.test(ua) || ipadOs
  if (!ios) return false
  const standalone = nav.standalone === true
    || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches)
  return !standalone
}

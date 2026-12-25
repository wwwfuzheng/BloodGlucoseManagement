/** 只保留数字和第一个小数点；逗号、中文逗号、句号当作小数点（2,5 → 2.5） */
export function cleanDecimal(raw: string): string {
  let seen = false
  return raw.replace(/[,，。]/g, '.').split('').filter(c => {
    if (c !== '.') return /\d/.test(c)
    if (seen) return false
    seen = true
    return true
  }).join('')
}

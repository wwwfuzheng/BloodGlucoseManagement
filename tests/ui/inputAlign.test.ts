import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 测试环境不做排版，量不出字在框里偏了多少，这里守住让提示字偏下的两个原因
const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(f => /\.(vue|css)$/.test(f)).map(f => join('src', f))

describe('输入框里的提示字上下居中', () => {
  it('提示字不单独改字号：和输入的字按基线对齐，小字会沉到下面', () => {
    expect(files.length).toBeGreaterThan(20)
    for (const f of files) {
      for (const [, body] of readFileSync(f, 'utf8').matchAll(/::placeholder\s*\{([^}]*)\}/g)) expect(body, f).not.toMatch(/font-size|line-height/)
    }
  })
  it('搜索框不吃普通表单行的上下边距，高度放得下 44px 的输入框', () => {
    const css = readFileSync('src/style.css', 'utf8')
    const generic = css.indexOf('.van-cell.van-field {'), search = css.search(/\.van-cell\.van-search__field \{[^}]*padding-block: 0;/)
    expect(generic).toBeGreaterThan(-1)
    expect(search).toBeGreaterThan(generic) // 优先级相同，要写在后面才生效
    expect(Number(css.match(/--van-search-input-height: (\d+)px/)?.[1])).toBeGreaterThanOrEqual(44)
  })
})

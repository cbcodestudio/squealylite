import { describe, expect, it } from 'vitest'
import { highlightSql } from '../../src/renderer/src/lib/highlight'

describe('highlightSql', () => {
  it('wraps tokens and escapes everything', () => {
    expect(highlightSql(`SELECT "<b>", 'a''b' FROM t -- x<y\nWHERE n > 1.5`)).toBe(
      '<span class="sql-k">SELECT</span> &#34;&#60;b&#62;&#34;, <span class="sql-s">&#39;a&#39;&#39;b&#39;</span> ' +
        '<span class="sql-k">FROM</span> t <span class="sql-c">-- x&#60;y</span>\n<span class="sql-k">WHERE</span> n &#62; <span class="sql-n">1.5</span>'
    )
  })

  it('marks types and leaves the text content unchanged', () => {
    const sql = `CREATE TABLE "t" (id INTEGER, note text)`
    const html = highlightSql(sql)
    expect(html).toContain('<span class="sql-t">INTEGER</span>')
    expect(html.replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))).toBe(sql)
  })
})

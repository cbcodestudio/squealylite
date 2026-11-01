import { quoteIdent } from '../../shared/sql'

export type TokenKind = 'word' | 'quoted' | 'string' | 'blob' | 'number' | 'punct'

export interface Token {
  kind: TokenKind
  /** Source text of the token. */
  text: string
  /** Identifier value: unquoted for quoted identifiers, the text itself for words. */
  value: string
  start: number
  end: number
}

const TWO_CHAR_OPS = new Set(['<=', '>=', '<>', '!=', '==', '||', '<<', '>>', '->'])

/** Tokenize SQL, skipping whitespace and comments. */
export function tokenize(sql: string): Token[] {
  const out: Token[] = []
  let i = 0
  const n = sql.length
  const push = (kind: TokenKind, start: number, end: number, value?: string) =>
    out.push({ kind, text: sql.slice(start, end), value: value ?? sql.slice(start, end), start, end })

  /** Read a quoted run starting at i where the closing char is doubled to escape. */
  const quoted = (close: string): [number, string] => {
    let j = i + 1
    let v = ''
    for (;;) {
      if (j >= n) throw new Error(`Unterminated ${close} in SQL`)
      if (sql[j] === close) {
        if (close !== ']' && sql[j + 1] === close) {
          v += close
          j += 2
          continue
        }
        return [j + 1, v]
      }
      v += sql[j++]
    }
  }

  while (i < n) {
    const c = sql[i]
    if (/\s/.test(c)) {
      i++
    } else if (c === '-' && sql[i + 1] === '-') {
      while (i < n && sql[i] !== '\n') i++
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? n : end + 2
    } else if ((c === 'x' || c === 'X') && sql[i + 1] === "'") {
      const start = i
      i++
      const [end] = quoted("'")
      push('blob', start, end)
      i = end
    } else if (c === "'") {
      const [end, v] = quoted("'")
      push('string', i, end, v)
      i = end
    } else if (c === '"' || c === '`') {
      const [end, v] = quoted(c)
      push('quoted', i, end, v)
      i = end
    } else if (c === '[') {
      const [end, v] = quoted(']')
      push('quoted', i, end, v)
      i = end
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      const m = /^(0x[0-9a-f]+|(\d+\.?\d*|\.\d+)(e[+-]?\d+)?)/i.exec(sql.slice(i))!
      push('number', i, i + m[0].length)
      i += m[0].length
    } else if (/[A-Za-z_\u0080-￿]/.test(c)) {
      const m = /^[A-Za-z_\u0080-￿][\w$\u0080-￿]*/.exec(sql.slice(i))!
      push('word', i, i + m[0].length)
      i += m[0].length
    } else {
      const two = sql.slice(i, i + 2)
      const len = TWO_CHAR_OPS.has(two) ? 2 : 1
      push('punct', i, i + len)
      i += len
    }
  }
  return out
}

export function isIdent(t: Token | undefined): boolean {
  return t !== undefined && (t.kind === 'word' || t.kind === 'quoted')
}

export function isWord(t: Token | undefined, ...words: string[]): boolean {
  return t?.kind === 'word' && words.includes(t.text.toUpperCase())
}

export function isPunct(t: Token | undefined, p: string): boolean {
  return t?.kind === 'punct' && t.text === p
}

/** Index just past the parenthesis matching the '(' at `open`. */
export function skipParens(tokens: Token[], open: number): number {
  let depth = 0
  for (let i = open; i < tokens.length; i++) {
    if (isPunct(tokens[i], '(')) depth++
    else if (isPunct(tokens[i], ')') && --depth === 0) return i + 1
  }
  throw new Error('Unbalanced parentheses in SQL')
}

/**
 * Rewrite identifier references for renamed objects (keys are lower-cased old
 * names). Function names (identifiers followed by '(') and strings are left alone.
 */
export function renameIdents(sql: string, renames: Map<string, string>): string {
  if (renames.size === 0) return sql
  const tokens = tokenize(sql)
  let out = ''
  let pos = 0
  tokens.forEach((t, i) => {
    const to = isIdent(t) && !isPunct(tokens[i + 1], '(') ? renames.get(t.value.toLowerCase()) : undefined
    if (to === undefined) return
    out += sql.slice(pos, t.start) + quoteIdent(to)
    pos = t.end
  })
  return out + sql.slice(pos)
}

/** Compare SQL fragments ignoring whitespace, comments and keyword case. */
export function sameSql(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b
  const norm = (s: string) => tokenize(s).map((t) => (t.kind === 'word' ? t.text.toUpperCase() : t.text))
  const x = norm(a)
  const y = norm(b)
  return x.length === y.length && x.every((t, i) => t === y[i])
}

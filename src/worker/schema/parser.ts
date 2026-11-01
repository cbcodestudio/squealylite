import type { ColumnDef, FkAction, ForeignKeyRef, TableDef } from '../../shared/schema'
import { emptyColumn } from '../../shared/schema'
import { isIdent, isPunct, isWord, skipParens, tokenize, type Token } from './tokenizer'

/** Which ColumnDef field a column constraint sets; 'null' and 'other' are kept verbatim. */
export type PartKind = 'pk' | 'notnull' | 'null' | 'unique' | 'check' | 'default' | 'collate' | 'fk' | 'generated' | 'other'

export interface ColumnPart {
  kind: PartKind
  /** Source text, including any CONSTRAINT name prefix. */
  sql: string
}

export interface ParsedColumn {
  def: ColumnDef
  parts: ColumnPart[]
}

export interface ParsedTable {
  def: TableDef
  columns: ParsedColumn[]
  /** Source of a table-level PRIMARY KEY constraint, if the key was declared that way. */
  pkConstraintSql: string | null
}

const COLUMN_CONSTRAINT_START = ['CONSTRAINT', 'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'CHECK', 'DEFAULT', 'COLLATE', 'REFERENCES', 'GENERATED', 'AS']
const TABLE_CONSTRAINT_START = ['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN']

class Cursor {
  i: number
  constructor(
    readonly sql: string,
    readonly tokens: Token[],
    start: number,
    readonly end: number
  ) {
    this.i = start
  }

  get peek(): Token | undefined {
    return this.i < this.end ? this.tokens[this.i] : undefined
  }

  at(offset: number): Token | undefined {
    return this.i + offset < this.end ? this.tokens[this.i + offset] : undefined
  }

  done(): boolean {
    return this.i >= this.end
  }

  word(...words: string[]): boolean {
    if (!isWord(this.peek, ...words)) return false
    this.i++
    return true
  }

  expectWord(...words: string[]): string {
    const t = this.peek
    if (!isWord(t, ...words)) throw this.error(`Expected ${words.join(' or ')}`)
    this.i++
    return t!.text.toUpperCase()
  }

  ident(): string {
    const t = this.peek
    if (!isIdent(t) && t?.kind !== 'string') throw this.error('Expected a name')
    this.i++
    return t!.value
  }

  /** Skip a parenthesized group starting at the cursor and return the text inside it. */
  group(): string {
    if (!isPunct(this.peek, '(')) throw this.error("Expected '('")
    const open = this.tokens[this.i]
    const after = skipParens(this.tokens, this.i)
    const close = this.tokens[after - 1]
    this.i = after
    return this.sql.slice(open.end, close.start).trim()
  }

  /** Source text from token index `from` up to the cursor. */
  textFrom(from: number): string {
    if (from >= this.i) return ''
    return this.sql.slice(this.tokens[from].start, this.tokens[this.i - 1].end)
  }

  error(msg: string): Error {
    const t = this.peek
    return new Error(`${msg} ${t ? `near "${t.text}"` : 'at end of definition'}`)
  }
}

/** Parse the SQL of a CREATE TABLE statement as stored in sqlite_schema. */
export function parseCreateTable(sql: string): ParsedTable {
  const tokens = tokenize(sql)
  const c = new Cursor(sql, tokens, 0, tokens.length)
  c.expectWord('CREATE')
  c.word('TEMP', 'TEMPORARY')
  c.expectWord('TABLE')
  if (c.word('IF')) {
    c.expectWord('NOT')
    c.expectWord('EXISTS')
  }
  let name = c.ident()
  if (isPunct(c.peek, '.')) {
    c.i++
    name = c.ident()
  }
  if (!isPunct(c.peek, '(')) throw c.error('Expected a column list')
  const open = c.i
  const close = skipParens(tokens, open) - 1

  // Split the body at top-level commas.
  const items: [number, number][] = []
  let depth = 0
  let itemStart = open + 1
  for (let i = open + 1; i < close; i++) {
    if (isPunct(tokens[i], '(')) depth++
    else if (isPunct(tokens[i], ')')) depth--
    else if (depth === 0 && isPunct(tokens[i], ',')) {
      items.push([itemStart, i])
      itemStart = i + 1
    }
  }
  items.push([itemStart, close])

  const def: TableDef = {
    originalName: name,
    name,
    columns: [],
    primaryKey: [],
    autoincrement: false,
    constraints: [],
    withoutRowid: false,
    strict: false
  }
  const columns: ParsedColumn[] = []
  let pkConstraintSql: string | null = null

  for (const [a, b] of items) {
    const item = new Cursor(sql, tokens, a, b)
    const first = tokens[a]
    // Table constraints start with a keyword; a column named like one must be quoted.
    const isConstraint = first.kind === 'word' && TABLE_CONSTRAINT_START.includes(first.text.toUpperCase())
    if (!isConstraint) {
      const col = parseColumn(item)
      columns.push(col)
      def.columns.push(col.def)
      const pk = col.parts.find((p) => p.kind === 'pk')
      if (pk) {
        def.primaryKey = [col.def.name]
        def.autoincrement = /\bAUTOINCREMENT\b/i.test(pk.sql)
      }
      continue
    }
    const text = sql.slice(tokens[a].start, tokens[b - 1].end)
    if (item.word('CONSTRAINT')) item.ident()
    if (item.word('PRIMARY')) {
      item.expectWord('KEY')
      def.primaryKey = parseIndexedColumns(item)
      pkConstraintSql = text
    } else {
      def.constraints.push(text)
    }
  }

  // Table options: WITHOUT ROWID, STRICT (comma separated).
  const opts = new Cursor(sql, tokens, close + 1, tokens.length)
  while (!opts.done()) {
    if (opts.word('WITHOUT')) {
      opts.expectWord('ROWID')
      def.withoutRowid = true
    } else if (opts.word('STRICT')) {
      def.strict = true
    } else if (isPunct(opts.peek, ',') || isPunct(opts.peek, ';')) {
      opts.i++
    } else {
      throw opts.error('Unexpected table option')
    }
  }

  return { def, columns, pkConstraintSql }
}

/** Column names from an indexed-column list like `(a, b COLLATE nocase DESC)`. */
function parseIndexedColumns(c: Cursor): string[] {
  if (!isPunct(c.peek, '(')) throw c.error("Expected '('")
  const inner = new Cursor(c.sql, c.tokens, c.i + 1, skipParens(c.tokens, c.i) - 1)
  c.i = inner.end + 1
  const names: string[] = []
  while (!inner.done()) {
    names.push(inner.ident())
    while (!inner.done() && !isPunct(inner.peek, ',')) inner.i++
    inner.i++
  }
  return names
}

function parseConflictClause(c: Cursor): void {
  if (isWord(c.peek, 'ON') && isWord(c.at(1), 'CONFLICT')) {
    c.i += 2
    c.expectWord('ROLLBACK', 'ABORT', 'FAIL', 'IGNORE', 'REPLACE')
  }
}

function parseFkAction(c: Cursor): FkAction {
  if (c.word('SET')) return `SET ${c.expectWord('NULL', 'DEFAULT')}` as FkAction
  if (c.word('NO')) {
    c.expectWord('ACTION')
    return 'NO ACTION'
  }
  return c.expectWord('CASCADE', 'RESTRICT') as FkAction
}

function parseColumn(c: Cursor): ParsedColumn {
  const def = emptyColumn(c.ident())
  def.originalName = def.name

  // The type is everything up to the first constraint keyword, e.g. `VARCHAR(10)` or `UNSIGNED BIG INT`.
  const typeStart = c.i
  while (!c.done() && !(c.peek!.kind === 'word' && COLUMN_CONSTRAINT_START.includes(c.peek!.text.toUpperCase()))) {
    if (isPunct(c.peek, '(')) c.group()
    else c.i++
  }
  def.type = c.textFrom(typeStart)

  const parts: ColumnPart[] = []
  while (!c.done()) {
    const start = c.i
    if (c.word('CONSTRAINT')) c.ident()
    let kind: PartKind
    if (c.word('PRIMARY')) {
      c.expectWord('KEY')
      c.word('ASC', 'DESC')
      parseConflictClause(c)
      c.word('AUTOINCREMENT')
      kind = 'pk'
    } else if (c.word('NOT')) {
      c.expectWord('NULL')
      parseConflictClause(c)
      def.notNull = true
      kind = 'notnull'
    } else if (c.word('NULL')) {
      parseConflictClause(c)
      kind = 'null'
    } else if (c.word('UNIQUE')) {
      parseConflictClause(c)
      def.unique = true
      kind = 'unique'
    } else if (c.word('CHECK')) {
      def.check = c.group()
      kind = 'check'
    } else if (c.word('DEFAULT')) {
      const valueStart = c.i
      if (isPunct(c.peek, '(')) c.group()
      else {
        if (isPunct(c.peek, '-') || isPunct(c.peek, '+')) c.i++
        if (c.done()) throw c.error('Expected a default value')
        c.i++
      }
      def.defaultValue = c.textFrom(valueStart)
      kind = 'default'
    } else if (c.word('COLLATE')) {
      def.collate = c.ident()
      kind = 'collate'
    } else if (c.word('REFERENCES')) {
      def.references = parseReferences(c)
      kind = 'fk'
    } else if (isWord(c.peek, 'GENERATED', 'AS')) {
      if (c.word('GENERATED')) c.expectWord('ALWAYS')
      c.expectWord('AS')
      const expr = c.group()
      const stored = c.word('STORED')
      if (!stored) c.word('VIRTUAL')
      def.generated = { expr, stored }
      kind = 'generated'
    } else {
      throw c.error('Unrecognized column constraint')
    }
    parts.push({ kind, sql: c.textFrom(start) })
  }
  return { def, parts }
}

function parseReferences(c: Cursor): ForeignKeyRef {
  const ref: ForeignKeyRef = { table: c.ident(), column: null, onDelete: 'NO ACTION', onUpdate: 'NO ACTION' }
  if (isPunct(c.peek, '(')) ref.column = parseIndexedColumns(c)[0] ?? null
  for (;;) {
    if (c.word('ON')) {
      const which = c.expectWord('DELETE', 'UPDATE')
      const action = parseFkAction(c)
      if (which === 'DELETE') ref.onDelete = action
      else ref.onUpdate = action
    } else if (c.word('MATCH')) {
      c.ident()
    } else if (isWord(c.peek, 'NOT') && isWord(c.at(1), 'DEFERRABLE')) {
      c.i += 2
      if (c.word('INITIALLY')) c.expectWord('DEFERRED', 'IMMEDIATE')
    } else if (c.word('DEFERRABLE')) {
      if (c.word('INITIALLY')) c.expectWord('DEFERRED', 'IMMEDIATE')
    } else {
      return ref
    }
  }
}

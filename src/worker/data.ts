import type Database from 'better-sqlite3'
import type { CellValue, ColumnInfo, Filter, RowQuery, TableInfo } from '../shared/api'
import { quoteIdent } from '../shared/sql'

const BLOB_PREVIEW_BYTES = 32

export function tableInfo(db: Database.Database, table: string): TableInfo {
  const obj = db.prepare(`select type, sql from sqlite_schema where name = ? and type in ('table', 'view')`).get(table) as
    | { type: 'table' | 'view'; sql: string | null }
    | undefined
  if (!obj) throw new Error(`No such table: ${table}`)

  const raw = db.prepare(`select * from pragma_table_xinfo(?)`).all(table) as {
    name: string
    type: string
    notnull: number
    dflt_value: string | null
    pk: number
    hidden: number
  }[]
  const columns: ColumnInfo[] = raw
    .filter((c) => c.hidden !== 1) // 1 = hidden column of a virtual table
    .map((c) => ({
      name: c.name,
      type: c.type,
      notNull: c.notnull === 1,
      defaultValue: c.dflt_value,
      pk: c.pk,
      generated: c.hidden === 2 || c.hidden === 3
    }))

  const rowidAlias = obj.type === 'table' ? findRowidAlias(db, table, columns) : null
  return { name: table, kind: obj.type, columns, rowidAlias }
}

/**
 * Pick a name that selects the rowid: one that is not shadowed by a real column
 * and that SQLite accepts. WITHOUT ROWID tables accept none of them.
 */
function findRowidAlias(db: Database.Database, table: string, columns: ColumnInfo[]): string | null {
  const names = new Set(columns.map((c) => c.name.toLowerCase()))
  for (const alias of ['rowid', '_rowid_', 'oid']) {
    if (names.has(alias)) continue
    try {
      db.prepare(`select ${alias} from ${quoteIdent(table)} limit 0`)
      return alias
    } catch {
      return null
    }
  }
  return null
}

interface Compiled {
  sql: string
  params: unknown[]
}

function compileFilter(f: Filter, params: unknown[]): string {
  const col = quoteIdent(f.column)
  switch (f.op) {
    case 'is null':
      return `${col} is null`
    case 'is not null':
      return `${col} is not null`
    case 'in': {
      const items = (f.value ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '')
      if (items.length === 0) return '0'
      params.push(...items)
      return `${col} in (${items.map(() => '?').join(', ')})`
    }
    case '=':
    case '!=':
    case '<':
    case '<=':
    case '>':
    case '>=':
    case 'like':
    case 'not like':
      params.push(f.value ?? '')
      return `${col} ${f.op} ?`
    default:
      throw new Error(`Unknown filter operator: ${(f as Filter).op}`)
  }
}

/** Build the WHERE clause for a row query. Identifiers are quoted; values are always bound. */
export function compileWhere(q: Pick<RowQuery, 'filters' | 'search'>, columns: ColumnInfo[]): Compiled {
  const params: unknown[] = []
  const terms = q.filters.map((f) => compileFilter(f, params))
  if (q.search.trim() !== '') {
    const pattern = `%${q.search.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`
    const ors = columns.map((c) => {
      params.push(pattern)
      return `${quoteIdent(c.name)} like ? escape '\\'`
    })
    if (ors.length > 0) terms.push(`(${ors.join(' or ')})`)
  }
  return { sql: terms.length > 0 ? ` where ${terms.join(' and ')}` : '', params }
}

export function countRows(db: Database.Database, q: RowQuery): number {
  const info = tableInfo(db, q.table)
  const where = compileWhere(q, info.columns)
  return db
    .prepare(`select count(*) from ${quoteIdent(q.table)}${where.sql}`)
    .pluck()
    .get(...where.params) as number
}

/** SELECT for a table's rows under a query's filters and sort; optionally with the rowid first. */
export function buildSelect(
  db: Database.Database,
  q: RowQuery,
  withRowid: boolean
): { sql: string; params: unknown[]; info: TableInfo } {
  const info = tableInfo(db, q.table)
  const where = compileWhere(q, info.columns)
  const cols = info.columns.map((c) => quoteIdent(c.name))
  const select = withRowid && info.rowidAlias ? [info.rowidAlias, ...cols] : cols

  const order = q.sort.map((s) => `${quoteIdent(s.column)}${s.desc ? ' desc' : ''}`)
  // A rowid tiebreaker keeps paging stable when sorting by a column with duplicates.
  if (order.length > 0 && info.rowidAlias) order.push(info.rowidAlias)
  const orderSql = order.length > 0 ? ` order by ${order.join(', ')}` : ''
  return { sql: `select ${select.join(', ')} from ${quoteIdent(q.table)}${where.sql}${orderSql}`, params: where.params, info }
}

export function queryRows(db: Database.Database, q: RowQuery & { offset: number; limit: number }): CellValue[][] {
  const { sql, params } = buildSelect(db, q, true)
  const rows = db
    .prepare(`${sql} limit ? offset ?`)
    .raw()
    .safeIntegers()
    .all(...params, q.limit, q.offset) as unknown[][]
  return rows.map((r) => r.map(encodeValue))
}

export function encodeValue(v: unknown): CellValue {
  if (v === null || typeof v === 'number' || typeof v === 'string') return v
  if (typeof v === 'bigint') {
    return v >= Number.MIN_SAFE_INTEGER && v <= Number.MAX_SAFE_INTEGER ? Number(v) : { $t: 'int', v: v.toString() }
  }
  if (Buffer.isBuffer(v)) {
    return { $t: 'blob', size: v.length, hex: v.subarray(0, BLOB_PREVIEW_BYTES).toString('hex') }
  }
  throw new Error(`Unexpected SQLite value type: ${typeof v}`)
}

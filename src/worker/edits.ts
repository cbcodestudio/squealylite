import type Database from 'better-sqlite3'
import type { EditValue, RowKey, TableInfo } from '../shared/api'
import { affinity, quoteIdent } from '../shared/sql'
import { pkIndexes } from '../shared/rows'
import { tableInfo } from './data'
import type { Op, SqlChange } from './history'

export function decodeValue(v: EditValue): unknown {
  return typeof v === 'object' && v !== null ? BigInt(v.v) : v
}

/** Columns that identify a row, as SQL expressions. */
function keyColumns(info: TableInfo): string[] {
  if (info.rowidAlias) return [info.rowidAlias]
  const pk = pkIndexes(info)
  if (pk.length === 0) throw new Error(`Rows of ${info.name} cannot be edited: it has no rowid or primary key`)
  return pk.map((i) => quoteIdent(info.columns[i].name))
}

/** WHERE clause matching one row by raw key values. `is` so NULL key values still match. */
function whereKey(info: TableInfo, values: unknown[]): { sql: string; params: unknown[] } {
  const cols = keyColumns(info)
  return { sql: ` where ${cols.map((c) => `${c} is ?`).join(' and ')}`, params: values }
}

function keyValues(key: RowKey): unknown[] {
  return ('rowid' in key ? [key.rowid] : key.pk).map(decodeValue)
}

function requireTable(db: Database.Database, table: string): TableInfo {
  const info = tableInfo(db, table)
  if (info.kind !== 'table') throw new Error(`${table} is a view and cannot be edited`)
  return info
}

/** Columns that can be written explicitly (generated columns can't). */
function writableColumns(info: TableInfo): string[] {
  return info.columns.filter((c) => !c.generated).map((c) => quoteIdent(c.name))
}

/** Read a full row (rowid first if any) so it can be re-inserted exactly. */
function readRow(db: Database.Database, info: TableInfo, where: { sql: string; params: unknown[] }): unknown[] {
  const cols = [...(info.rowidAlias ? [info.rowidAlias] : []), ...writableColumns(info)]
  const rows = db
    .prepare(`select ${cols.join(', ')} from ${quoteIdent(info.name)}${where.sql}`)
    .raw()
    .safeIntegers()
    .all(...where.params) as unknown[][]
  if (rows.length !== 1) throw new Error('Row not found; it may have been changed or removed')
  return rows[0]
}

function insertOp(info: TableInfo, values: unknown[]): Op {
  const cols = [...(info.rowidAlias ? [info.rowidAlias] : []), ...writableColumns(info)]
  return {
    sql: `insert into ${quoteIdent(info.name)} (${cols.join(', ')}) values (${cols.map(() => '?').join(', ')})`,
    params: values
  }
}

function deleteOp(info: TableInfo, keyVals: unknown[]): Op {
  const w = whereKey(info, keyVals)
  return { sql: `delete from ${quoteIdent(info.name)}${w.sql}`, params: w.params }
}

/** Key values of a row read by readRow. */
function keyOfRow(info: TableInfo, row: unknown[]): unknown[] {
  if (info.rowidAlias) return [row[0]]
  const writable = info.columns.filter((c) => !c.generated)
  return pkIndexes(info).map((i) => row[writable.indexOf(info.columns[i])])
}

export function runOps(db: Database.Database, ops: Op[]): void {
  for (const op of ops) db.prepare(op.sql).run(...op.params)
}

export function updateCell(
  db: Database.Database,
  args: { table: string; key: RowKey; column: string; value: EditValue }
): SqlChange {
  const info = requireTable(db, args.table)
  const col = info.columns.find((c) => c.name === args.column)
  if (!col) throw new Error(`No such column: ${args.column}`)
  if (col.generated) throw new Error(`${args.column} is a generated column`)

  const oldKey = keyValues(args.key)
  const where = whereKey(info, oldKey)
  const table = quoteIdent(info.name)
  const target = quoteIdent(col.name)
  const value = decodeValue(args.value)

  const old = db
    .prepare(`select ${target} from ${table}${where.sql}`)
    .raw()
    .safeIntegers()
    .all(...where.params) as unknown[][]
  if (old.length !== 1) throw new Error('Row not found; it may have been changed or removed')

  // RETURNING gives the key after the update, which differs if a key column was edited.
  const newKey = db
    .prepare(`update ${table} set ${target} = ?${where.sql} returning ${keyColumns(info).join(', ')}`)
    .raw()
    .safeIntegers()
    .get(value, ...where.params) as unknown[]
  const newWhere = whereKey(info, newKey)

  return {
    kind: 'sql',
    label: `Edit ${col.name}`,
    redo: [{ sql: `update ${table} set ${target} = ?${where.sql}`, params: [value, ...where.params] }],
    undo: [{ sql: `update ${table} set ${target} = ?${newWhere.sql}`, params: [old[0][0], ...newWhere.params] }]
  }
}

/**
 * Insert a row of defaults. NOT NULL columns without a default get 0 or ''
 * depending on affinity so the insert doesn't fail outright.
 */
export function insertRow(db: Database.Database, args: { table: string }): SqlChange {
  const info = requireTable(db, args.table)
  const pk = pkIndexes(info)
  const fill = info.columns.filter(
    (c, i) =>
      c.notNull &&
      c.defaultValue === null &&
      !c.generated &&
      // An INTEGER PRIMARY KEY is the rowid and gets assigned automatically.
      !(info.rowidAlias && pk.length === 1 && pk[0] === i && c.type.toUpperCase() === 'INTEGER')
  )
  const table = quoteIdent(info.name)
  const returning = ` returning ${keyColumns(info).join(', ')}`
  const stmt =
    fill.length === 0
      ? db.prepare(`insert into ${table} default values${returning}`)
      : db.prepare(
          `insert into ${table} (${fill.map((c) => quoteIdent(c.name)).join(', ')}) values (${fill.map(() => '?').join(', ')})${returning}`
        )
  const params = fill.map((c) => {
    const a = affinity(c.type)
    return a === 'TEXT' || a === 'BLOB' ? '' : 0
  })
  const key = stmt.raw().safeIntegers().get(...params) as unknown[]
  const row = readRow(db, info, whereKey(info, key))

  return { kind: 'sql', label: 'Insert row', redo: [insertOp(info, row)], undo: [deleteOp(info, key)] }
}

export function deleteRows(db: Database.Database, args: { table: string; keys: RowKey[] }): SqlChange {
  const info = requireTable(db, args.table)
  const rows = args.keys.map((k) => readRow(db, info, whereKey(info, keyValues(k))))
  const deletes = rows.map((r) => deleteOp(info, keyOfRow(info, r)))
  runOps(db, deletes)
  return {
    kind: 'sql',
    label: rows.length === 1 ? 'Delete row' : `Delete ${rows.length} rows`,
    redo: deletes,
    undo: rows.map((r) => insertOp(info, r))
  }
}

/**
 * Whether changing rows of `table` can modify anything beyond those rows:
 * triggers, or foreign keys elsewhere with cascading actions. Such edits are
 * recorded as snapshots, because inverse SQL would not restore the side effects.
 */
export function hasSideEffects(db: Database.Database, table: string): boolean {
  const row = db
    .prepare(
      `select 1 from sqlite_schema where type = 'trigger' and tbl_name = @table
       union all
       select 1 from sqlite_schema m, pragma_foreign_key_list(m.name) f
       where m.type = 'table' and f."table" = @table collate nocase
         and (f.on_delete not in ('NO ACTION', 'RESTRICT') or f.on_update not in ('NO ACTION', 'RESTRICT'))
       limit 1`
    )
    .get({ table })
  return row !== undefined
}

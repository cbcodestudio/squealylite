import type Database from 'better-sqlite3'
import type { IndexDef, SchemaDraft } from '../../shared/schema'
import { parseCreateTable, type ParsedTable } from './parser'
import { isPunct, isWord, skipParens, tokenize } from './tokenizer'

/** Everything the planner needs to know about an existing table. */
export interface TableSnapshot {
  table: ParsedTable
  indexes: IndexDef[]
  /** CREATE TRIGGER statements on this table. */
  triggers: string[]
  /** Whether rows currently have a rowid that can be selected. */
  hasRowid: boolean
}

export function readTable(db: Database.Database, name: string): TableSnapshot {
  const row = db.prepare(`select name, sql from sqlite_schema where type = 'table' and name = ?`).get(name) as
    | { name: string; sql: string }
    | undefined
  if (!row) throw new Error(`No such table: ${name}`)
  if (/^sqlite_/i.test(row.name)) throw new Error(`${row.name} is an internal table and cannot be edited`)

  let table: ParsedTable
  try {
    table = parseCreateTable(row.sql)
  } catch (e) {
    throw new Error(`Could not read the definition of ${name}: ${(e as Error).message}`)
  }
  // The parser must agree with SQLite about the columns, or edits would be unsafe.
  const actual = (db.prepare(`select name from pragma_table_xinfo(?) where hidden != 1`).pluck().all(name) as string[])
  const parsed = table.def.columns.map((c) => c.name)
  if (actual.join('\u0000').toLowerCase() !== parsed.join('\u0000').toLowerCase()) {
    throw new Error(`Could not read the definition of ${name}: column list does not match SQLite's`)
  }

  const indexes = (
    db
      .prepare(`select name, sql from sqlite_schema where type = 'index' and tbl_name = ? and sql is not null order by name`)
      .all(name) as { name: string; sql: string }[]
  ).map((ix) => readIndex(db, ix.name, ix.sql))

  const triggers = db
    .prepare(`select sql from sqlite_schema where type = 'trigger' and tbl_name = ? order by name`)
    .pluck()
    .all(name) as string[]

  return { table, indexes, triggers, hasRowid: !table.def.withoutRowid }
}

function readIndex(db: Database.Database, name: string, sql: string): IndexDef {
  const cols = db
    .prepare(`select cid, name, desc, coll from pragma_index_xinfo(?) where key = 1 order by seqno`)
    .all(name) as { cid: number; name: string | null; desc: number; coll: string }[]
  const unique = /^\s*create\s+unique\b/i.test(sql)
  const where = indexWhere(sql)
  // Expression columns (cid -2) and custom collations aren't modelled; such indexes are kept verbatim.
  if (cols.some((c) => c.cid === -2 || c.name === null || c.coll.toUpperCase() !== 'BINARY')) {
    return { originalName: name, name, unique, columns: [], where, sql }
  }
  return {
    originalName: name,
    name,
    unique,
    columns: cols.map((c) => ({ name: c.name!, desc: c.desc === 1 })),
    where,
    sql: null
  }
}

/** The WHERE clause of a partial index, if any. */
function indexWhere(sql: string): string | null {
  const tokens = tokenize(sql)
  const open = tokens.findIndex((t) => isPunct(t, '('))
  if (open === -1) return null
  const after = skipParens(tokens, open)
  if (!isWord(tokens[after], 'WHERE') || !tokens[after + 1]) return null
  return sql.slice(tokens[after + 1].start, tokens[tokens.length - 1].end).replace(/;\s*$/, '')
}

/** The editable draft for an existing table. */
export function readDraft(db: Database.Database, name: string): SchemaDraft {
  const snap = readTable(db, name)
  return { table: snap.table.def, indexes: snap.indexes }
}

import type Database from 'better-sqlite3'
import { quoteIdent } from '../../shared/sql'

/** A literal that reads back as the same value and storage class. */
export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'NULL'
    if (!Number.isFinite(v)) return v > 0 ? '1e999' : '-1e999'
    // Shortest round-trip form, kept REAL: "1" would read back as INTEGER.
    const s = String(v)
    return /[.eE]/.test(s) ? s : s + '.0'
  }
  if (Buffer.isBuffer(v)) return `X'${v.toString('hex').toUpperCase()}'`
  const s = String(v)
  // A NUL would end the statement text early in some tools; hex keeps it exact.
  if (s.includes('\0')) return `CAST(X'${Buffer.from(s, 'utf8').toString('hex').toUpperCase()}' AS TEXT)`
  return `'${s.replaceAll("'", "''")}'`
}

/** Builds INSERT statements for rows of one table. */
export function insertWriter(table: string, columns: string[]): (row: unknown[]) => string {
  const head = `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(', ')}) VALUES (`
  return (row) => head + row.map(sqlLiteral).join(', ') + ');\n'
}

interface TableEntry {
  name: string
  type: 'table' | 'view' | 'shadow' | 'virtual'
}

/**
 * Write the whole database as an SQL script that recreates it: tables and
 * their rows, then indexes, views and triggers, in one transaction. Rows are
 * passed to `write` as they are read. Returns the number of rows written.
 */
export function dumpDatabase(db: Database.Database, write: (s: string) => void): number {
  const schema = db
    .prepare(`select type, name, tbl_name as tbl, sql from sqlite_schema where sql is not null order by rowid`)
    .all() as { type: string; name: string; tbl: string; sql: string }[]
  const kinds = new Map(
    (db.prepare(`select name, type from pragma_table_list where schema = 'main'`).all() as TableEntry[]).map((t) => [
      t.name,
      t.type
    ])
  )

  write('PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n')
  let n = 0
  for (const obj of schema) {
    if (obj.type !== 'table') continue
    const kind = kinds.get(obj.name)
    // Shadow tables (FTS, R*Tree storage) are created and filled by their virtual table.
    if (kind === 'shadow' || obj.name.startsWith('sqlite_')) continue
    write(obj.sql + ';\n')
    n += dumpRows(db, obj.name, write)
  }

  const seq = db.prepare(`select 1 from sqlite_schema where name = 'sqlite_sequence'`).get()
  if (seq) {
    const rows = db.prepare(`select name, seq from sqlite_sequence`).raw().safeIntegers().all() as unknown[][]
    if (rows.length > 0) {
      write('DELETE FROM sqlite_sequence;\n')
      const insert = insertWriter('sqlite_sequence', ['name', 'seq'])
      for (const r of rows) write(insert(r))
    }
  }

  for (const type of ['index', 'view', 'trigger']) {
    for (const obj of schema) {
      if (obj.type !== type || kinds.get(obj.tbl) === 'shadow') continue
      write(obj.sql + ';\n')
    }
  }
  write('COMMIT;\n')
  return n
}

function dumpRows(db: Database.Database, table: string, write: (s: string) => void): number {
  // Generated columns (hidden 2, 3) and hidden virtual-table columns (1) can't be inserted.
  const cols = (
    db.prepare(`select name, hidden from pragma_table_xinfo(?)`).all(table) as { name: string; hidden: number }[]
  )
    .filter((c) => c.hidden === 0)
    .map((c) => c.name)
  if (cols.length === 0) return 0
  const stmt = db.prepare(`select ${cols.map(quoteIdent).join(', ')} from ${quoteIdent(table)}`)
  stmt.raw().safeIntegers()
  const insert = insertWriter(table, cols)
  let n = 0
  for (const row of stmt.iterate() as IterableIterator<unknown[]>) {
    write(insert(row))
    n++
  }
  return n
}

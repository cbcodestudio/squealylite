import { closeSync, openSync, writeSync } from 'node:fs'
import type Database from 'better-sqlite3'
import type { ExportFormat, ExportSource, TableInfo } from '../../shared/api'
import { buildSelect } from '../data'
import { dumpDatabase, insertWriter } from './sql-dump'

const FLUSH_BYTES = 1 << 20

function statementFor(
  db: Database.Database,
  source: ExportSource
): { stmt: Database.Statement; params: unknown[]; info?: TableInfo } {
  if (source.kind === 'table') {
    const { sql, params, info } = buildSelect(db, source.query, false)
    return { stmt: db.prepare(sql), params, info }
  }
  const stmt = db.prepare(source.sql)
  if (!stmt.reader || !stmt.readonly) throw new Error('Only a single read-only query can be exported')
  return { stmt, params: [] }
}

function csvField(v: unknown): string {
  if (v === null) return ''
  const s = Buffer.isBuffer(v) ? v.toString('base64') : String(v)
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}

function jsonValue(v: unknown): string {
  // BigInt digits are valid JSON numbers and keep 64-bit integers exact.
  if (typeof v === 'bigint') return v.toString()
  if (Buffer.isBuffer(v)) return JSON.stringify(v.toString('base64'))
  if (typeof v === 'number' && !Number.isFinite(v)) return 'null'
  return JSON.stringify(v)
}

/** Open `path` and pass `body` a buffered writer; the file is flushed and closed afterwards. */
function withFile<T>(path: string, body: (write: (s: string) => void) => T): T {
  const fd = openSync(path, 'w')
  let buf = ''
  const write = (s: string) => {
    buf += s
    if (buf.length >= FLUSH_BYTES) {
      writeSync(fd, buf)
      buf = ''
    }
  }
  try {
    const result = body(write)
    writeSync(fd, buf)
    return result
  } finally {
    closeSync(fd)
  }
}

/**
 * Stream rows to a file as CSV (RFC 4180, header row), JSON (array of objects;
 * BLOBs base64) or SQL (INSERT statements into the source table).
 */
export function exportRows(db: Database.Database, source: ExportSource, format: ExportFormat, path: string): number {
  const { stmt, params, info } = statementFor(db, source)
  if (format === 'sql' && !info) throw new Error('Only a table can be exported as SQL')
  stmt.raw().safeIntegers()
  const rows = () => stmt.iterate(...params) as IterableIterator<unknown[]>
  const columns = stmt.columns().map((c) => c.name)
  return withFile(path, (write) => {
    let n = 0
    if (format === 'csv') {
      write(columns.map(csvField).join(',') + '\r\n')
      for (const row of rows()) {
        write(row.map(csvField).join(',') + '\r\n')
        n++
      }
    } else if (format === 'sql') {
      // Generated columns are computed by SQLite and can't be inserted.
      const keep = info!.columns.flatMap((c, i) => (c.generated ? [] : [i]))
      const insert = insertWriter(info!.name, keep.map((i) => columns[i]))
      write('BEGIN TRANSACTION;\n')
      for (const row of rows()) {
        write(insert(keep.map((i) => row[i])))
        n++
      }
      write('COMMIT;\n')
    } else {
      const keys = columns.map((c) => JSON.stringify(c))
      write('[')
      for (const row of rows()) {
        write(`${n === 0 ? '' : ','}\n  {${row.map((v, i) => `${keys[i]}: ${jsonValue(v)}`).join(', ')}}`)
        n++
      }
      write(n === 0 ? ']\n' : '\n]\n')
    }
    return n
  })
}

/** Write the whole database to a file as an SQL script (schema and data). */
export function exportDatabase(db: Database.Database, path: string): number {
  return withFile(path, (write) => dumpDatabase(db, write))
}

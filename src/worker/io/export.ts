import { closeSync, openSync, writeSync } from 'node:fs'
import type Database from 'better-sqlite3'
import type { ExportFormat, ExportSource } from '../../shared/api'
import { buildSelect } from '../data'

const FLUSH_BYTES = 1 << 20

function statementFor(db: Database.Database, source: ExportSource): { stmt: Database.Statement; params: unknown[] } {
  if (source.kind === 'table') {
    const { sql, params } = buildSelect(db, source.query, false)
    return { stmt: db.prepare(sql), params }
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

/** Stream rows to a file as CSV (RFC 4180, header row) or JSON (array of objects). BLOBs are base64. */
export function exportRows(db: Database.Database, source: ExportSource, format: ExportFormat, path: string): number {
  const { stmt, params } = statementFor(db, source)
  stmt.raw().safeIntegers()
  const rows = () => stmt.iterate(...params) as IterableIterator<unknown[]>
  const columns = stmt.columns().map((c) => c.name)
  const fd = openSync(path, 'w')
  let buf = ''
  const write = (s: string) => {
    buf += s
    if (buf.length >= FLUSH_BYTES) {
      writeSync(fd, buf)
      buf = ''
    }
  }
  let n = 0
  try {
    if (format === 'csv') {
      write(columns.map(csvField).join(',') + '\r\n')
      for (const row of rows()) {
        write(row.map(csvField).join(',') + '\r\n')
        n++
      }
    } else {
      const keys = columns.map((c) => JSON.stringify(c))
      write('[')
      for (const row of rows()) {
        write(`${n === 0 ? '' : ','}\n  {${row.map((v, i) => `${keys[i]}: ${jsonValue(v)}`).join(', ')}}`)
        n++
      }
      write(n === 0 ? ']\n' : '\n]\n')
    }
    writeSync(fd, buf)
  } finally {
    closeSync(fd)
  }
  return n
}

import { closeSync, createReadStream, openSync, readSync } from 'node:fs'
import type Database from 'better-sqlite3'
import { parse } from 'csv-parse'
import type { CsvOptions, CsvPreview, ImportTarget } from '../../shared/api'
import { quoteIdent } from '../../shared/sql'

const SAMPLE_BYTES = 64 * 1024
const SAMPLE_ROWS = 1000
const PREVIEW_ROWS = 20
const DELIMITERS = [',', ';', '\t', '|']

function readSample(path: string): string {
  const fd = openSync(path, 'r')
  try {
    const buf = Buffer.alloc(SAMPLE_BYTES)
    return buf.subarray(0, readSync(fd, buf, 0, SAMPLE_BYTES, 0)).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

function countOutsideQuotes(line: string, ch: string): number {
  let n = 0
  let quoted = false
  for (const c of line) {
    if (c === '"') quoted = !quoted
    else if (c === ch && !quoted) n++
  }
  return n
}

/** Pick the delimiter that appears most, and most consistently, across the first lines. */
export function detectDelimiter(sample: string): string {
  const lines = sample.split(/\r?\n/).filter((l) => l.length > 0).slice(0, 20)
  let best = ','
  let bestScore = 0
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => countOutsideQuotes(l, d))
    const consistent = counts.every((c) => c === counts[0])
    const score = Math.min(...counts) * (consistent ? 2 : 1)
    if (score > bestScore) {
      best = d
      bestScore = score
    }
  }
  return best
}

const INT_RE = /^[+-]?\d+$/
const REAL_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/

/** Suggest a column type. Numbers with leading zeros (zip codes, IDs) stay TEXT so the zeros survive. */
export function inferType(values: string[]): string {
  const vals = values.map((v) => v.trim()).filter((v) => v !== '')
  if (vals.length === 0) return 'TEXT'
  const leadingZero = (v: string) => /^[+-]?0\d/.test(v)
  if (vals.every((v) => INT_RE.test(v) && !leadingZero(v))) return 'INTEGER'
  if (vals.every((v) => REAL_RE.test(v) && !leadingZero(v))) return 'REAL'
  return 'TEXT'
}

function records(path: string, delimiter: string): AsyncIterable<string[]> {
  return createReadStream(path).pipe(
    parse({ delimiter, bom: true, relax_column_count: true, relax_quotes: true, skip_empty_lines: true })
  )
}

/** Unique, non-empty column names from a header row. */
function columnNames(header: string[], width: number): string[] {
  const seen = new Set<string>()
  return Array.from({ length: width }, (_, i) => {
    const base = header[i]?.trim() || `column${i + 1}`
    let name = base
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${base}_${n}`
    seen.add(name.toLowerCase())
    return name
  })
}

export async function previewCsv(path: string, options: CsvOptions): Promise<CsvPreview> {
  const delimiter = options.delimiter ?? detectDelimiter(readSample(path))
  const sample: string[][] = []
  for await (const r of records(path, delimiter)) {
    sample.push(r)
    if (sample.length > SAMPLE_ROWS) break
  }
  const header = options.header ? (sample.shift() ?? []) : []
  const width = Math.max(header.length, ...sample.map((r) => r.length), 0)
  const columns = columnNames(header, width)
  return {
    delimiter,
    columns,
    rows: sample.slice(0, PREVIEW_ROWS),
    types: columns.map((_, i) => inferType(sample.map((r) => r[i] ?? '')))
  }
}

/**
 * Import a CSV file in one transaction. Values are inserted as text (or NULL)
 * and converted by the column's type affinity.
 */
export async function importCsv(
  db: Database.Database,
  path: string,
  options: CsvOptions,
  target: ImportTarget
): Promise<number> {
  const delimiter = options.delimiter ?? detectDelimiter(readSample(path))
  let sources: number[]
  let insertSql: string
  if (target.kind === 'new') {
    if (!target.table.trim()) throw new Error('The new table needs a name')
    if (target.columns.length === 0) throw new Error('There are no columns to import')
    const defs = target.columns.map((c) => `${quoteIdent(c.name)}${c.type.trim() ? ' ' + c.type.trim() : ''}`)
    db.exec(`CREATE TABLE ${quoteIdent(target.table)} (\n  ${defs.join(',\n  ')}\n)`)
    sources = target.columns.map((_, i) => i)
    insertSql = `INSERT INTO ${quoteIdent(target.table)} VALUES (${sources.map(() => '?').join(', ')})`
  } else {
    sources = target.mapping.flatMap((col, i) => (col === null ? [] : [i]))
    if (sources.length === 0) throw new Error('Map at least one CSV column to a table column')
    const cols = sources.map((i) => quoteIdent(target.mapping[i]!))
    insertSql = `INSERT INTO ${quoteIdent(target.table)} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
  }

  const insert = db.prepare(insertSql)
  let n = 0
  let first = true
  for await (const r of records(path, delimiter)) {
    if (first && options.header) {
      first = false
      continue
    }
    first = false
    const values = sources.map((i) => {
      const v = r[i] ?? ''
      return options.emptyAsNull && v === '' ? null : v
    })
    try {
      insert.run(...values)
    } catch (e) {
      throw new Error(`Row ${n + 1}: ${(e as Error).message}`)
    }
    n++
  }
  return n
}

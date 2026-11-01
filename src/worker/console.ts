import type Database from 'better-sqlite3'
import type { StatementResult } from '../shared/api'
import { encodeValue } from './data'
import { isPunct, isWord, tokenize } from './schema/tokenizer'

/**
 * Split a script into statements at top-level semicolons. Semicolons inside a
 * CREATE TRIGGER body (BEGIN … END, with nested CASE … END) don't split.
 */
export function splitStatements(script: string): string[] {
  const tokens = tokenize(script)
  const out: string[] = []
  let start = 0
  let depth = 0
  const startsTrigger = (i: number) =>
    isWord(tokens[i], 'CREATE') &&
    (isWord(tokens[i + 1], 'TRIGGER') || (isWord(tokens[i + 1], 'TEMP', 'TEMPORARY') && isWord(tokens[i + 2], 'TRIGGER')))
  let inTrigger = startsTrigger(0)
  tokens.forEach((t, i) => {
    if (inTrigger && isWord(t, 'BEGIN', 'CASE')) depth++
    else if (inTrigger && isWord(t, 'END')) depth--
    if (isPunct(t, ';') && depth <= 0) {
      if (i > start) out.push(script.slice(tokens[start].start, tokens[i - 1].end))
      start = i + 1
      depth = 0
      inTrigger = startsTrigger(start)
    }
  })
  if (start < tokens.length) out.push(script.slice(tokens[start].start, tokens[tokens.length - 1].end))
  return out
}

const TRANSACTION_CONTROL = ['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE']

/**
 * Run statements in order, stopping at the first error. Result rows are capped
 * at `maxRows` per statement. `beforeWrite` is called once, before the first
 * statement that can modify the database.
 */
export function runScript(
  db: Database.Database,
  statements: string[],
  maxRows: number,
  beforeWrite: () => void
): StatementResult[] {
  const results: StatementResult[] = []
  let wrote = false
  for (const sql of statements) {
    const started = performance.now()
    const ms = () => Math.round((performance.now() - started) * 10) / 10
    try {
      if (isWord(tokenize(sql)[0], ...TRANSACTION_CONTROL)) {
        throw new Error('Transactions are managed by the editor: every run can be undone as a whole')
      }
      const stmt = db.prepare(sql)
      if (!stmt.readonly && !wrote) {
        beforeWrite()
        wrote = true
      }
      if (stmt.reader) {
        const columns = stmt.columns().map((c) => c.name)
        const rows: ReturnType<typeof encodeValue>[][] = []
        let truncated = false
        for (const row of stmt.raw().safeIntegers().iterate() as IterableIterator<unknown[]>) {
          if (rows.length === maxRows) {
            truncated = true
            break
          }
          rows.push(row.map(encodeValue))
        }
        results.push({ kind: 'rows', sql, columns, rows, truncated, ms: ms() })
      } else {
        const info = stmt.run()
        results.push({ kind: 'changes', sql, changes: info.changes, ms: ms() })
      }
    } catch (e) {
      results.push({ kind: 'error', sql, message: (e as Error).message, ms: ms() })
      break
    }
  }
  return results
}

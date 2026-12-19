import { parentPort } from 'node:worker_threads'
import type Database from 'better-sqlite3'
import type {
  SchemaObject,
  SessionState,
  WorkerArgs,
  WorkerMethod,
  WorkerRequest,
  WorkerResponse,
  WorkerResult
} from '../shared/api'
import { quoteIdent } from '../shared/sql'
import { countRows, queryRows, tableInfo } from './data'
import { DbSession } from './db-session'
import { deleteRows, insertRow, updateCell } from './edits'
import { importCsv, previewCsv } from './io/csv'
import { exportDatabase, exportRows } from './io/export'
import { applyPlan } from './schema/apply'
import { readDraft, readTable } from './schema/introspect'
import { planSchema } from './schema/planner'
import type { SchemaDraft } from '../shared/schema'

const CLEAN: SessionState = {
  dirty: false,
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
  historyTruncated: false
}

let session: DbSession | null = null

function requireSession(): DbSession {
  if (!session) throw new Error('No database is open')
  return session
}

function requireDb(): Database.Database {
  return requireSession().db
}

function plan(draft: SchemaDraft) {
  const db = requireDb()
  const snap = draft.table.originalName === null ? null : readTable(db, draft.table.originalName)
  const names = db.prepare(`select name from sqlite_schema`).pluck().all() as string[]
  return planSchema(snap, draft, names)
}

type Handlers = { [M in WorkerMethod]: (args: WorkerArgs<M>) => WorkerResult<M> | Promise<WorkerResult<M>> }

const handlers: Handlers = {
  open({ path }) {
    session?.close()
    session = DbSession.load(path)
    const { v } = session.db.prepare('select sqlite_version() as v').get() as { v: string }
    return { sqliteVersion: v }
  },

  save({ path }) {
    return requireSession().save(path)
  },

  reload({ path, ifClean }) {
    const s = requireSession()
    // An edit may have been queued after main decided the database was clean.
    if (ifClean && s.history.dirty) return { changed: false, skipped: true }
    return { changed: s.reload(path), skipped: false }
  },

  listObjects() {
    return requireDb()
      .prepare(
        `select type, name, tbl_name as tableName, sql from sqlite_schema
         where name not like 'sqlite_%' order by type, name`
      )
      .all() as SchemaObject[]
  },

  rowCount({ table }) {
    const row = requireDb().prepare(`select count(*) as n from ${quoteIdent(table)}`).get() as { n: number }
    return row.n
  },

  tableInfo({ table }) {
    return tableInfo(requireDb(), table)
  },

  countRows(q) {
    return countRows(requireDb(), q)
  },

  queryRows(q) {
    return { rows: queryRows(requireDb(), q) }
  },

  updateCell(args) {
    requireSession().mutate(args.table, (db) => updateCell(db, args))
  },

  insertRow(args) {
    requireSession().mutate(args.table, (db) => insertRow(db, args))
  },

  deleteRows(args) {
    if (args.keys.length === 0) return
    requireSession().mutate(args.table, (db) => deleteRows(db, args))
  },

  undo() {
    return requireSession().undo()
  },

  redo() {
    return requireSession().redo()
  },

  getSchema({ table }) {
    return readDraft(requireDb(), table)
  },

  planSchema({ draft }) {
    return plan(draft)
  },

  applySchema({ draft }) {
    const p = plan(draft)
    if (p.statements.length === 0) return
    const verb = draft.table.originalName === null ? 'Create' : 'Alter'
    requireSession().mutateSchema(`${verb} table ${draft.table.name}`, (db) => applyPlan(db, p))
  },

  execute({ sql, maxRows }) {
    return requireSession().runScript(sql, maxRows)
  },

  exportRows({ source, format, path }) {
    return { rows: exportRows(requireDb(), source, format, path) }
  },

  exportDatabase({ path }) {
    return { rows: exportDatabase(requireDb(), path) }
  },

  previewCsv({ path, options }) {
    return previewCsv(path, options)
  },

  async importCsv({ path, options, target }) {
    const rows = await requireSession().mutateAsync('Import CSV', (db) => importCsv(db, path, options, target))
    return { rows }
  },

  dropTable({ table }) {
    readTable(requireDb(), table)
    requireSession().mutateSchema(`Drop table ${table}`, (db) => db.exec(`DROP TABLE ${quoteIdent(table)}`))
  }
}

// Handle one request at a time: an async handler (e.g. a streaming import holding
// a transaction open) must not interleave with other calls.
let queue: Promise<void> = Promise.resolve()
parentPort!.on('message', (req: WorkerRequest) => {
  queue = queue.then(() => handle(req))
})

async function handle(req: WorkerRequest): Promise<void> {
  let res: WorkerResponse
  try {
    const handler = handlers[req.method] as (args: unknown) => unknown
    if (!handler) throw new Error(`Unknown method: ${req.method}`)
    res = { id: req.id, ok: true, result: await handler(req.args), state: session?.state() ?? CLEAN }
  } catch (e) {
    const err = e as { message?: string; code?: string }
    res = { id: req.id, ok: false, error: { message: err.message ?? String(e), code: err.code }, state: session?.state() ?? CLEAN }
  }
  parentPort!.postMessage(res)
}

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
  }
}

parentPort!.on('message', async (req: WorkerRequest) => {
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
})

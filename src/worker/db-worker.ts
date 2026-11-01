import { parentPort } from 'node:worker_threads'
import type Database from 'better-sqlite3'
import type { SchemaObject, WorkerArgs, WorkerMethod, WorkerRequest, WorkerResponse, WorkerResult } from '../shared/api'
import { quoteIdent } from '../shared/sql'
import { countRows, queryRows, tableInfo } from './data'
import { loadIntoMemory, saveToFile } from './session'

let db: Database.Database | null = null
let dirty = false

function requireDb(): Database.Database {
  if (!db) throw new Error('No database is open')
  return db
}

type Handlers = { [M in WorkerMethod]: (args: WorkerArgs<M>) => WorkerResult<M> | Promise<WorkerResult<M>> }

const handlers: Handlers = {
  open({ path }) {
    db?.close()
    db = loadIntoMemory(path)
    dirty = false
    const { v } = db.prepare('select sqlite_version() as v').get() as { v: string }
    return { sqliteVersion: v }
  },

  async save({ path }) {
    await saveToFile(requireDb(), path)
    dirty = false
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
  }
}

parentPort!.on('message', async (req: WorkerRequest) => {
  let res: WorkerResponse
  try {
    const handler = handlers[req.method] as (args: unknown) => unknown
    if (!handler) throw new Error(`Unknown method: ${req.method}`)
    res = { id: req.id, ok: true, result: await handler(req.args), dirty }
  } catch (e) {
    const err = e as { message?: string; code?: string }
    res = { id: req.id, ok: false, error: { message: err.message ?? String(e), code: err.code }, dirty }
  }
  parentPort!.postMessage(res)
})

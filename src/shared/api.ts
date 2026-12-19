// Contract shared by the renderer, main process and DB workers.

import type { SchemaDraft, SchemaPlan } from './schema'

export type SchemaObjectType = 'table' | 'view' | 'index' | 'trigger'

export interface SchemaObject {
  type: SchemaObjectType
  name: string
  tableName: string
  sql: string | null
}

/** Per-database edit state, reported by the worker after every call. */
export interface SessionState {
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  undoLabel: string | null
  redoLabel: string | null
  /** Older history was dropped to stay within the undo memory budget. */
  historyTruncated: boolean
}

/** What the renderer knows about an open database. File paths stay in main. */
export interface SessionInfo extends SessionState {
  tabId: string
  name: string
  sizeBytes: number
}

export interface ColumnInfo {
  name: string
  /** Declared type as written in the schema; may be empty. */
  type: string
  notNull: boolean
  defaultValue: string | null
  /** 1-based position in the primary key, or 0. */
  pk: number
  /** Generated column (hidden=2 virtual, 3 stored in PRAGMA table_xinfo). */
  generated: boolean
}

export interface TableInfo {
  name: string
  kind: 'table' | 'view'
  columns: ColumnInfo[]
  /** Name to select the rowid by, or null for views, WITHOUT ROWID tables, or when every alias is shadowed. */
  rowidAlias: string | null
}

/**
 * A cell value as sent to the renderer. Integers outside the JS safe range and
 * BLOBs get tagged forms so nothing is silently corrupted or shipped in bulk.
 */
export type CellValue =
  | null
  | number
  | string
  | { $t: 'int'; v: string }
  | { $t: 'blob'; size: number; hex: string }

/** A value sent from the renderer to be written. BLOBs cannot be written from the grid. */
export type EditValue = null | number | string | { $t: 'int'; v: string }

/** Identifies one row: by rowid, or by primary key values in PK order. */
export type RowKey = { rowid: EditValue } | { pk: EditValue[] }

export type FilterOp = '=' | '!=' | '<' | '<=' | '>' | '>=' | 'like' | 'not like' | 'is null' | 'is not null' | 'in'

export interface Filter {
  column: string
  op: FilterOp
  value?: string
}

export interface Sort {
  column: string
  desc: boolean
}

export interface RowQuery {
  table: string
  filters: Filter[]
  sort: Sort[]
  search: string
}

export interface RowPage {
  /** One entry per row: the rowid (if any) followed by every column, in TableInfo order. */
  rows: CellValue[][]
}

export type StatementResult =
  | { kind: 'rows'; sql: string; columns: string[]; rows: CellValue[][]; truncated: boolean; ms: number }
  | { kind: 'changes'; sql: string; changes: number; ms: number }
  | { kind: 'error'; sql: string; message: string; ms: number }

/** 'sql' writes INSERT statements and is only for table sources. */
export type ExportFormat = 'csv' | 'json' | 'sql'
export type ExportSource = { kind: 'table'; query: RowQuery } | { kind: 'sql'; sql: string }

export interface CsvOptions {
  /** Field delimiter, or null to detect it. */
  delimiter: string | null
  /** First row holds column names. */
  header: boolean
  /** Import empty fields as NULL rather than ''. */
  emptyAsNull: boolean
}

export interface CsvPreview {
  delimiter: string
  columns: string[]
  /** The first rows of data, for display. */
  rows: string[][]
  /** Suggested column types inferred from the sampled rows. */
  types: string[]
}

export type ImportTarget =
  | { kind: 'new'; table: string; columns: { name: string; type: string }[] }
  /** mapping[i] is the table column for CSV column i, or null to skip it. */
  | { kind: 'existing'; table: string; mapping: (string | null)[] }

/** Methods implemented by the DB worker: name → [args, result]. */
export interface WorkerMethods {
  open: [{ path: string }, { sqliteVersion: string }]
  save: [{ path: string }, void]
  /** Load the file's current contents as one undoable step; `changed` is false if it matched. */
  reload: [{ path: string; ifClean: boolean }, { changed: boolean; skipped: boolean }]
  listObjects: [void, SchemaObject[]]
  rowCount: [{ table: string }, number]
  tableInfo: [{ table: string }, TableInfo]
  countRows: [RowQuery, number]
  queryRows: [RowQuery & { offset: number; limit: number }, RowPage]
  updateCell: [{ table: string; key: RowKey; column: string; value: EditValue }, void]
  insertRow: [{ table: string }, void]
  deleteRows: [{ table: string; keys: RowKey[] }, void]
  undo: [void, string | null]
  redo: [void, string | null]
  getSchema: [{ table: string }, SchemaDraft]
  planSchema: [{ draft: SchemaDraft }, SchemaPlan]
  applySchema: [{ draft: SchemaDraft }, void]
  dropTable: [{ table: string }, void]
  execute: [{ sql: string; maxRows: number }, StatementResult[]]
  exportRows: [{ source: ExportSource; format: ExportFormat; path: string }, { rows: number }]
  exportDatabase: [{ path: string }, { rows: number }]
  previewCsv: [{ path: string; options: CsvOptions }, CsvPreview]
  importCsv: [{ path: string; options: CsvOptions; target: ImportTarget }, { rows: number }]
}

export type WorkerMethod = keyof WorkerMethods
export type WorkerArgs<M extends WorkerMethod> = WorkerMethods[M][0]
export type WorkerResult<M extends WorkerMethod> = WorkerMethods[M][1]

/** Worker methods the renderer may call directly. Anything touching file paths is excluded. */
export const RENDERER_METHODS = [
  'listObjects',
  'rowCount',
  'tableInfo',
  'countRows',
  'queryRows',
  'updateCell',
  'insertRow',
  'deleteRows',
  'undo',
  'redo',
  'getSchema',
  'planSchema',
  'applySchema',
  'dropTable',
  'execute'
] as const satisfies readonly WorkerMethod[]
export type RendererMethod = (typeof RENDERER_METHODS)[number]

export interface WorkerRequest {
  id: number
  method: WorkerMethod
  args: unknown
}

export type WorkerResponse =
  | { id: number; ok: true; result: unknown; state: SessionState }
  | { id: number; ok: false; error: { message: string; code?: string }; state: SessionState }

export type MenuCommand = 'open' | 'save' | 'saveAs' | 'closeTab' | 'undo' | 'redo' | 'importCsv' | 'exportSql'

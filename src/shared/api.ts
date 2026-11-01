// Contract shared by the renderer, main process and DB workers.

export type SchemaObjectType = 'table' | 'view' | 'index' | 'trigger'

export interface SchemaObject {
  type: SchemaObjectType
  name: string
  tableName: string
  sql: string | null
}

/** What the renderer knows about an open database. File paths stay in main. */
export interface SessionInfo {
  tabId: string
  name: string
  sizeBytes: number
  dirty: boolean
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

/** Methods implemented by the DB worker: name → [args, result]. */
export interface WorkerMethods {
  open: [{ path: string }, { sqliteVersion: string }]
  save: [{ path: string }, void]
  listObjects: [void, SchemaObject[]]
  rowCount: [{ table: string }, number]
  tableInfo: [{ table: string }, TableInfo]
  countRows: [RowQuery, number]
  queryRows: [RowQuery & { offset: number; limit: number }, RowPage]
}

export type WorkerMethod = keyof WorkerMethods
export type WorkerArgs<M extends WorkerMethod> = WorkerMethods[M][0]
export type WorkerResult<M extends WorkerMethod> = WorkerMethods[M][1]

/** Worker methods the renderer may call directly. Anything touching file paths is excluded. */
export const RENDERER_METHODS = ['listObjects', 'rowCount', 'tableInfo', 'countRows', 'queryRows'] as const satisfies readonly WorkerMethod[]
export type RendererMethod = (typeof RENDERER_METHODS)[number]

export interface WorkerRequest {
  id: number
  method: WorkerMethod
  args: unknown
}

export type WorkerResponse =
  | { id: number; ok: true; result: unknown; dirty: boolean }
  | { id: number; ok: false; error: { message: string; code?: string }; dirty: boolean }

export type MenuCommand = 'open' | 'save' | 'saveAs' | 'closeTab'

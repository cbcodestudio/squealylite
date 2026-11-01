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

/** Methods implemented by the DB worker: name → [args, result]. */
export interface WorkerMethods {
  open: [{ path: string }, { sqliteVersion: string }]
  save: [{ path: string }, void]
  listObjects: [void, SchemaObject[]]
  rowCount: [{ table: string }, number]
}

export type WorkerMethod = keyof WorkerMethods
export type WorkerArgs<M extends WorkerMethod> = WorkerMethods[M][0]
export type WorkerResult<M extends WorkerMethod> = WorkerMethods[M][1]

/** Worker methods the renderer may call directly. Anything touching file paths is excluded. */
export const RENDERER_METHODS = ['listObjects', 'rowCount'] as const satisfies readonly WorkerMethod[]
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

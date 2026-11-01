import { basename, join } from 'node:path'
import { statSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import type { SessionInfo, SessionState, WorkerArgs, WorkerMethod, WorkerResponse, WorkerResult } from '../shared/api'

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
}

export interface Session {
  id: string
  path: string
  sizeBytes: number
  mtimeMs: number
  state: SessionState
  worker: Worker
  pending: Map<number, Pending>
  nextId: number
}

const sessions = new Map<string, Session>()
let seq = 0

/** Called whenever a session's renderer-visible state changes. */
let onChange: (info: SessionInfo) => void = () => {}
export function setChangeListener(fn: typeof onChange): void {
  onChange = fn
}

export function info(s: Session): SessionInfo {
  return { tabId: s.id, name: basename(s.path), sizeBytes: s.sizeBytes, ...s.state }
}

export function get(tabId: string): Session {
  const s = sessions.get(tabId)
  if (!s) throw new Error(`Unknown tab: ${tabId}`)
  return s
}

export function all(): Session[] {
  return [...sessions.values()]
}

export function findByPath(path: string): Session | undefined {
  return all().find((s) => s.path === path)
}

export function call<M extends WorkerMethod>(s: Session, method: M, args: WorkerArgs<M>): Promise<WorkerResult<M>> {
  const id = s.nextId++
  return new Promise((resolve, reject) => {
    s.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    s.worker.postMessage({ id, method, args })
  })
}

export async function open(path: string): Promise<Session> {
  const st = statSync(path)
  const worker = new Worker(join(import.meta.dirname, 'db-worker.js'))
  const s: Session = {
    id: `tab${++seq}`,
    path,
    sizeBytes: st.size,
    mtimeMs: st.mtimeMs,
    state: { dirty: false, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null, historyTruncated: false },
    worker,
    pending: new Map(),
    nextId: 1
  }

  worker.on('message', (res: WorkerResponse) => {
    const p = s.pending.get(res.id)
    if (!p) return
    s.pending.delete(res.id)
    if (JSON.stringify(res.state) !== JSON.stringify(s.state)) {
      s.state = res.state
      onChange(info(s))
    }
    if (res.ok) p.resolve(res.result)
    else p.reject(Object.assign(new Error(res.error.message), { code: res.error.code }))
  })
  worker.on('error', (err: Error) => {
    for (const p of s.pending.values()) p.reject(err)
    s.pending.clear()
  })

  try {
    await call(s, 'open', { path })
  } catch (e) {
    await worker.terminate()
    throw e
  }
  sessions.set(s.id, s)
  return s
}

/** Returns true if the file changed on disk since it was loaded or last saved. */
export function changedOnDisk(s: Session): boolean {
  try {
    return statSync(s.path).mtimeMs !== s.mtimeMs
  } catch {
    return false
  }
}

export async function save(s: Session, path = s.path): Promise<void> {
  await call(s, 'save', { path })
  const st = statSync(path)
  s.path = path
  s.sizeBytes = st.size
  s.mtimeMs = st.mtimeMs
  onChange(info(s))
}

export async function close(s: Session): Promise<void> {
  sessions.delete(s.id)
  await s.worker.terminate()
}

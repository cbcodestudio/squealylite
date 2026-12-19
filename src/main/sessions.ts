import { basename, join } from 'node:path'
import { statSync } from 'node:fs'
import { watchDatabase } from './watch'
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
  /** The file's state (see diskSignature) when it was loaded, saved or reloaded. */
  diskSig: string | null
  /** The file changed while there were unsaved edits, and the user was told. */
  conflict: boolean
  /** Our own save is writing the file; its change events are not news. */
  saving: boolean
  closed: boolean
  unwatch: () => void
  /** A disk check is running; `recheck` asks for another one when it ends. */
  checking: boolean
  recheck: boolean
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

export type DiskEvent = { kind: 'reloaded'; info: SessionInfo } | { kind: 'conflict'; tabId: string }
/** Called when another program changed an open file: it was reloaded, or it conflicts with unsaved edits. */
let onDisk: (e: DiskEvent) => void = () => {}
export function setDiskListener(fn: typeof onDisk): void {
  onDisk = fn
}

/**
 * Size and modification time of the file and its -wal file. In WAL mode,
 * other programs' commits land in the -wal file and leave the database file untouched.
 */
export function diskSignature(path: string): string | null {
  const part = (p: string) => {
    try {
      const st = statSync(p)
      return `${st.ino}:${st.size}:${st.mtimeMs}`
    } catch {
      return '-'
    }
  }
  const main = part(path)
  return main === '-' ? null : `${main}|${part(`${path}-wal`)}`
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
  const diskSig = diskSignature(path)
  const worker = new Worker(join(import.meta.dirname, 'db-worker.js'))
  const s: Session = {
    id: `tab${++seq}`,
    path,
    sizeBytes: st.size,
    diskSig,
    conflict: false,
    saving: false,
    closed: false,
    unwatch: () => {},
    checking: false,
    recheck: false,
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
  s.unwatch = watchDatabase(path, () => void checkDisk(s))
  return s
}

/** Returns true if the file changed on disk since it was loaded, saved or reloaded. */
export function changedOnDisk(s: Session): boolean {
  const sig = diskSignature(s.path)
  return sig !== null && sig !== s.diskSig
}

/**
 * The file may have changed. With no unsaved edits, load it (one undoable step).
 * With unsaved edits, leave memory alone and tell the user once.
 */
async function checkDisk(s: Session): Promise<void> {
  if (s.checking) {
    s.recheck = true
    return
  }
  s.checking = true
  try {
    do {
      s.recheck = false
      if (s.saving || s.closed || !changedOnDisk(s)) continue
      if (s.state.dirty) {
        if (!s.conflict) {
          s.conflict = true
          onDisk({ kind: 'conflict', tabId: s.id })
        }
        continue
      }
      await reload(s, true)
    } while (s.recheck)
  } finally {
    s.checking = false
  }
}

/**
 * Load the file's current contents into the session. With `ifClean`, does
 * nothing if there are unsaved edits (they are reported as a conflict instead).
 */
export async function reload(s: Session, ifClean = false): Promise<void> {
  const sig = diskSignature(s.path)
  if (sig === null) return // moved or deleted; keep what's in memory
  let result
  try {
    result = await call(s, 'reload', { path: s.path, ifClean })
  } catch (e) {
    // Mid-write or locked by the other program: the next change event retries.
    if (ifClean) return
    throw e
  }
  if (result.skipped) {
    if (!s.conflict) {
      s.conflict = true
      onDisk({ kind: 'conflict', tabId: s.id })
    }
    return
  }
  s.diskSig = sig
  s.conflict = false
  s.sizeBytes = statSync(s.path).size
  if (result.changed) onDisk({ kind: 'reloaded', info: info(s) })
  else onChange(info(s))
}

export async function save(s: Session, path = s.path): Promise<void> {
  s.saving = true
  try {
    await call(s, 'save', { path })
  } finally {
    s.saving = false
  }
  const st = statSync(path)
  if (path !== s.path) {
    s.unwatch()
    s.unwatch = watchDatabase(path, () => void checkDisk(s))
  }
  s.path = path
  s.sizeBytes = st.size
  s.diskSig = diskSignature(path)
  s.conflict = false
  onChange(info(s))
}

export async function close(s: Session): Promise<void> {
  s.closed = true
  s.unwatch()
  sessions.delete(s.id)
  await s.worker.terminate()
}

import type Database from 'better-sqlite3'
import type { SessionState, StatementResult } from '../shared/api'
import { runScript, splitStatements } from './console'
import { hasSideEffects, runOps } from './edits'
import { History, type Change, type SqlChange } from './history'
import { loadIntoMemory, openImage, saveToFile } from './session'

const MIN_UNDO_BUDGET = 256 * 1024 ** 2
export const RELOAD_LABEL = 'Reload from disk'

/**
 * Whether two serialized images hold the same database. The first 100 bytes are
 * the file header, whose change counters move on every write or checkpoint
 * even when no data changed.
 */
function sameContent(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && a.subarray(100).equals(b.subarray(100))
}

/** An open in-memory database together with its undo history. */
export class DbSession {
  readonly history: History

  private constructor(
    private current: Database.Database,
    undoBudget?: number
  ) {
    // Snapshots may use up to twice the database's size unless told otherwise.
    this.history = new History(() => undoBudget ?? Math.max(MIN_UNDO_BUDGET, 2 * this.sizeBytes()))
  }

  static load(path: string): DbSession {
    return new DbSession(loadIntoMemory(path))
  }

  /** For tests: wrap an existing in-memory database. */
  static fromDatabase(db: Database.Database, undoBudget?: number): DbSession {
    return new DbSession(db, undoBudget)
  }

  /** The live database. It is replaced when a snapshot is restored, so don't hold on to it. */
  get db(): Database.Database {
    return this.current
  }

  sizeBytes(): number {
    const pages = this.current.pragma('page_count', { simple: true }) as number
    return pages * (this.current.pragma('page_size', { simple: true }) as number)
  }

  /**
   * Replace the database with the file's current contents, as one undoable
   * step, and treat the result as saved. Back-to-back reloads with nothing in
   * between fold into one step, so a program that writes often can't push the
   * user's own edits out of the undo history. Returns false if the file holds
   * the same data as memory (nothing changed).
   */
  reload(path: string): boolean {
    const fresh = loadIntoMemory(path)
    const live = this.current.serialize()
    if (sameContent(live, fresh.serialize())) {
      fresh.close()
      if (!this.history.dirty) return false
      // Unsaved edits that happen to match the file: nothing to swap in.
      this.history.markSaved()
      return false
    }
    this.current.close()
    this.current = fresh
    if (!this.history.isLatest(RELOAD_LABEL) || this.history.dirty) {
      this.history.record({ kind: 'snapshot', label: RELOAD_LABEL, image: live })
    }
    this.history.markSaved()
    return true
  }

  async save(path: string): Promise<void> {
    await saveToFile(this.current, path)
    this.history.markSaved()
  }

  /**
   * Run a row edit in a transaction and record it for undo. Edits to tables
   * whose changes can ripple elsewhere (triggers, cascading foreign keys) are
   * recorded as whole-database snapshots so undo restores everything exactly.
   */
  mutate(table: string, edit: (db: Database.Database) => SqlChange): void {
    const db = this.current
    if (hasSideEffects(db, table)) {
      const image = db.serialize()
      const change = db.transaction(() => edit(db))()
      this.history.record({ kind: 'snapshot', label: change.label, image })
    } else {
      this.history.record(db.transaction(() => edit(db))())
    }
  }

  /**
   * Run a schema change, recorded as a whole-database snapshot. If it fails,
   * the snapshot is restored so a half-applied change can never be left behind.
   */
  mutateSchema(label: string, change: (db: Database.Database) => void): void {
    const image = this.current.serialize()
    try {
      change(this.current)
    } catch (e) {
      this.current.close()
      this.current = openImage(image)
      throw e
    }
    this.history.record({ kind: 'snapshot', label, image })
  }

  /**
   * Like mutateSchema, for long-running changes such as imports: runs `change`
   * inside one transaction and records the whole thing as a single snapshot.
   */
  async mutateAsync<T>(label: string, change: (db: Database.Database) => Promise<T>): Promise<T> {
    const db = this.current
    const image = db.serialize()
    db.exec('BEGIN')
    try {
      const result = await change(db)
      db.exec('COMMIT')
      this.history.record({ kind: 'snapshot', label, image })
      return result
    } catch (e) {
      db.close()
      this.current = openImage(image)
      throw e
    }
  }

  /**
   * Run a SQL script. If any statement can write, a snapshot is taken first so
   * the whole run is one undo step (also covering statements before an error).
   */
  runScript(sql: string, maxRows: number): StatementResult[] {
    let image: Buffer | null = null
    const results = runScript(this.current, splitStatements(sql), maxRows, () => {
      image = this.current.serialize()
    })
    if (image) this.history.record({ kind: 'snapshot', label: 'Run SQL', image })
    return results
  }

  undo(): string | null {
    return this.history.undo((c, dir) => this.apply(c, dir))
  }

  redo(): string | null {
    return this.history.redo((c, dir) => this.apply(c, dir))
  }

  private apply(change: Change, direction: 'undo' | 'redo'): void {
    const db = this.current
    if (change.kind === 'sql') {
      db.transaction(() => {
        // Re-inserted rows may reference each other; check foreign keys at commit.
        db.pragma('defer_foreign_keys = ON')
        runOps(db, direction === 'undo' ? change.undo : change.redo)
      })()
    } else {
      const live = db.serialize()
      this.current = openImage(change.image)
      db.close()
      change.image = live
    }
  }

  state(): SessionState {
    const h = this.history
    return {
      dirty: h.dirty,
      canUndo: h.undoLabel !== null,
      canRedo: h.redoLabel !== null,
      undoLabel: h.undoLabel,
      redoLabel: h.redoLabel,
      historyTruncated: h.truncated
    }
  }

  close(): void {
    this.current.close()
  }
}

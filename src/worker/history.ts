export interface Op {
  sql: string
  params: unknown[]
}

/** An edit that is undone and redone by running SQL. */
export interface SqlChange {
  kind: 'sql'
  label: string
  redo: Op[]
  undo: Op[]
}

/**
 * An edit that is undone by restoring a whole-database image. `image` holds
 * the state on the other side of the entry; undo and redo swap it with the live one.
 */
export interface SnapshotChange {
  kind: 'snapshot'
  label: string
  image: Buffer
}

export type Change = SqlChange | SnapshotChange
type Entry = Change & { id: number }

const MAX_ENTRIES = 1000

/**
 * Linear undo/redo history. Every state has an id, so "dirty" is simply
 * whether the current state differs from the one last saved; undoing back
 * to the saved state makes the database clean again.
 */
export class History {
  private entries: Entry[] = []
  /** entries[0, index) are applied. */
  private index = 0
  private nextId = 1
  /** Id of the state before entries[0]. */
  private baseId = 0
  private savedId = 0
  private snapshotBytes = 0
  truncated = false

  constructor(private budgetBytes: () => number) {}

  private get currentId(): number {
    return this.index === 0 ? this.baseId : this.entries[this.index - 1].id
  }

  get dirty(): boolean {
    return this.currentId !== this.savedId
  }

  get undoLabel(): string | null {
    return this.index > 0 ? this.entries[this.index - 1].label : null
  }

  get redoLabel(): string | null {
    return this.index < this.entries.length ? this.entries[this.index].label : null
  }

  /** True if the latest change is `label`, with nothing to redo, so a repeat can be folded into it. */
  isLatest(label: string): boolean {
    return this.index > 0 && this.index === this.entries.length && this.entries[this.index - 1].label === label
  }

  markSaved(): void {
    this.savedId = this.currentId
  }

  /** Record a change that has already been applied. */
  record(change: Change): void {
    for (const e of this.entries.splice(this.index)) this.snapshotBytes -= sizeOf(e)
    this.entries.push({ ...change, id: this.nextId++ })
    this.index++
    this.snapshotBytes += sizeOf(change)
    this.evict()
  }

  private evict(): void {
    while (
      this.entries.length > 1 &&
      (this.entries.length > MAX_ENTRIES || this.snapshotBytes > this.budgetBytes())
    ) {
      const e = this.entries.shift()!
      this.snapshotBytes -= sizeOf(e)
      this.baseId = e.id
      this.index--
      this.truncated = true
    }
  }

  /** Undo the latest change using `apply`; returns its label, or null if there is nothing to undo. */
  undo(apply: (c: Change, direction: 'undo' | 'redo') => void): string | null {
    if (this.index === 0) return null
    const e = this.entries[this.index - 1]
    this.swap(e, () => apply(e, 'undo'))
    this.index--
    return e.label
  }

  redo(apply: (c: Change, direction: 'undo' | 'redo') => void): string | null {
    if (this.index === this.entries.length) return null
    const e = this.entries[this.index]
    this.swap(e, () => apply(e, 'redo'))
    this.index++
    return e.label
  }

  private swap(e: Entry, fn: () => void): void {
    const before = sizeOf(e)
    fn()
    this.snapshotBytes += sizeOf(e) - before
  }
}

function sizeOf(c: Change): number {
  return c.kind === 'snapshot' ? c.image.length : 0
}

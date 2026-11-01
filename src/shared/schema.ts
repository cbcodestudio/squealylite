// Editable model of a table's schema, shared by the schema editor and the worker's planner.
//
// Names (primary key, index columns) are always in terms of the draft's
// current column names. Expression text (CHECK, DEFAULT, constraints, index
// WHERE) is compared against the original text: if untouched, the planner
// reuses the original and rewrites it for any renamed columns.

export type FkAction = 'NO ACTION' | 'RESTRICT' | 'SET NULL' | 'SET DEFAULT' | 'CASCADE'
export const FK_ACTIONS: FkAction[] = ['NO ACTION', 'RESTRICT', 'SET NULL', 'SET DEFAULT', 'CASCADE']

export interface ForeignKeyRef {
  table: string
  /** Referenced column, or null for the parent's primary key. */
  column: string | null
  onDelete: FkAction
  onUpdate: FkAction
}

export interface ColumnDef {
  /** Name in the database, or null for a column added in this draft. */
  originalName: string | null
  name: string
  type: string
  notNull: boolean
  unique: boolean
  /** DEFAULT clause value exactly as written, e.g. `0`, `'x'`, `(datetime('now'))`. */
  defaultValue: string | null
  /** Expression inside CHECK (...). */
  check: string | null
  collate: string | null
  references: ForeignKeyRef | null
  generated: { expr: string; stored: boolean } | null
}

export interface TableDef {
  /** Name in the database, or null for a table created by this draft. */
  originalName: string | null
  name: string
  columns: ColumnDef[]
  /** Primary key column names in key order. */
  primaryKey: string[]
  autoincrement: boolean
  /** Other table constraints (UNIQUE, CHECK, FOREIGN KEY), as SQL text. */
  constraints: string[]
  withoutRowid: boolean
  strict: boolean
}

export interface IndexColumn {
  name: string
  desc: boolean
}

export interface IndexDef {
  originalName: string | null
  name: string
  unique: boolean
  columns: IndexColumn[]
  where: string | null
  /** Original SQL of an index the editor can't model (e.g. on expressions); it can only be kept or dropped. */
  sql: string | null
}

export interface SchemaDraft {
  table: TableDef
  indexes: IndexDef[]
}

export interface SchemaPlan {
  statements: string[]
  /** Whether the table is rebuilt (copied into a new table) rather than altered in place. */
  rebuild: boolean
}

export function emptyColumn(name = ''): ColumnDef {
  return {
    originalName: null,
    name,
    type: '',
    notNull: false,
    unique: false,
    defaultValue: null,
    check: null,
    collate: null,
    references: null,
    generated: null
  }
}

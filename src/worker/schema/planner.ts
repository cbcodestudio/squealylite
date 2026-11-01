import type { ColumnDef, IndexDef, SchemaDraft, SchemaPlan, TableDef } from '../../shared/schema'
import { quoteIdent as q } from '../../shared/sql'
import type { TableSnapshot } from './introspect'
import type { ParsedColumn, PartKind } from './parser'
import { isIdent, renameIdents, sameSql, tokenize } from './tokenizer'

type Field = Exclude<PartKind, 'null' | 'other'>
const FIELDS: Field[] = ['pk', 'notnull', 'unique', 'default', 'check', 'collate', 'fk', 'generated']
/** Parts whose text can mention this table's columns and so must follow renames. */
const RENAMED_PARTS = new Set<PartKind>(['check', 'default', 'generated', 'other'])

const lower = (s: string) => s.toLowerCase()
const eq = (a: string, b: string) => lower(a) === lower(b)
const sameNames = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => eq(x, b[i]))

function mentions(sql: string | null | undefined, name: string): boolean {
  return !!sql && tokenize(sql).some((t) => isIdent(t) && eq(t.value, name))
}

function hasIntegerPk(t: TableDef): boolean {
  if (t.withoutRowid || t.primaryKey.length !== 1) return false
  const col = t.columns.find((c) => eq(c.name, t.primaryKey[0]))
  return col?.type.trim().toUpperCase() === 'INTEGER'
}

// --- Validation ----------------------------------------------------------------

function validate(draft: SchemaDraft, snap: TableSnapshot | null, existingNames: string[]): void {
  const t = draft.table
  const fail = (msg: string) => {
    throw new Error(msg)
  }
  if (!t.name.trim()) fail('The table needs a name')
  if (/^sqlite_/i.test(t.name)) fail('Names starting with "sqlite_" are reserved')
  // The table's own name and indexes may be reused by the draft.
  const ownNames = new Set(snap ? [snap.table.def.name, ...snap.indexes.map((i) => i.name)].map(lower) : [])
  const taken = new Set(existingNames.map(lower).filter((n) => !ownNames.has(n)))
  if (taken.has(lower(t.name))) fail(`Another object is already named "${t.name}"`)
  if (t.columns.length === 0) fail('The table needs at least one column')

  const seen = new Set<string>()
  for (const c of t.columns) {
    if (!c.name.trim()) fail('Every column needs a name')
    if (seen.has(lower(c.name))) fail(`Duplicate column name "${c.name}"`)
    seen.add(lower(c.name))
    if (c.references && !c.references.table.trim()) fail(`Foreign key on "${c.name}" needs a table`)
    if (c.generated && !c.generated.expr.trim()) fail(`Generated column "${c.name}" needs an expression`)
    if (c.originalName !== null && !snap?.table.def.columns.some((o) => eq(o.name, c.originalName!))) {
      fail(`Column "${c.originalName}" no longer exists; reload the editor`)
    }
  }
  for (const k of t.primaryKey) {
    const col = t.columns.find((c) => eq(c.name, k))
    if (!col) fail(`Primary key column "${k}" does not exist`)
    if (col!.generated) fail(`Generated column "${k}" cannot be part of the primary key`)
  }
  if (new Set(t.primaryKey.map(lower)).size !== t.primaryKey.length) fail('A column appears twice in the primary key')
  if (t.autoincrement && !hasIntegerPk(t)) fail('AUTOINCREMENT requires a single INTEGER primary key on a rowid table')
  if (t.withoutRowid && t.primaryKey.length === 0) fail('A WITHOUT ROWID table needs a primary key')

  const indexNames = new Set<string>()
  for (const ix of draft.indexes) {
    if (!ix.name.trim()) fail('Every index needs a name')
    if (indexNames.has(lower(ix.name)) || taken.has(lower(ix.name)) || eq(ix.name, t.name)) {
      fail(`Another object is already named "${ix.name}"`)
    }
    indexNames.add(lower(ix.name))
    if (ix.sql !== null) continue
    if (ix.columns.length === 0) fail(`Index "${ix.name}" needs at least one column`)
    for (const c of ix.columns) if (!seen.has(lower(c.name))) fail(`Index "${ix.name}" uses missing column "${c.name}"`)
  }
}

// --- SQL generation --------------------------------------------------------------

function collateSql(name: string): string {
  return /^[A-Za-z_]\w*$/.test(name) ? name : q(name)
}

function fkSql(c: ColumnDef): string {
  const r = c.references!
  let s = `REFERENCES ${q(r.table)}${r.column ? `(${q(r.column)})` : ''}`
  if (r.onDelete !== 'NO ACTION') s += ` ON DELETE ${r.onDelete}`
  if (r.onUpdate !== 'NO ACTION') s += ` ON UPDATE ${r.onUpdate}`
  return s
}

interface Context {
  table: TableDef
  snap: TableSnapshot | null
  /** Lower-cased old name → new name, for the table and its columns. */
  renames: Map<string, string>
  /** Whether the primary key is written as a table constraint. */
  pkAtTable: boolean
  /** Reuse the original table-level PRIMARY KEY text. */
  keepPkConstraint: boolean
}

function wanted(c: ColumnDef, ctx: Context): Record<Field, string | null> {
  const t = ctx.table
  const singlePk = !ctx.pkAtTable && t.primaryKey.length === 1 && eq(t.primaryKey[0], c.name)
  return {
    pk: singlePk ? 'PRIMARY KEY' + (t.autoincrement ? ' AUTOINCREMENT' : '') : null,
    notnull: c.notNull ? 'NOT NULL' : null,
    unique: c.unique ? 'UNIQUE' : null,
    default: c.defaultValue !== null ? `DEFAULT ${c.defaultValue}` : null,
    check: c.check !== null ? `CHECK (${c.check})` : null,
    collate: c.collate ? `COLLATE ${collateSql(c.collate)}` : null,
    fk: c.references ? fkSql(c) : null,
    generated: c.generated
      ? `GENERATED ALWAYS AS (${c.generated.expr}) ${c.generated.stored ? 'STORED' : 'VIRTUAL'}`
      : null
  }
}

/** Whether a column constraint is the same in the draft as in the original definition. */
function fieldUnchanged(field: Field, c: ColumnDef, o: ColumnDef, ctx: Context): boolean {
  switch (field) {
    case 'pk': {
      const orig = ctx.snap!.table.def
      const wasSingle = orig.primaryKey.length === 1 && eq(orig.primaryKey[0], o.name) && !ctx.snap!.table.pkConstraintSql
      const isSingle = !ctx.pkAtTable && ctx.table.primaryKey.length === 1 && eq(ctx.table.primaryKey[0], c.name)
      return wasSingle && isSingle && orig.autoincrement === ctx.table.autoincrement
    }
    case 'notnull':
      return c.notNull === o.notNull
    case 'unique':
      return c.unique === o.unique
    case 'default':
      return sameSql(c.defaultValue, o.defaultValue)
    case 'check':
      return sameSql(c.check, o.check)
    case 'collate':
      return lower(c.collate ?? '') === lower(o.collate ?? '')
    case 'fk': {
      const a = c.references
      const b = o.references
      if (!a || !b) return a === b
      return (
        eq(a.table, b.table) &&
        lower(a.column ?? '') === lower(b.column ?? '') &&
        a.onDelete === b.onDelete &&
        a.onUpdate === b.onUpdate
      )
    }
    case 'generated':
      return c.generated?.stored === o.generated?.stored && sameSql(c.generated?.expr ?? null, o.generated?.expr ?? null)
  }
}

function columnChanged(c: ColumnDef, o: ParsedColumn, ctx: Context): boolean {
  return !sameSql(c.type, o.def.type) || FIELDS.some((f) => f !== 'pk' && !fieldUnchanged(f, c, o.def, ctx))
}

/**
 * Column definition SQL. Constraints that didn't change keep their original
 * text (conflict clauses, constraint names, formatting); changed ones are regenerated.
 */
function columnSql(c: ColumnDef, ctx: Context): string {
  const orig = c.originalName ? ctx.snap?.table.columns.find((o) => eq(o.def.name, c.originalName!)) : undefined
  const want = wanted(c, ctx)
  const parts: string[] = []
  const done = new Set<Field>()
  for (const part of orig?.parts ?? []) {
    const text = RENAMED_PARTS.has(part.kind) ? renameIdents(part.sql, ctx.renames) : part.sql
    if (part.kind === 'other') parts.push(text)
    else if (part.kind === 'null') {
      if (!c.notNull) parts.push(text)
    } else {
      done.add(part.kind)
      const w = want[part.kind]
      if (w !== null) parts.push(fieldUnchanged(part.kind, c, orig!.def, ctx) ? text : w)
    }
  }
  for (const f of FIELDS) if (!done.has(f) && want[f] !== null) parts.push(want[f]!)
  return [q(c.name), c.type.trim(), ...parts].filter((s) => s !== '').join(' ')
}

function createTableSql(name: string, ctx: Context): string {
  const t = ctx.table
  const orig = ctx.snap?.table.def
  const lines = t.columns.map((c) => columnSql(c, ctx))
  if (ctx.keepPkConstraint) lines.push(renameIdents(ctx.snap!.table.pkConstraintSql!, ctx.renames))
  else if (ctx.pkAtTable) lines.push(`PRIMARY KEY (${t.primaryKey.map(q).join(', ')})`)
  for (const s of t.constraints) {
    // Constraints carried over from the original follow renames; new ones are used as typed.
    const original = orig?.constraints.some((o) => sameSql(o, s))
    lines.push(original ? renameIdents(s, ctx.renames) : s)
  }
  const options = [t.withoutRowid && 'WITHOUT ROWID', t.strict && 'STRICT'].filter(Boolean).join(', ')
  return `CREATE TABLE ${q(name)} (\n  ${lines.join(',\n  ')}\n)${options ? ' ' + options : ''}`
}

function renamedIndex(ix: IndexDef, renames: Map<string, string>): IndexDef {
  return { ...ix, columns: ix.columns.map((c) => ({ ...c, name: renames.get(lower(c.name)) ?? c.name })) }
}

function indexUnchanged(d: IndexDef, o: IndexDef): boolean {
  if (o.sql !== null) return d.sql !== null && eq(d.name, o.name)
  return (
    eq(d.name, o.name) &&
    d.unique === o.unique &&
    d.columns.length === o.columns.length &&
    d.columns.every((c, i) => eq(c.name, o.columns[i].name) && c.desc === o.columns[i].desc) &&
    sameSql(d.where, o.where)
  )
}

function indexSql(ix: IndexDef, ctx: Context, orig: IndexDef | undefined): string {
  if (ix.sql !== null) return renameIdents(ix.sql, ctx.renames)
  const where = orig && sameSql(ix.where, orig.where) && orig.where ? renameIdents(orig.where, ctx.renames) : ix.where
  const cols = ix.columns.map((c) => q(c.name) + (c.desc ? ' DESC' : '')).join(', ')
  return `CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${q(ix.name)} ON ${q(ctx.table.name)} (${cols})${where ? ` WHERE ${where}` : ''}`
}

// --- Planning ------------------------------------------------------------------------

/**
 * Work out the statements that turn the table described by `snap` (or nothing,
 * for a new table) into `draft`. Renames always use ALTER TABLE so SQLite
 * updates every reference itself; other changes use ALTER where SQLite allows
 * it and otherwise the 12-step rebuild from https://sqlite.org/lang_altertable.html.
 */
export function planSchema(snap: TableSnapshot | null, draft: SchemaDraft, existingNames: string[]): SchemaPlan {
  validate(draft, snap, existingNames)
  const t = draft.table
  const renames = new Map<string, string>()
  const ctx: Context = { table: t, snap, renames, pkAtTable: t.primaryKey.length > 1, keepPkConstraint: false }

  if (!snap) {
    return {
      statements: ['BEGIN', createTableSql(t.name, ctx), ...draft.indexes.map((ix) => indexSql(ix, ctx, undefined)), 'COMMIT'],
      rebuild: false
    }
  }

  const o = snap.table.def
  const stmts: string[] = []
  if (o.name !== t.name) {
    stmts.push(`ALTER TABLE ${q(o.name)} RENAME TO ${q(t.name)}`)
    renames.set(lower(o.name), t.name)
  }
  const kept = t.columns.filter((c) => c.originalName !== null)
  for (const c of kept) {
    if (c.originalName !== c.name) {
      stmts.push(`ALTER TABLE ${q(t.name)} RENAME COLUMN ${q(c.originalName!)} TO ${q(c.name)}`)
      renames.set(lower(c.originalName!), c.name)
    }
  }
  const renamed = (n: string) => renames.get(lower(n)) ?? n

  const origPk = o.primaryKey.map(renamed)
  const pkChanged = !sameNames(origPk, t.primaryKey) || o.autoincrement !== t.autoincrement
  if (!pkChanged && snap.table.pkConstraintSql) {
    ctx.pkAtTable = true
    ctx.keepPkConstraint = true
  }

  const origCol = (c: ColumnDef) => snap.table.columns.find((x) => eq(x.def.name, c.originalName!))!
  const keptOriginals = new Set(kept.map((c) => lower(c.originalName!)))
  const dropped = snap.table.columns.filter((x) => !keptOriginals.has(lower(x.def.name)))
  const added = t.columns.filter((c) => c.originalName === null)
  const lastKept = t.columns.findLastIndex((c) => c.originalName !== null)
  const firstAdded = t.columns.findIndex((c) => c.originalName === null)

  const canDrop = (x: ParsedColumn) => {
    const n = x.def.name
    return (
      !o.primaryKey.some((k) => eq(k, n)) &&
      !x.def.unique &&
      !x.def.references &&
      !snap.indexes.some((ix) => ix.columns.some((c) => eq(c.name, n)) || mentions(ix.sql, n) || mentions(ix.where, n)) &&
      !o.constraints.some((s) => mentions(s, n)) &&
      !snap.table.columns.some((y) => y !== x && (mentions(y.def.check, n) || mentions(y.def.generated?.expr, n)))
    )
  }
  // https://sqlite.org/lang_altertable.html#alter_table_add_column
  const canAdd = (c: ColumnDef) => {
    const d = c.defaultValue?.trim() ?? null
    const nullDefault = d === null || /^null$/i.test(d)
    return (
      !c.unique &&
      !t.primaryKey.some((k) => eq(k, c.name)) &&
      !(c.notNull && nullDefault) &&
      !(d !== null && (d.startsWith('(') || /^current_(time|date|timestamp)$/i.test(d))) &&
      !c.generated?.stored &&
      !(c.references && !nullDefault)
    )
  }

  const keptOrder = kept.map((c) => lower(c.originalName!))
  const origOrder = o.columns.map((c) => lower(c.name)).filter((n) => keptOriginals.has(n))
  const rebuild =
    pkChanged ||
    o.withoutRowid !== t.withoutRowid ||
    o.strict !== t.strict ||
    !(t.constraints.length === o.constraints.length && t.constraints.every((s, i) => sameSql(s, o.constraints[i]))) ||
    keptOrder.join('\u0000') !== origOrder.join('\u0000') ||
    kept.some((c) => columnChanged(c, origCol(c), ctx)) ||
    dropped.some((x) => !canDrop(x)) ||
    added.some((c) => !canAdd(c)) ||
    (firstAdded !== -1 && firstAdded < lastKept)

  const origIndexes = snap.indexes.map((ix) => renamedIndex(ix, renames))
  const draftFor = (ix: IndexDef) => draft.indexes.find((d) => d.originalName !== null && eq(d.originalName, ix.name))
  const origFor = (d: IndexDef) =>
    d.originalName === null ? undefined : origIndexes.find((ix) => eq(ix.name, d.originalName!))

  if (!rebuild) {
    for (const ix of origIndexes) {
      const d = draftFor(ix)
      if (!d || !indexUnchanged(d, ix)) stmts.push(`DROP INDEX ${q(ix.name)}`)
    }
    for (const x of dropped) stmts.push(`ALTER TABLE ${q(t.name)} DROP COLUMN ${q(x.def.name)}`)
    for (const c of added) stmts.push(`ALTER TABLE ${q(t.name)} ADD COLUMN ${columnSql(c, ctx)}`)
    for (const d of draft.indexes) {
      const ix = origFor(d)
      if (!ix || !indexUnchanged(d, ix)) stmts.push(indexSql(d, ctx, ix))
    }
    return { statements: stmts.length > 0 ? ['BEGIN', ...stmts, 'COMMIT'] : [], rebuild: false }
  }

  const taken = new Set(existingNames.map(lower))
  let temp = `_new_${t.name}`
  for (let n = 2; taken.has(lower(temp)); n++) temp = `_new_${t.name}_${n}`

  const copy = kept.filter((c) => !c.generated).map((c) => q(c.name))
  const rowidColumn = [...o.columns, ...t.columns].some((c) => ['rowid', '_rowid_', 'oid'].includes(lower(c.name)))
  // Keep rowids stable unless an INTEGER PRIMARY KEY (which is the rowid) already carries them.
  if (snap.hasRowid && !t.withoutRowid && !hasIntegerPk(t) && !rowidColumn) copy.unshift('rowid')

  return {
    rebuild: true,
    statements: [
      'PRAGMA foreign_keys = OFF',
      'BEGIN',
      ...stmts,
      createTableSql(temp, ctx),
      ...(copy.length > 0
        ? [`INSERT INTO ${q(temp)} (${copy.join(', ')}) SELECT ${copy.join(', ')} FROM ${q(t.name)}`]
        : []),
      `DROP TABLE ${q(t.name)}`,
      // Keeps SQLite from validating views and triggers against the half-built schema mid-rename.
      'PRAGMA legacy_alter_table = ON',
      `ALTER TABLE ${q(temp)} RENAME TO ${q(t.name)}`,
      'PRAGMA legacy_alter_table = OFF',
      ...draft.indexes.map((d) => indexSql(d, ctx, origFor(d))),
      ...snap.triggers.map((s) => renameIdents(s, renames)),
      `PRAGMA foreign_key_check(${q(t.name)})`,
      'COMMIT',
      'PRAGMA foreign_keys = ON'
    ]
  }
}

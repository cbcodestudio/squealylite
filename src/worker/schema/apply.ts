import type Database from 'better-sqlite3'
import type { SchemaPlan } from '../../shared/schema'

/** Execute a schema plan. On failure the transaction is rolled back; connection pragmas are always restored. */
export function applyPlan(db: Database.Database, plan: SchemaPlan): void {
  try {
    for (const sql of plan.statements) {
      if (/^PRAGMA foreign_key_check\b/i.test(sql)) {
        const violations = db.prepare(sql).all() as { table: string; rowid: number | null; parent: string }[]
        if (violations.length > 0) {
          const v = violations[0]
          throw new Error(
            `Foreign key check failed: ${violations.length} row(s) of ${v.table} reference missing rows in ${v.parent}` +
              (v.rowid !== null ? ` (first: rowid ${v.rowid})` : '')
          )
        }
      } else {
        db.exec(sql)
      }
    }
  } catch (e) {
    if (db.inTransaction) db.exec('ROLLBACK')
    throw e
  } finally {
    db.exec('PRAGMA legacy_alter_table = OFF')
    db.exec('PRAGMA foreign_keys = ON')
  }
}

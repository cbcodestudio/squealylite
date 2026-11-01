import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { emptyColumn, type SchemaDraft, type SchemaPlan } from '../../src/shared/schema'
import { applyPlan } from '../../src/worker/schema/apply'
import { readDraft, readTable } from '../../src/worker/schema/introspect'
import { planSchema } from '../../src/worker/schema/planner'

let db: Database.Database

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(`
    create table users(id integer primary key, email text not null on conflict replace, age int check (age >= 0));
    create unique index users_email on users(email);
    create index users_lower on users(lower(email));
    create table log(msg text);
    create trigger users_log after update of age on users begin insert into log values (new.age); end;
    create view adults as select id, age from users where age >= 18;
    create table posts(id integer primary key, user_id int references users(id) on delete cascade, body text);
    create table notes(note text, sku text constraint sku_u unique, n int);
    insert into users(id, email, age) values (1, 'a@x', 30), (5, 'b@x', 12);
    insert into posts values (1, 1, 'hi'), (2, 5, 'yo');
    insert into notes(rowid, note, sku, n) values (3, 'first', 's1', 1), (9, 'second', 's2', 2);
  `)
})

const names = () => db.prepare('select name from sqlite_schema').pluck().all() as string[]

function plan(table: string | null, edit: (d: SchemaDraft) => void): SchemaPlan {
  const draft: SchemaDraft = table
    ? readDraft(db, table)
    : {
        table: {
          originalName: null,
          name: '',
          columns: [],
          primaryKey: [],
          autoincrement: false,
          constraints: [],
          withoutRowid: false,
          strict: false
        },
        indexes: []
      }
  edit(draft)
  return planSchema(table ? readTable(db, table) : null, draft, names())
}

function apply(table: string | null, edit: (d: SchemaDraft) => void): SchemaPlan {
  const p = plan(table, edit)
  applyPlan(db, p)
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
  expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
  return p
}

const col = (d: SchemaDraft, name: string) => d.table.columns.find((c) => c.name === name)!
const rows = (sql: string) => db.prepare(sql).all()
const schemaSql = (name: string) => db.prepare('select sql from sqlite_schema where name = ?').pluck().get(name) as string

describe('planSchema', () => {
  it('produces no statements when nothing changed', () => {
    expect(plan('users', () => {}).statements).toEqual([])
  })

  it('renames a column with ALTER so indexes, triggers, views and checks follow', () => {
    const p = apply('users', (d) => {
      col(d, 'age').name = 'years'
    })
    expect(p.rebuild).toBe(false)
    expect(p.statements).toContain('ALTER TABLE "users" RENAME COLUMN "age" TO "years"')
    expect(rows('select * from adults')).toEqual([{ id: 1, years: 30 }])
    expect(schemaSql('users')).toContain('check ("years" >= 0)')
    db.exec('update users set years = 31 where id = 1')
    expect(rows('select * from log')).toEqual([{ msg: '31' }])
  })

  it('adds and drops simple columns in place', () => {
    let p = apply('notes', (d) => {
      d.table.columns.push({ ...emptyColumn('flag'), type: 'INT', notNull: true, defaultValue: '0' })
    })
    expect(p.rebuild).toBe(false)
    expect(rows('select flag from notes')).toEqual([{ flag: 0 }, { flag: 0 }])

    p = apply('notes', (d) => {
      d.table.columns = d.table.columns.filter((c) => c.name !== 'n')
    })
    expect(p.statements).toContain('ALTER TABLE "notes" DROP COLUMN "n"')
  })

  it('rebuilds to change a type, keeping rowids and verbatim constraint text', () => {
    const p = apply('notes', (d) => {
      col(d, 'n').type = 'REAL'
    })
    expect(p.rebuild).toBe(true)
    expect(rows('select rowid, note, sku, typeof(n) as t from notes')).toEqual([
      { rowid: 3, note: 'first', sku: 's1', t: 'real' },
      { rowid: 9, note: 'second', sku: 's2', t: 'real' }
    ])
    expect(schemaSql('notes')).toContain('"sku" text constraint sku_u unique')
  })

  it('rebuilds to reorder columns and keeps dependent objects', () => {
    const p = apply('users', (d) => {
      d.table.columns.reverse()
    })
    expect(p.rebuild).toBe(true)
    expect(rows('select * from users order by id')).toEqual([
      { age: 30, email: 'a@x', id: 1 },
      { age: 12, email: 'b@x', id: 5 }
    ])
    expect(schemaSql('users')).toContain('"email" text not null on conflict replace')
    // Indexes (including the expression index), trigger and view survive; posts were not cascaded.
    expect(names()).toEqual(expect.arrayContaining(['users_email', 'users_lower', 'users_log', 'adults']))
    expect(rows('select count(*) as n from posts')).toEqual([{ n: 2 }])
  })

  it('rename plus rebuild rewrites the carried-over CHECK for the new name', () => {
    apply('users', (d) => {
      col(d, 'age').name = 'years'
      col(d, 'email').type = 'VARCHAR(100)'
    })
    expect(() => db.exec(`update users set years = -1 where id = 1`)).toThrow(/CHECK/)
  })

  it('rolls back a rebuild that would violate NOT NULL', () => {
    const before = schemaSql('notes')
    expect(() =>
      apply('notes', (d) => {
        col(d, 'note').notNull = true
        db.exec(`update notes set note = null where rowid = 3`)
      })
    ).toThrow(/NOT NULL/)
    expect(schemaSql('notes')).toBe(before)
    expect(db.inTransaction).toBe(false)
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
  })

  it('fails the foreign key check when a new reference has orphans', () => {
    db.exec(`insert into notes values ('orphan', 's3', 99)`)
    expect(() =>
      apply('notes', (d) => {
        col(d, 'n').references = { table: 'users', column: 'id', onDelete: 'NO ACTION', onUpdate: 'NO ACTION' }
      })
    ).toThrow(/Foreign key check failed/)
    expect(schemaSql('notes')).not.toContain('REFERENCES')
  })

  it('changes the primary key to a composite key', () => {
    apply('notes', (d) => {
      d.table.primaryKey = ['note', 'sku']
    })
    expect(schemaSql('notes')).toContain('PRIMARY KEY ("note", "sku")')
    expect(db.prepare(`select name from pragma_table_info('notes') where pk > 0 order by pk`).pluck().all()).toEqual([
      'note',
      'sku'
    ])
  })

  it('creates a table with indexes', () => {
    apply(null, (d) => {
      d.table.name = 'tags'
      d.table.columns = [
        { ...emptyColumn('id'), type: 'INTEGER' },
        { ...emptyColumn('label'), type: 'TEXT', notNull: true, collate: 'NOCASE' },
        {
          ...emptyColumn('user_id'),
          type: 'INT',
          references: { table: 'users', column: 'id', onDelete: 'SET NULL', onUpdate: 'NO ACTION' }
        }
      ]
      d.table.primaryKey = ['id']
      d.table.autoincrement = true
      d.indexes = [{ originalName: null, name: 'tags_label', unique: true, columns: [{ name: 'label', desc: true }], where: 'label <> \'\'', sql: null }]
    })
    expect(schemaSql('tags')).toBe(
      'CREATE TABLE "tags" (\n  "id" INTEGER PRIMARY KEY AUTOINCREMENT,\n  "label" TEXT NOT NULL COLLATE NOCASE,\n  "user_id" INT REFERENCES "users"("id") ON DELETE SET NULL\n)'
    )
    expect(schemaSql('tags_label')).toBe(`CREATE UNIQUE INDEX "tags_label" ON "tags" ("label" DESC) WHERE label <> ''`)
  })

  it('edits indexes without rebuilding', () => {
    const p = apply('users', (d) => {
      d.indexes = d.indexes.filter((i) => i.name !== 'users_lower')
      d.indexes.find((i) => i.name === 'users_email')!.unique = false
      d.indexes.push({ originalName: null, name: 'users_age', unique: false, columns: [{ name: 'age', desc: false }], where: null, sql: null })
    })
    expect(p.rebuild).toBe(false)
    expect(names()).not.toContain('users_lower')
    expect(schemaSql('users_email')).toBe('CREATE INDEX "users_email" ON "users" ("email")')
    expect(names()).toContain('users_age')
  })

  it('renames a table and rebuilds it in one change', () => {
    apply('notes', (d) => {
      d.table.name = 'memos'
      d.table.strict = true
      col(d, 'n').type = 'INTEGER'
      col(d, 'note').type = 'TEXT'
      col(d, 'sku').type = 'TEXT'
    })
    expect(names()).toContain('memos')
    expect(names()).not.toContain('notes')
    expect(schemaSql('memos')).toMatch(/\) STRICT$/)
    expect(rows('select count(*) as n from memos')).toEqual([{ n: 2 }])
  })

  it('validates drafts', () => {
    expect(() => plan('users', (d) => (col(d, 'email').name = 'ID'))).toThrow(/Duplicate column/)
    expect(() => plan('users', (d) => (d.table.name = 'posts'))).toThrow(/already named/)
    expect(() => plan('notes', (d) => (d.table.withoutRowid = true))).toThrow(/needs a primary key/)
    expect(() => plan('notes', (d) => (d.table.autoincrement = true))).toThrow(/AUTOINCREMENT/)
    expect(() =>
      plan('users', (d) => {
        d.table.columns = d.table.columns.filter((c) => c.name !== 'email')
      })
    ).toThrow(/missing column "email"/)
  })
})

describe('DbSession schema changes', async () => {
  const { DbSession } = await import('../../src/worker/db-session')

  it('undoes and redoes a schema change, and restores the database when one fails', () => {
    const s = DbSession.fromDatabase(db)
    const draft = readDraft(s.db, 'notes')
    col(draft, 'n').name = 'count'
    s.mutateSchema('Alter table notes', (d) => applyPlan(d, planSchema(readTable(d, 'notes'), draft, names())))
    expect(s.db.prepare(`select count from notes where rowid = 3`).pluck().get()).toBe(1)

    s.undo()
    expect(s.db.prepare(`select n from notes where rowid = 3`).pluck().get()).toBe(1)
    s.redo()
    expect(s.state().undoLabel).toBe('Alter table notes')

    expect(() =>
      s.mutateSchema('Broken', (d) => {
        d.exec('drop table posts')
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(s.db.prepare(`select count(*) from posts`).pluck().get()).toBe(2)
    expect(s.state().undoLabel).toBe('Alter table notes')
  })
})

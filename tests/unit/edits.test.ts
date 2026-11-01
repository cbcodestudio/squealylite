import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { DbSession } from '../../src/worker/db-session'
import { deleteRows, hasSideEffects, insertRow, updateCell } from '../../src/worker/edits'
import { History } from '../../src/worker/history'
import { parseInput } from '../../src/shared/sql'

let s: DbSession
const all = (sql: string) => s.db.prepare(sql).all()
const one = (sql: string) => s.db.prepare(sql).pluck().get()

beforeEach(() => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(`
    create table people(id integer primary key, name text not null, age int, total real generated always as (age * 1.0));
    insert into people(id, name, age) values (1, 'Ada', 36), (2, 'Grace', 85);
    create table kv(k text primary key, v) without rowid;
    insert into kv values ('a', 1);
    create table parent(id integer primary key);
    create table child(id integer primary key, parent_id references parent(id) on delete cascade);
    insert into parent values (1); insert into child values (10, 1), (11, 1);
    create table strict_parent(id integer primary key);
    create table strict_child(id integer primary key, p references strict_parent(id));
    insert into strict_parent values (1); insert into strict_child values (1, 1);
  `)
  s = DbSession.fromDatabase(db)
})

describe('updateCell', () => {
  it('updates, undoes and redoes a value', () => {
    s.mutate('people', (db) => updateCell(db, { table: 'people', key: { rowid: 1 }, column: 'name', value: 'Ada L.' }))
    expect(one('select name from people where id = 1')).toBe('Ada L.')
    expect(s.state()).toMatchObject({ dirty: true, canUndo: true, undoLabel: 'Edit name' })

    expect(s.undo()).toBe('Edit name')
    expect(one('select name from people where id = 1')).toBe('Ada')
    expect(s.state()).toMatchObject({ dirty: false, canRedo: true })

    s.redo()
    expect(one('select name from people where id = 1')).toBe('Ada L.')
  })

  it('handles editing the key column itself', () => {
    s.mutate('people', (db) => updateCell(db, { table: 'people', key: { rowid: 1 }, column: 'id', value: 100 }))
    expect(one('select name from people where id = 100')).toBe('Ada')
    s.undo()
    expect(one('select name from people where id = 1')).toBe('Ada')
    s.redo()
    expect(one('select count(*) from people where id = 100')).toBe(1)
  })

  it('edits WITHOUT ROWID tables by primary key and can set NULL', () => {
    s.mutate('kv', (db) => updateCell(db, { table: 'kv', key: { pk: ['a'] }, column: 'v', value: null }))
    expect(one(`select v from kv where k = 'a'`)).toBeNull()
    s.undo()
    expect(one(`select v from kv where k = 'a'`)).toBe(1)
  })

  it('preserves 64-bit integers through undo', () => {
    s.mutate('people', (db) =>
      updateCell(db, { table: 'people', key: { rowid: 1 }, column: 'age', value: { $t: 'int', v: '9223372036854775807' } })
    )
    s.mutate('people', (db) => updateCell(db, { table: 'people', key: { rowid: 1 }, column: 'age', value: 1 }))
    s.undo()
    expect(s.db.prepare('select age from people where id = 1').safeIntegers().pluck().get()).toBe(9223372036854775807n)
  })

  it('rolls back and records nothing on constraint failure', () => {
    expect(() =>
      s.mutate('people', (db) => updateCell(db, { table: 'people', key: { rowid: 1 }, column: 'name', value: null }))
    ).toThrow(/NOT NULL/)
    expect(s.state().canUndo).toBe(false)
  })

  it('rejects generated columns and views', () => {
    expect(() => updateCell(s.db, { table: 'people', key: { rowid: 1 }, column: 'total', value: 1 })).toThrow(/generated/)
  })
})

describe('insertRow and deleteRows', () => {
  it('inserts a row of defaults, filling NOT NULL columns', () => {
    s.mutate('people', (db) => insertRow(db, { table: 'people' }))
    expect(all('select id, name, age from people where id = 3')).toEqual([{ id: 3, name: '', age: null }])
    s.undo()
    expect(one('select count(*) from people')).toBe(2)
    s.redo()
    expect(one(`select name from people where id = 3`)).toBe('')
  })

  it('deletes rows and restores them exactly, including generated columns', () => {
    s.mutate('people', (db) => deleteRows(db, { table: 'people', keys: [{ rowid: 1 }, { rowid: 2 }] }))
    expect(one('select count(*) from people')).toBe(0)
    expect(s.state().undoLabel).toBe('Delete 2 rows')
    s.undo()
    expect(all('select id, name, age, total from people order by id')).toEqual([
      { id: 1, name: 'Ada', age: 36, total: 36 },
      { id: 2, name: 'Grace', age: 85, total: 85 }
    ])
  })

  it('is all-or-nothing when a foreign key blocks a delete', () => {
    expect(() =>
      s.mutate('strict_parent', (db) => deleteRows(db, { table: 'strict_parent', keys: [{ rowid: 1 }] }))
    ).toThrow(/FOREIGN KEY/)
    expect(one('select count(*) from strict_parent')).toBe(1)
  })
})

describe('side effects', () => {
  it('detects cascades and triggers', () => {
    expect(hasSideEffects(s.db, 'parent')).toBe(true)
    expect(hasSideEffects(s.db, 'child')).toBe(false)
    s.db.exec(`create trigger t after update on kv begin select 1; end`)
    expect(hasSideEffects(s.db, 'kv')).toBe(true)
  })

  it('undoes a cascading delete with a snapshot', () => {
    s.mutate('parent', (db) => deleteRows(db, { table: 'parent', keys: [{ rowid: 1 }] }))
    expect(one('select count(*) from child')).toBe(0)
    s.undo()
    expect(one('select count(*) from child')).toBe(2)
    s.redo()
    expect(one('select count(*) from child')).toBe(0)
  })
})

describe('History', () => {
  it('tracks dirty relative to the saved state', () => {
    const edit = (v: string) =>
      s.mutate('people', (db) => updateCell(db, { table: 'people', key: { rowid: 1 }, column: 'name', value: v }))
    edit('x')
    s.history.markSaved()
    expect(s.state().dirty).toBe(false)
    edit('y')
    expect(s.state().dirty).toBe(true)
    s.undo()
    expect(s.state().dirty).toBe(false)
    s.undo()
    expect(s.state().dirty).toBe(true)
  })

  it('a new edit discards the redo branch', () => {
    s.mutate('people', (db) => insertRow(db, { table: 'people' }))
    s.undo()
    s.mutate('kv', (db) => updateCell(db, { table: 'kv', key: { pk: ['a'] }, column: 'v', value: 2 }))
    expect(s.state().canRedo).toBe(false)
  })

  it('evicts old snapshots beyond the budget', () => {
    const h = new History(() => 10)
    h.record({ kind: 'snapshot', label: 'a', image: Buffer.alloc(8) })
    h.record({ kind: 'snapshot', label: 'b', image: Buffer.alloc(8) })
    expect(h.truncated).toBe(true)
    expect(h.undoLabel).toBe('b')
    expect(h.undo(() => {})).toBe('b')
    expect(h.undo(() => {})).toBeNull()
    // The saved state (before 'a') is gone from history, so we stay dirty.
    expect(h.dirty).toBe(true)
  })
})

describe('parseInput', () => {
  it('keeps text for TEXT columns and numbers elsewhere', () => {
    expect(parseInput('42', 'TEXT')).toBe('42')
    expect(parseInput('42', '')).toBe(42)
    expect(parseInput(' 1.5e3 ', 'REAL')).toBe(1500)
    expect(parseInput('9223372036854775807', 'INTEGER')).toEqual({ $t: 'int', v: '9223372036854775807' })
    expect(parseInput('99999999999999999999', 'INTEGER')).toBe('99999999999999999999')
    expect(parseInput('abc', 'INTEGER')).toBe('abc')
    expect(parseInput('', 'INTEGER')).toBe('')
  })
})

import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { compileWhere, countRows, queryRows, tableInfo } from '../../src/worker/data'

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.exec(`
    create table people(id integer primary key, name text not null, age int, avatar blob, big int);
    insert into people(name, age, avatar, big) values
      ('Ada', 36, x'00ff', 9007199254740993),
      ('Grace', 85, null, 1),
      ('Linus', null, null, 2),
      ('100% "real"', 20, null, 3);
    create table kv(k text primary key, v) without rowid;
    insert into kv values ('a', 1), ('b', 2);
    create table shadow(rowid text, _rowid_ text, oid text);
    create table "we""ird"("co""l" text);
    create view adults as select name, age from people where age >= 18;
  `)
})

const q = (table: string, extra: object = {}) => ({ table, filters: [], sort: [], search: '', offset: 0, limit: 100, ...extra })

describe('tableInfo', () => {
  it('reports columns, primary key and rowid alias', () => {
    const t = tableInfo(db, 'people')
    expect(t.kind).toBe('table')
    expect(t.columns.map((c) => c.name)).toEqual(['id', 'name', 'age', 'avatar', 'big'])
    expect(t.columns[0].pk).toBe(1)
    expect(t.columns[1].notNull).toBe(true)
    expect(t.rowidAlias).toBe('rowid')
  })

  it('has no rowid for WITHOUT ROWID tables, views, or fully shadowed aliases', () => {
    expect(tableInfo(db, 'kv').rowidAlias).toBeNull()
    expect(tableInfo(db, 'adults').rowidAlias).toBeNull()
    expect(tableInfo(db, 'adults').kind).toBe('view')
    expect(tableInfo(db, 'shadow').rowidAlias).toBeNull()
  })

  it('throws for unknown tables', () => {
    expect(() => tableInfo(db, 'nope')).toThrow(/No such table/)
  })
})

describe('queryRows', () => {
  it('returns rowid first, then columns, with big ints and blobs encoded', () => {
    const rows = queryRows(db, q('people'))
    expect(rows[0]).toEqual([1, 1, 'Ada', 36, { $t: 'blob', size: 2, hex: '00ff' }, { $t: 'int', v: '9007199254740993' }])
  })

  it('filters with bound values', () => {
    const names = (extra: object) => queryRows(db, q('people', extra)).map((r) => r[2])
    expect(names({ filters: [{ column: 'age', op: '>', value: '30' }] })).toEqual(['Ada', 'Grace'])
    expect(names({ filters: [{ column: 'age', op: 'is null' }] })).toEqual(['Linus'])
    expect(names({ filters: [{ column: 'name', op: 'in', value: 'Ada, Linus' }] })).toEqual(['Ada', 'Linus'])
    expect(names({ filters: [{ column: 'name', op: '=', value: "x' or 1=1 --" }] })).toEqual([])
  })

  it('search treats % and _ literally', () => {
    expect(countRows(db, q('people', { search: '100%' }))).toBe(1)
    expect(countRows(db, q('people', { search: '%' }))).toBe(1)
    expect(countRows(db, q('people', { search: 'a' }))).toBe(3)
  })

  it('sorts with nulls and pages stably', () => {
    const sorted = queryRows(db, q('people', { sort: [{ column: 'age', desc: true }] })).map((r) => r[2])
    expect(sorted).toEqual(['Grace', 'Ada', '100% "real"', 'Linus'])
    const page2 = queryRows(db, q('people', { sort: [{ column: 'age', desc: true }], offset: 2, limit: 2 }))
    expect(page2.map((r) => r[2])).toEqual(['100% "real"', 'Linus'])
  })

  it('handles views, WITHOUT ROWID tables and awkward identifiers', () => {
    expect(queryRows(db, q('adults')).length).toBe(3)
    expect(queryRows(db, q('kv'))).toEqual([['a', 1], ['b', 2]])
    db.exec(`insert into "we""ird" values ('x')`)
    expect(queryRows(db, q('we"ird', { filters: [{ column: 'co"l', op: '=', value: 'x' }] }))).toEqual([[1, 'x']])
  })
})

describe('compileWhere', () => {
  it('produces no clause for an empty query', () => {
    expect(compileWhere({ filters: [], search: '  ' }, [])).toEqual({ sql: '', params: [] })
  })
})

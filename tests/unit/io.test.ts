import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DbSession } from '../../src/worker/db-session'
import { detectDelimiter, importCsv, inferType, previewCsv } from '../../src/worker/io/csv'
import { exportDatabase, exportRows } from '../../src/worker/io/export'
import { sqlLiteral } from '../../src/worker/io/sql-dump'

let dir: string
let db: Database.Database
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-editor-io-'))
  db = new Database(':memory:')
  db.exec(`
    create table t(id integer primary key, name text, big int, data blob);
    insert into t values (1, 'plain', 9223372036854775807, x'0102'), (2, 'has "quote", comma', null, null), (3, 'multi
line', 5, null);
  `)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const file = (name: string, content?: string) => {
  const p = join(dir, name)
  if (content !== undefined) writeFileSync(p, content)
  return p
}
const all = { kind: 'table' as const, query: { table: 't', filters: [], sort: [], search: '' } }

describe('exportRows', () => {
  it('writes RFC 4180 CSV', () => {
    const p = file('out.csv')
    expect(exportRows(db, all, 'csv', p)).toBe(3)
    expect(readFileSync(p, 'utf8')).toBe(
      'id,name,big,data\r\n1,plain,9223372036854775807,AQI=\r\n2,"has ""quote"", comma",,\r\n3,"multi\nline",5,\r\n'
    )
  })

  it('writes JSON with exact big integers and honours filters', () => {
    const p = file('out.json')
    const q = { kind: 'table' as const, query: { ...all.query, filters: [{ column: 'id', op: '=' as const, value: '1' }] } }
    expect(exportRows(db, q, 'json', p)).toBe(1)
    expect(readFileSync(p, 'utf8')).toBe('[\n  {"id": 1, "name": "plain", "big": 9223372036854775807, "data": "AQI="}\n]\n')
  })

  it('exports query results and refuses writes', () => {
    const p = file('q.json')
    expect(exportRows(db, { kind: 'sql', sql: 'select id from t where 0' }, 'json', p)).toBe(0)
    expect(readFileSync(p, 'utf8')).toBe('[]\n')
    expect(() => exportRows(db, { kind: 'sql', sql: 'delete from t' }, 'csv', p)).toThrow(/read-only/)
  })
})

describe('SQL export', () => {
  it('writes literals that keep their storage class', () => {
    expect(sqlLiteral(null)).toBe('NULL')
    expect(sqlLiteral(9223372036854775807n)).toBe('9223372036854775807')
    expect(sqlLiteral(1)).toBe('1.0')
    expect(sqlLiteral(1e300)).toBe('1e+300')
    expect(sqlLiteral(-Infinity)).toBe('-1e999')
    expect(sqlLiteral("it's")).toBe("'it''s'")
    expect(sqlLiteral('a\0b')).toBe("CAST(X'610062' AS TEXT)")
    expect(sqlLiteral(Buffer.from([1, 0xab]))).toBe("X'01AB'")
  })

  it('exports filtered table rows as INSERT statements, skipping generated columns', () => {
    db.exec('create table g(a integer, b as (a * 2))')
    db.exec('insert into g(a) values (1), (2)')
    const p = file('g.sql')
    const q = { kind: 'table' as const, query: { table: 'g', filters: [{ column: 'a', op: '=' as const, value: '2' }], sort: [], search: '' } }
    expect(exportRows(db, q, 'sql', p)).toBe(1)
    expect(readFileSync(p, 'utf8')).toBe('BEGIN TRANSACTION;\nINSERT INTO "g" ("a") VALUES (2);\nCOMMIT;\n')
    expect(() => exportRows(db, { kind: 'sql', sql: 'select 1' }, 'sql', p)).toThrow(/table/)
  })

  it('dumps a database that loads back identically', () => {
    db.pragma('foreign_keys = off') // rows below are out of dependency order, as a dump may see them
    db.exec(`
      create table "we""ird"(id integer primary key autoincrement, r real, t text, g as (id + 1) stored);
      insert into "we""ird"(r, t) values (1.0, 'a''b' || char(0) || 'c'), (-1e999, null);
      delete from "we""ird" where id = 2;
      create index ix on t(name);
      create view v as select id from t;
      create trigger tr after insert on t begin select 1; end;
      create virtual table f using fts5(body);
      insert into f values ('hello world');
      create table parent(id integer primary key);
      create table child(pid references parent(id));
      insert into child values (1);
      insert into parent values (1);
    `)
    const p = file('dump.sql')
    expect(exportDatabase(db, p)).toBe(7)
    const copy = new Database(':memory:')
    copy.pragma('foreign_keys = on')
    copy.exec(readFileSync(p, 'utf8'))

    const schema = (d: Database.Database) =>
      d.prepare('select type, name, sql from sqlite_schema order by name').all()
    expect(schema(copy)).toEqual(schema(db))
    for (const table of ['t', 'we"ird', 'child', 'sqlite_sequence']) {
      const q = `select *, ${table === 'we"ird' ? 'typeof(r), ' : ''}1 from "${table.replace('"', '""')}"`
      expect(copy.prepare(q).safeIntegers().all()).toEqual(db.prepare(q).safeIntegers().all())
    }
    expect(copy.prepare(`select rowid from f where f match 'hello'`).all()).toEqual([{ rowid: 1 }])
    copy.prepare(`insert into "we""ird"(r) values (0)`).run()
    expect(copy.prepare(`select max(id) m from "we""ird"`).get()).toEqual({ m: 3 })
  })
})

describe('CSV import', () => {
  it('detects delimiters and infers types', () => {
    expect(detectDelimiter('a;b;c\n1;2;3\n')).toBe(';')
    expect(detectDelimiter('a\tb\n"x,y"\t2\n')).toBe('\t')
    expect(detectDelimiter('"a,b";c\n1;2')).toBe(';')
    expect(inferType(['1', '-2', ''])).toBe('INTEGER')
    expect(inferType(['1', '2.5e3'])).toBe('REAL')
    expect(inferType(['007', '123'])).toBe('TEXT')
    expect(inferType(['x', '1'])).toBe('TEXT')
  })

  it('previews with headers, deduplicated names and a BOM', async () => {
    const p = file('in.csv', '﻿name,qty,name,\r\nann,1,x,\r\n"bo, b",2,y,z\r\n')
    const pv = await previewCsv(p, { delimiter: null, header: true, emptyAsNull: true })
    expect(pv).toEqual({
      delimiter: ',',
      columns: ['name', 'qty', 'name_2', 'column4'],
      rows: [['ann', '1', 'x', ''], ['bo, b', '2', 'y', 'z']],
      types: ['TEXT', 'INTEGER', 'TEXT', 'TEXT']
    })
  })

  it('imports into a new table as one undo step', async () => {
    const p = file('in.csv', 'name,qty\nann,1\nbob,\n')
    const s = DbSession.fromDatabase(db)
    const opts = { delimiter: null, header: true, emptyAsNull: true }
    const n = await s.mutateAsync('Import CSV', (d) =>
      importCsv(d, p, opts, { kind: 'new', table: 'imp', columns: [{ name: 'name', type: 'TEXT' }, { name: 'qty', type: 'INTEGER' }] })
    )
    expect(n).toBe(2)
    expect(s.db.prepare('select name, qty, typeof(qty) as t from imp').all()).toEqual([
      { name: 'ann', qty: 1, t: 'integer' },
      { name: 'bob', qty: null, t: 'null' }
    ])
    s.undo()
    expect(s.db.prepare(`select count(*) from sqlite_schema where name = 'imp'`).pluck().get()).toBe(0)
  })

  it('imports into an existing table with a mapping, rolling back on error', async () => {
    const s = DbSession.fromDatabase(db)
    const opts = { delimiter: ',', header: false, emptyAsNull: false }
    const target = { kind: 'existing' as const, table: 't', mapping: [null, 'name', 'id'] }
    await s.mutateAsync('Import CSV', (d) => importCsv(d, file('a.csv', 'skip,new,10\nskip,,11\n'), opts, target))
    expect(s.db.prepare('select id, name from t where id >= 10').all()).toEqual([
      { id: 10, name: 'new' },
      { id: 11, name: '' }
    ])

    await expect(
      s.mutateAsync('Import CSV', (d) => importCsv(d, file('b.csv', 'x,ok,20\nx,dup,1\n'), opts, target))
    ).rejects.toThrow(/Row 2: UNIQUE constraint failed/)
    expect(s.db.prepare('select count(*) from t where id = 20').pluck().get()).toBe(0)
    expect(s.db.inTransaction).toBe(false)
  })
})

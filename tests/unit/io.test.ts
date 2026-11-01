import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DbSession } from '../../src/worker/db-session'
import { detectDelimiter, importCsv, inferType, previewCsv } from '../../src/worker/io/csv'
import { exportRows } from '../../src/worker/io/export'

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

import { describe, expect, it } from 'vitest'
import { parseCreateTable } from '../../src/worker/schema/parser'
import { renameIdents, sameSql, tokenize } from '../../src/worker/schema/tokenizer'

describe('tokenize', () => {
  it('handles quoting styles, comments and blobs', () => {
    const t = tokenize(`select "a""b", [c d], \`e\`, 'it''s', x'00ff', 1.5e3 -- trailing\n /* block */ <= ||`)
    expect(t.map((x) => [x.kind, x.value])).toEqual([
      ['word', 'select'],
      ['quoted', 'a"b'],
      ['punct', ','],
      ['quoted', 'c d'],
      ['punct', ','],
      ['quoted', 'e'],
      ['punct', ','],
      ['string', "it's"],
      ['punct', ','],
      ['blob', "x'00ff'"],
      ['punct', ','],
      ['number', '1.5e3'],
      ['punct', '<='],
      ['punct', '||']
    ])
  })

  it('renames identifiers but not strings or function names', () => {
    const renames = new Map([['age', 'years'], ['max', 'biggest']])
    expect(renameIdents(`age > 0 and "AGE" < max(age, 'age') and max > 1`, renames)).toBe(
      `"years" > 0 and "years" < max("years", 'age') and "biggest" > 1`
    )
  })

  it('compares SQL ignoring whitespace and keyword case', () => {
    expect(sameSql('a  >  0 AND b', 'a>0 and b')).toBe(true)
    expect(sameSql('a > 0', 'a > 1')).toBe(false)
  })
})

describe('parseCreateTable', () => {
  it('parses columns, types and every column constraint', () => {
    const p = parseCreateTable(`CREATE TABLE IF NOT EXISTS main."order items" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      "name" VARCHAR(20, 2) NOT NULL ON CONFLICT REPLACE COLLATE NOCASE,
      price DECIMAL(10,2) DEFAULT -1.5 CHECK (price >= 0 AND (price < 1000)),
      created TEXT DEFAULT (datetime('now')),
      sku UNSIGNED BIG INT CONSTRAINT sku_u UNIQUE,
      owner INT REFERENCES users(id) ON DELETE CASCADE ON UPDATE SET NULL DEFERRABLE INITIALLY DEFERRED,
      total REAL GENERATED ALWAYS AS (price * 2) STORED,
      half AS (price / 2),
      note
    )`)
    expect(p.def.name).toBe('order items')
    expect(p.def.primaryKey).toEqual(['id'])
    expect(p.def.autoincrement).toBe(true)
    const [id, name, price, created, sku, owner, total, half, note] = p.def.columns
    expect(id.type).toBe('INTEGER')
    expect(name).toMatchObject({ name: 'name', type: 'VARCHAR(20, 2)', notNull: true, collate: 'NOCASE' })
    expect(price).toMatchObject({ type: 'DECIMAL(10,2)', defaultValue: '-1.5', check: 'price >= 0 AND (price < 1000)' })
    expect(created.defaultValue).toBe(`(datetime('now'))`)
    expect(sku).toMatchObject({ type: 'UNSIGNED BIG INT', unique: true })
    expect(owner.references).toEqual({ table: 'users', column: 'id', onDelete: 'CASCADE', onUpdate: 'SET NULL' })
    expect(total.generated).toEqual({ expr: 'price * 2', stored: true })
    expect(half.generated).toEqual({ expr: 'price / 2', stored: false })
    expect(note).toMatchObject({ name: 'note', type: '' })

    expect(p.columns[1].parts.map((x) => x.sql)).toEqual(['NOT NULL ON CONFLICT REPLACE', 'COLLATE NOCASE'])
    expect(p.columns[4].parts[0]).toEqual({ kind: 'unique', sql: 'CONSTRAINT sku_u UNIQUE' })
  })

  it('parses table constraints and options', () => {
    const p = parseCreateTable(`create table t (
      a text, b int, "check" int, -- comment, with comma
      constraint pk primary key (b, a desc),
      unique (a, b) on conflict ignore,
      check (b > 0),
      foreign key (a) references other(x)
    ) without rowid, strict`)
    expect(p.def.columns.map((c) => c.name)).toEqual(['a', 'b', 'check'])
    expect(p.def.primaryKey).toEqual(['b', 'a'])
    expect(p.pkConstraintSql).toBe('constraint pk primary key (b, a desc)')
    expect(p.def.constraints).toEqual([
      'unique (a, b) on conflict ignore',
      'check (b > 0)',
      'foreign key (a) references other(x)'
    ])
    expect(p.def).toMatchObject({ withoutRowid: true, strict: true })
  })

  it('reports unparseable definitions', () => {
    expect(() => parseCreateTable('create table t (a int bogus stuff)')).not.toThrow()
    expect(() => parseCreateTable('create table t (a int primary)')).toThrow(/Expected KEY/)
    expect(() => parseCreateTable('create table t as select 1')).toThrow(/column list/)
  })
})

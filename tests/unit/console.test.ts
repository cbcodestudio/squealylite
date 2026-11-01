import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { splitStatements } from '../../src/worker/console'
import { DbSession } from '../../src/worker/db-session'

describe('splitStatements', () => {
  it('splits on top-level semicolons, ignoring strings and comments', () => {
    expect(splitStatements(`select ';' ; -- a; b\n select 2;;  `)).toEqual([`select ';'`, `select 2`])
  })

  it('keeps trigger bodies (with CASE … END) together', () => {
    const script = `
      create temp trigger t after insert on x begin
        update x set a = case when new.a > 0 then 1 else 0 end;
        delete from y;
      end;
      select 1`
    const parts = splitStatements(script)
    expect(parts).toHaveLength(2)
    expect(parts[0]).toMatch(/^create temp trigger[\s\S]*end$/)
    expect(parts[1]).toBe('select 1')
  })
})

describe('DbSession.runScript', () => {
  const session = () => {
    const db = new Database(':memory:')
    db.exec(`create table t(id integer primary key, v); insert into t(v) values (1), (2), (3)`)
    return DbSession.fromDatabase(db)
  }

  it('returns rows, caps them, and records no undo step for reads', () => {
    const s = session()
    const [r] = s.runScript('select id, v * 10 as ten from t', 2)
    expect(r).toMatchObject({ kind: 'rows', columns: ['id', 'ten'], rows: [[1, 10], [2, 20]], truncated: true })
    expect(s.state().canUndo).toBe(false)
  })

  it('runs writes as one undoable step and stops at the first error', () => {
    const s = session()
    const results = s.runScript(`delete from t where id = 1; update t set v = 0; select nope from t; delete from t`, 100)
    expect(results.map((r) => r.kind)).toEqual(['changes', 'changes', 'error'])
    expect(results[1]).toMatchObject({ changes: 2 })
    expect(s.db.prepare('select count(*) from t').pluck().get()).toBe(2)
    expect(s.state()).toMatchObject({ undoLabel: 'Run SQL', dirty: true })
    s.undo()
    expect(s.db.prepare('select sum(v) from t').pluck().get()).toBe(6)
  })

  it('rejects manual transaction control', () => {
    const [r] = session().runScript('begin', 10)
    expect(r).toMatchObject({ kind: 'error', message: expect.stringMatching(/Transactions are managed/) })
  })
})

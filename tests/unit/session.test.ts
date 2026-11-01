import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadIntoMemory, saveToFile } from '../../src/worker/session'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-editor-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function makeDb(path: string, wal = false): Database.Database {
  const db = new Database(path)
  if (wal) db.pragma('journal_mode = WAL')
  db.exec(`create table t(id integer primary key, name text); insert into t(name) values ('a'), ('b');`)
  return db
}

describe('loadIntoMemory', () => {
  it('loads a rollback-journal database', () => {
    const path = join(dir, 'a.db')
    makeDb(path).close()
    const mem = loadIntoMemory(path)
    expect(mem.memory).toBe(true)
    expect(mem.prepare('select name from t order by id').pluck().all()).toEqual(['a', 'b'])
    expect(mem.pragma('foreign_keys', { simple: true })).toBe(1)
  })

  it('includes rows that exist only in the -wal file', () => {
    const path = join(dir, 'wal.db')
    const writer = makeDb(path, true)
    writer.pragma('wal_autocheckpoint = 0')
    writer.exec(`insert into t(name) values ('only-in-wal')`)
    expect(existsSync(path + '-wal')).toBe(true)

    const mem = loadIntoMemory(path)
    expect(mem.prepare('select count(*) from t').pluck().get()).toBe(3)
    // The in-memory copy must be writable even though the source was WAL.
    mem.exec(`insert into t(name) values ('c')`)
    writer.close()
  })

  it('opens an empty file as an empty database', () => {
    const path = join(dir, 'empty.db')
    writeFileSync(path, '')
    const mem = loadIntoMemory(path)
    expect(mem.prepare('select count(*) from sqlite_schema').pluck().get()).toBe(0)
  })

  it('rejects a file that is not a database', () => {
    const path = join(dir, 'junk.db')
    writeFileSync(path, 'this is not sqlite'.repeat(100))
    expect(() => loadIntoMemory(path)).toThrow(/not a database/)
  })

  it('does not modify the file on disk', () => {
    const path = join(dir, 'a.db')
    makeDb(path).close()
    const mem = loadIntoMemory(path)
    mem.exec(`delete from t`)
    const disk = new Database(path, { readonly: true })
    expect(disk.prepare('select count(*) from t').pluck().get()).toBe(2)
    disk.close()
  })
})

describe('saveToFile', () => {
  it('writes in-memory changes back to the original file', async () => {
    const path = join(dir, 'a.db')
    makeDb(path).close()
    const mem = loadIntoMemory(path)
    mem.exec(`update t set name = 'z' where id = 1; create table u(x)`)
    await saveToFile(mem, path)

    const disk = new Database(path, { readonly: true })
    expect(disk.prepare('select name from t where id = 1').pluck().get()).toBe('z')
    expect(disk.prepare(`select count(*) from sqlite_schema where name = 'u'`).pluck().get()).toBe(1)
    disk.close()
  })

  it('saves into a WAL-mode file while another connection has it open', async () => {
    const path = join(dir, 'wal.db')
    const other = makeDb(path, true)
    const mem = loadIntoMemory(path)
    mem.exec(`insert into t(name) values ('saved')`)
    await saveToFile(mem, path)

    expect(other.prepare('select count(*) from t').pluck().get()).toBe(3)
    expect(other.pragma('journal_mode', { simple: true })).toBe('wal')
    other.close()
  })

  it('save as writes a new file', async () => {
    const src = join(dir, 'a.db')
    const dest = join(dir, 'copy.db')
    makeDb(src).close()
    await saveToFile(loadIntoMemory(src), dest)
    const disk = new Database(dest, { readonly: true })
    expect(disk.prepare('select count(*) from t').pluck().get()).toBe(2)
    disk.close()
  })
})

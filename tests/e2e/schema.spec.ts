import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, test } from '@playwright/test'
import { clickMenu, launch } from './helpers'

let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-editor-schema-'))
})
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('edit a table schema, undo it, and create a new table', async () => {
  const path = join(dir, 'app.db')
  const db = new Database(path)
  db.exec(`
    create table users(id integer primary key, email text not null);
    insert into users(email) values ('a@x'), ('b@x');
  `)
  db.close()

  const { app, win } = await launch(path)
  const nav = win.getByRole('navigation', { name: 'Schema objects' })
  await nav.getByRole('button', { name: /users/ }).click()
  await win.getByRole('tab', { name: 'Structure' }).click()

  // Rename a column, change its type (forces a rebuild) and add a column.
  const names = win.getByLabel('Column name')
  await names.nth(1).fill('mail')
  await win.getByLabel('mail type').fill('VARCHAR(200)')
  await win.getByRole('button', { name: 'Add column' }).click()
  await names.nth(2).fill('age')
  await win.getByLabel('age type').fill('INT')
  await win.getByLabel('age default').fill('0')

  if (process.env.SCREENSHOT_EDITOR) await win.screenshot({ path: process.env.SCREENSHOT_EDITOR })
  await win.getByRole('button', { name: 'Review changes…' }).click()
  const dialog = win.getByRole('dialog', { name: 'Review schema changes' })
  await expect(dialog).toContainText('RENAME COLUMN "email" TO "mail"')
  await expect(dialog).toContainText('the table will be rebuilt')
  if (process.env.SCREENSHOT) await win.screenshot({ path: process.env.SCREENSHOT })
  await dialog.getByRole('button', { name: 'Apply' }).click()
  await expect(dialog).toBeHidden()

  await win.getByRole('tab', { name: 'Data' }).click()
  await expect(win.getByRole('columnheader')).toHaveText([/id/, /mail/, /age/])
  await expect(win.getByRole('gridcell', { name: 'b@x' })).toBeVisible()

  // Undo restores the original schema.
  await win.getByRole('button', { name: 'Undo' }).click()
  await expect(win.getByRole('columnheader')).toHaveText([/id/, /email/])

  // Create a new table.
  await nav.getByRole('button', { name: 'New table' }).click()
  await win.getByLabel('Table name').fill('tags')
  await win.getByRole('button', { name: 'Add column' }).click()
  await win.getByLabel('Column name').nth(1).fill('label')
  await win.getByLabel('label not null').check()
  await win.getByRole('button', { name: 'Review & create…' }).click()
  await expect(dialog).toContainText('CREATE TABLE "tags"')
  await dialog.getByRole('button', { name: 'Apply' }).click()
  await expect(nav.getByRole('button', { name: /tags/ })).toBeVisible()
  await expect(win.getByRole('heading', { name: 'tags' })).toBeVisible()

  // Validation errors are reported without applying anything.
  await win.getByRole('tab', { name: 'Structure' }).click()
  await win.getByLabel('Column name').nth(1).fill('id')
  await win.getByRole('button', { name: 'Review changes…' }).click()
  await expect(win.getByRole('alert')).toContainText('Duplicate column name')

  await clickMenu(app, 'File', 'Save')
  await expect(win.getByRole('tab', { name: /app\.db/ }).getByLabel('unsaved changes')).toHaveCount(0)
  await app.close()

  const saved = new Database(path, { readonly: true })
  expect(saved.prepare(`select name from pragma_table_info('users')`).pluck().all()).toEqual(['id', 'email'])
  expect(saved.prepare(`select sql from sqlite_schema where name = 'tags'`).pluck().get()).toContain('"label" NOT NULL')
  saved.close()
})

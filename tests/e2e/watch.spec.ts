import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, test } from '@playwright/test'
import { clickMenu, launch } from './helpers'

let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-editor-watch-'))
})
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

for (const journal of ['delete', 'wal'] as const) {
  test(`reloads when another program changes the file (${journal} journal)`, async () => {
    const path = join(dir, 'shop.db')
    const other = new Database(path)
    other.pragma(`journal_mode = ${journal}`)
    other.exec(`create table items(id integer primary key, name text); insert into items(name) values ('pen'), ('ink');`)

    const { app, win } = await launch(path)
    await win.getByRole('navigation', { name: 'Schema objects' }).getByRole('button', { name: /^items/ }).click()
    const cell = (name: string) => win.getByRole('gridcell', { name, exact: true })
    await expect(cell('pen')).toBeVisible()

    other.exec(`update items set name = 'quill' where id = 1; insert into items(name) values ('paper')`)

    // The changed cell and the new row flash; the header says where the change came from.
    await expect(cell('quill')).toHaveClass(/fresh/)
    await expect(cell('paper')).toHaveClass(/fresh/)
    await expect(cell('ink')).not.toHaveClass(/fresh/)
    await expect(win.getByRole('status').filter({ hasText: 'Updated from disk' })).toBeVisible()
    await expect(win.locator('footer.status')).toContainText('3 rows')
    const tab = win.getByRole('tab', { name: /shop\.db/ })
    await expect(tab.getByLabel('unsaved changes')).toHaveCount(0)
    await expect(cell('quill')).not.toHaveClass(/fresh/, { timeout: 4000 })

    // The reload is one undo step back to what was shown before.
    await win.getByRole('button', { name: 'Undo' }).click()
    await expect(cell('pen')).toBeVisible()
    await expect(tab.getByLabel('unsaved changes')).toBeVisible()

    other.close()
    await app.evaluate(({ app }) => app.exit(0))
  })
}

test('asks before replacing unsaved edits, and ignores its own saves', async () => {
  const path = join(dir, 'shop.db')
  const other = new Database(path)
  other.exec(`create table items(id integer primary key, name text); insert into items(name) values ('pen'), ('ink');`)

  const { app, win } = await launch(path)
  await win.getByRole('navigation', { name: 'Schema objects' }).getByRole('button', { name: /^items/ }).click()
  const cell = (name: string) => win.getByRole('gridcell', { name, exact: true })

  await cell('ink').dblclick()
  await win.getByLabel('Edit name').fill('mine')
  await win.getByLabel('Edit name').press('Enter')
  await expect(cell('mine')).toBeVisible()

  other.exec(`update items set name = 'theirs' where id = 1`)
  const banner = win.getByRole('alert').filter({ hasText: 'was changed by another program' })
  await expect(banner).toBeVisible()
  await expect(cell('pen')).toBeVisible() // nothing replaced yet

  // Reloading takes the file's version; undo brings the edit back.
  await banner.getByRole('button', { name: 'Reload' }).click()
  await expect(cell('theirs')).toBeVisible()
  await expect(cell('ink')).toBeVisible()
  await expect(banner).toHaveCount(0)
  await win.getByRole('button', { name: 'Undo' }).click()
  await expect(cell('mine')).toBeVisible()
  await expect(cell('pen')).toBeVisible()

  // Keeping mine dismisses the banner, and later writes don't nag again.
  other.exec(`update items set name = 'again' where id = 1`)
  await expect(banner).toBeVisible()
  await banner.getByRole('button', { name: 'Keep my changes' }).click()
  await expect(banner).toHaveCount(0)
  other.exec(`update items set name = 'and again' where id = 1`)
  await win.waitForTimeout(1600) // past the settle delay and a polling interval
  await expect(banner).toHaveCount(0)
  await expect(cell('mine')).toBeVisible()

  // Saving still warns that it overwrites the other program's changes.
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
  await clickMenu(app, 'File', 'Save')
  await expect(win.getByRole('tab', { name: /shop\.db/ }).getByLabel('unsaved changes')).toHaveCount(0)
  expect(other.prepare('select name from items order by id').pluck().all()).toEqual(['pen', 'mine'])

  // Our own save is not an outside change: no reload lands on top of the edit.
  await win.waitForTimeout(1600)
  await expect(win.getByRole('button', { name: 'Undo' })).not.toHaveAttribute('title', /Reload from disk/)
  await expect(banner).toHaveCount(0)

  other.close()
  await app.evaluate(({ app }) => app.exit(0))
})

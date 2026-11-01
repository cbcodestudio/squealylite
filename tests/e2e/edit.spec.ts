import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'

let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-editor-edit-'))
})
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Click a menu item through the real application menu. */
function clickMenu(app: ElectronApplication, menu: string, item: string) {
  return app.evaluate(
    ({ Menu }, [m, i]) => {
      const top = Menu.getApplicationMenu()!.items.find((x) => x.label === m)!
      top.submenu!.items.find((x) => x.label === i)!.click()
    },
    [menu, item]
  )
}

test('edit, undo, insert, delete and save', async () => {
  const path = join(dir, 'people.db')
  const db = new Database(path)
  db.exec(`
    create table people(id integer primary key, name text not null, age int);
    insert into people(name, age) values ('Ada', 36), ('Grace', 85);
  `)
  db.close()

  const env = { ...process.env } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: ['out/main/index.js', path], env })
  const win = await app.firstWindow()
  win.setDefaultTimeout(5_000)
  await win.getByRole('navigation', { name: 'Schema objects' }).getByRole('button', { name: /people/ }).click()

  const tab = win.getByRole('tab', { name: /people\.db/ })
  const status = win.locator('footer.status')
  const cell = (name: string) => win.getByRole('gridcell', { name, exact: true })

  // Edit a cell.
  await cell('Ada').dblclick()
  await win.getByLabel('Edit name').fill('Ada Lovelace')
  if (process.env.SCREENSHOT) await win.screenshot({ path: process.env.SCREENSHOT })
  await win.getByLabel('Edit name').press('Enter')
  await expect(cell('Ada Lovelace')).toBeVisible()
  await expect(tab).toContainText('●')

  // Undo returns to the saved state, so the tab is clean again; redo re-applies.
  await win.getByRole('button', { name: 'Undo' }).click()
  await expect(cell('Ada')).toBeVisible()
  await expect(tab).not.toContainText('●')
  await win.getByRole('button', { name: 'Redo' }).click()
  await expect(cell('Ada Lovelace')).toBeVisible()

  // Type-to-edit a number.
  await cell('85').click()
  await win.keyboard.type('9')
  await win.keyboard.press('Enter')
  await expect(cell('9')).toBeVisible()

  // Insert, then delete via the row gutter.
  await win.getByRole('button', { name: '+ Row' }).click()
  await expect(status).toContainText('3 rows')
  await win.getByRole('rowheader', { name: '3' }).click()
  await win.keyboard.press('Delete')
  await expect(status).toContainText('2 rows')

  // Constraint errors are reported and change nothing.
  await cell('Grace').click()
  await win.getByRole('button', { name: 'Set NULL' }).click()
  await expect(win.getByRole('alert')).toContainText('NOT NULL')
  await expect(cell('Grace')).toBeVisible()

  await clickMenu(app, 'File', 'Save')
  await expect(tab).not.toContainText('●')
  await app.close()

  const saved = new Database(path, { readonly: true })
  expect(saved.prepare('select name, age from people order by id').all()).toEqual([
    { name: 'Ada Lovelace', age: 36 },
    { name: 'Grace', age: 9 }
  ])
  saved.close()
})

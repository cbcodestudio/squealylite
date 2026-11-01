import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { _electron as electron, expect, test } from '@playwright/test'

let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-editor-console-'))
})
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('runs queries and writes, and undoes a run as one step', async () => {
  const path = join(dir, 'c.db')
  const db = new Database(path)
  db.exec(`create table items(id integer primary key, name text); insert into items(name) values ('a'), ('b')`)
  db.close()

  const env = { ...process.env } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: ['out/main/index.js', path], env })
  const win = await app.firstWindow()
  win.setDefaultTimeout(5_000)

  await win.getByRole('button', { name: 'SQL console' }).click()
  const editor = win.locator('.cm-content')
  await editor.click()
  await win.keyboard.insertText(
    `insert into items(name) values ('c');\ncreate table extra(x);\nselect id, name from items order by id;\nselect nope;`
  )
  await win.keyboard.press('Control+Enter')

  const results = win.getByLabel('Results')
  await expect(results.locator('section')).toHaveCount(4)
  await expect(results).toContainText('1 row changed')
  await expect(results.locator('td', { hasText: 'c' })).toBeVisible()
  await expect(results.getByRole('alert')).toContainText('no such column: nope')
  if (process.env.SCREENSHOT) await win.screenshot({ path: process.env.SCREENSHOT })

  // The sidebar picks up the new table; undo removes both changes at once.
  const nav = win.getByRole('navigation', { name: 'Schema objects' })
  await expect(nav.getByRole('button', { name: /extra/ })).toBeVisible()
  await nav.getByRole('button', { name: /items/ }).click()
  await expect(win.locator('footer.status')).toContainText('3 rows')
  await win.getByRole('button', { name: 'Undo' }).click()
  await expect(win.locator('footer.status')).toContainText('2 rows')
  await expect(nav.getByRole('button', { name: /extra/ })).toBeHidden()

  // Console text survives switching views.
  await nav.getByRole('button', { name: 'SQL console' }).click()
  await expect(editor).toContainText('select nope')
  await app.evaluate(({ app }) => app.exit(0))
})

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'

let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-editor-io-'))
})
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Make the next native open/save dialogs return `path`. */
function stubDialogs(app: ElectronApplication, path: string) {
  return app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as typeof dialog.showSaveDialog
  }, path)
}

test('imports a CSV into a new table and exports it back out', async () => {
  const dbPath = join(dir, 'io.db')
  new Database(dbPath).exec('create table t(x)').close()
  const csv = join(dir, 'people list.csv')
  writeFileSync(csv, 'name;age;zip\nAda;36;02139\n"Lovelace; A.";;10001\n')

  const env = { ...process.env } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: ['out/main/index.js', dbPath], env })
  const win = await app.firstWindow()
  win.setDefaultTimeout(5_000)

  await stubDialogs(app, csv)
  await win.getByRole('button', { name: 'Import CSV…' }).click()
  const dialog = win.getByRole('dialog', { name: 'Import CSV' })
  await expect(dialog).toContainText('detected Semicolon')
  await expect(dialog.getByLabel('New table name')).toHaveValue('people_list')
  await expect(dialog.getByLabel('Type for column 2')).toHaveValue('INTEGER')
  await expect(dialog.getByLabel('Type for column 3')).toHaveValue('TEXT')
  if (process.env.SCREENSHOT) await win.screenshot({ path: process.env.SCREENSHOT })
  await dialog.getByRole('button', { name: 'Import' }).click()

  await expect(win.getByRole('status')).toContainText('Imported 2 rows into people_list')
  await expect(win.getByRole('gridcell', { name: 'Lovelace; A.' })).toBeVisible()
  await expect(win.getByRole('gridcell', { name: '02139' })).toBeVisible()

  // Export the table as CSV.
  const out = join(dir, 'out.csv')
  await stubDialogs(app, out)
  await win.getByLabel('Export rows').selectOption('csv')
  await expect(win.getByRole('status')).toContainText('Exported 2 rows to out.csv')
  expect(readFileSync(out, 'utf8')).toBe('name,age,zip\r\nAda,36,02139\r\nLovelace; A.,,10001\r\n')

  // Export a console query as JSON.
  const json = join(dir, 'q.json')
  await stubDialogs(app, json)
  await win.getByRole('button', { name: 'SQL console' }).click()
  await win.locator('.cm-content').click()
  await win.keyboard.insertText('select name, age from people_list order by name')
  await win.keyboard.press('Control+Enter')
  await win.getByRole('button', { name: 'JSON' }).click()
  await expect(win.getByRole('status')).toContainText('Exported 2 rows to q.json')
  expect(JSON.parse(readFileSync(json, 'utf8'))).toEqual([
    { name: 'Ada', age: 36 },
    { name: 'Lovelace; A.', age: null }
  ])
  await app.evaluate(({ app }) => app.exit(0))
})

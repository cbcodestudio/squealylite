import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { _electron as electron, expect, test, type Page } from '@playwright/test'

let dir: string
let path: string

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-editor-grid-'))
  path = join(dir, 'big.db')
  const db = new Database(path)
  db.exec(`
    create table items(id integer primary key, label text, qty int, note text);
    with recursive n(i) as (select 1 union all select i + 1 from n where i < 300000)
    insert into items select i, 'item-' || i, i % 97, case when i % 10 = 0 then null else 'n' end from n;
  `)
  db.close()
})
test.afterAll(() => rmSync(dir, { recursive: true, force: true }))

async function openItems(): Promise<{ win: Page; close: () => Promise<void> }> {
  const env = { ...process.env } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: ['out/main/index.js', path], env })
  const win = await app.firstWindow()
  win.setDefaultTimeout(5_000)
  await win.getByRole('navigation', { name: 'Schema objects' }).getByRole('button', { name: /items/ }).click()
  return { win, close: () => app.close() }
}

const status = (win: Page) => win.locator('footer.status')
const firstCell = (win: Page, col: number) =>
  win.getByRole('grid').locator('.body [role=row]').first().getByRole('gridcell').nth(col)

test('pages through a large table, sorts and filters', async () => {
  const { win, close } = await openItems()
  await expect(status(win)).toContainText('300,000 rows')
  await expect(firstCell(win, 1)).toHaveText('item-1')

  // Jump to the bottom: the last row must load even though the scroll height is scaled.
  await win.getByRole('grid').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(win.getByRole('gridcell', { name: 'item-300000', exact: true })).toBeVisible()

  // Sort by qty descending (click twice).
  const qtyHeader = win.getByRole('columnheader').filter({ hasText: 'qty' }).getByRole('button')
  await qtyHeader.click()
  await qtyHeader.click()
  await expect(firstCell(win, 2)).toHaveText('96')

  // Global search.
  await win.getByLabel('Search').fill('item-29999')
  await expect(status(win)).toContainText('11 rows (filtered)')

  // Column filter on NULL.
  await win.getByLabel('Search').fill('')
  await win.getByRole('button', { name: '+ Filter' }).click()
  await win.getByLabel('Filter column').selectOption('note')
  await win.getByLabel('Filter operator').selectOption('is null')
  await expect(status(win)).toContainText('30,000 rows (filtered)')
  await expect(firstCell(win, 3)).toHaveText('NULL')

  await win.screenshot({ path: process.env.SCREENSHOT ?? join(dir, 'grid.png') })
  await close()
})

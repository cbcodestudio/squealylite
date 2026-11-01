import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { _electron as electron, expect, test } from '@playwright/test'

function launch(dbPath: string) {
  const env = { ...process.env } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  return electron.launch({ args: ['out/main/index.js', dbPath], env })
}

let dir: string
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sqlite-editor-e2e-'))
})
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('opens a database from the command line and lists its objects', async () => {
  const path = join(dir, 'shop.db')
  const db = new Database(path)
  db.exec(`
    create table customers(id integer primary key, name text not null);
    create table orders(id integer primary key, customer_id integer references customers(id));
    create index orders_customer on orders(customer_id);
    create view big_orders as select * from orders;
    insert into customers(name) values ('Ada'), ('Grace'), ('Linus');
  `)
  db.close()

  const app = await launch(path)
  const win = await app.firstWindow()
  win.setDefaultTimeout(5_000)

  await expect(win.getByRole('tab', { name: /shop\.db/ })).toBeVisible()
  const nav = win.getByRole('navigation', { name: 'Schema objects' })
  await expect(nav.getByRole('button', { name: /customers/ })).toBeVisible()
  await expect(nav.getByRole('button', { name: /orders_customer/ })).toBeVisible()
  await expect(nav.getByRole('button', { name: /big_orders/ })).toBeVisible()

  await nav.getByRole('button', { name: /customers/ }).click()
  await expect(win.locator('footer.status')).toContainText('3 rows')
  await expect(win.getByRole('gridcell', { name: 'Grace' })).toBeVisible()
  await win.getByRole('tab', { name: 'SQL' }).click()
  await expect(win.locator('pre')).toContainText('CREATE TABLE customers')

  await win.screenshot({ path: process.env.SCREENSHOT ?? join(dir, 'shot.png') })
  await app.close()
})

test('shows an error for a file that is not a database', async () => {
  const path = join(dir, 'junk.db')
  writeFileSync(path, 'nope'.repeat(500))
  const app = await launch(path)
  const win = await app.firstWindow()
  win.setDefaultTimeout(5_000)
  await expect(win.getByRole('alert')).toContainText('file is not a database')
  await app.close()
})

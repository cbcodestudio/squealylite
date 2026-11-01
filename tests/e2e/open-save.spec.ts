import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, test } from '@playwright/test'
import { launch, launchSecondInstance } from './helpers'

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

  const { app, win } = await launch(path)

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
  const { app, win } = await launch(path)
  await expect(win.getByRole('alert')).toContainText('file is not a database')
  await app.close()
})

test('a second launch hands its file to the running window, and files show as recent', async () => {
  const a = join(dir, 'first.db')
  const b = join(dir, 'second.db')
  for (const p of [a, b]) new Database(p).exec('create table t(x)').close()

  const { app, win, userData } = await launch(a)
  await expect(win.getByRole('tab', { name: /first\.db/ })).toBeVisible()
  expect(await launchSecondInstance(userData, b)).toBe(0)
  await expect(win.getByRole('tab', { name: /second\.db/ })).toBeVisible()

  for (const name of ['first.db', 'second.db']) await win.getByRole('button', { name: `Close ${name}` }).click()
  await expect(win.getByRole('button', { name: /second\.db/ })).toBeVisible()
  await win.getByRole('button', { name: /first\.db/ }).click()
  await expect(win.getByRole('tab', { name: /first\.db/ })).toBeVisible()
  await app.close()
})

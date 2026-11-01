import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { buildMenu } from './menu'
import { confirmDiscard, openPath, registerIpc } from './ipc'
import * as sessions from './sessions'

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 640,
    minHeight: 400,
    show: false,
    title: 'SQLite Editor',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })

  win.once('ready-to-show', () => win.show())

  let closing = false
  win.on('close', async (e) => {
    if (closing) return
    const dirty = sessions.all().filter((s) => s.state.dirty)
    if (dirty.length === 0) return
    e.preventDefault()
    if (await confirmDiscard(win, dirty)) {
      closing = true
      win.close()
    }
  })

  win.on('closed', () => {
    for (const s of sessions.all()) void sessions.close(s)
  })

  // Never navigate away from the app or open new windows from content.
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(import.meta.dirname, '../renderer/index.html'))

  buildMenu(win)
  // Unpackaged, argv[1] is the app entry point rather than a user argument.
  const userArgs = process.argv.slice(app.isPackaged ? 1 : 2)
  win.webContents.once('did-finish-load', () => void openFromArgs(win, userArgs))
  return win
}

/** Open any database files passed on the command line (also how OS file associations arrive). */
async function openFromArgs(win: BrowserWindow, args: string[]): Promise<void> {
  for (const arg of args) {
    if (arg.startsWith('-')) continue
    const path = resolve(arg)
    try {
      if (!statSync(path).isFile()) continue
      const info = await openPath(win, path)
      if (info) win.webContents.send('session:opened', info)
    } catch (e) {
      win.webContents.send('app:error', `Could not open ${arg}: ${(e as Error).message}`)
    }
  }
}

app.whenReady().then(() => {
  registerIpc()
  sessions.setChangeListener((info) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('session:update', info)
  })
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

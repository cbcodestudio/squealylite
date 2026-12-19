import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { buildMenu } from './menu'
import { confirmDiscard, openPath, registerIpc } from './ipc'
import { recentPaths, setRecentListener } from './recent'
import * as sessions from './sessions'
import icon from '../../build/icon.png?asset'

// Lets tests (or portable setups) keep settings and the single-instance lock separate.
if (process.env.SQLITE_EDITOR_USER_DATA) app.setPath('userData', process.env.SQLITE_EDITOR_USER_DATA)

let mainWindow: BrowserWindow | null = null
let loaded = false
/** Files asked for before the window could take them (launch arguments, macOS open-file). */
const pending: string[] = []

/** Arguments after the executable (and, unpackaged, after the app entry point). */
function userArgs(argv: string[]): string[] {
  return argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-'))
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 640,
    minHeight: 400,
    show: false,
    title: 'Squealy Lite',
    // macOS and Windows take the icon from the app bundle; Linux window managers need it here.
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  mainWindow = win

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
    mainWindow = null
    loaded = false
  })

  // Never navigate away from the app or open new windows from content.
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  win.webContents.once('did-finish-load', () => {
    loaded = true
    void openInWindow(win, pending.splice(0))
  })

  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(import.meta.dirname, '../renderer/index.html'))

  rebuildMenu()
  return win
}

function rebuildMenu(): void {
  if (!mainWindow) return
  buildMenu(mainWindow, (i) => {
    const path = recentPaths()[i]
    if (path) openFiles([path])
  })
}

/** Open files in the window, or queue them until it has loaded. */
function openFiles(paths: string[]): void {
  if (mainWindow && loaded) {
    void openInWindow(mainWindow, paths)
    return
  }
  pending.push(...paths)
  if (!mainWindow && app.isReady()) createWindow()
}

async function openInWindow(win: BrowserWindow, paths: string[]): Promise<void> {
  for (const path of paths) {
    try {
      if (!statSync(path).isFile()) continue
      const info = await openPath(win, path)
      if (info) win.webContents.send('session:opened', info)
    } catch (e) {
      win.webContents.send('app:error', `Could not open ${path}: ${(e as Error).message}`)
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  // Another instance is running; it receives our arguments via 'second-instance'.
  app.quit()
} else {
  pending.push(...userArgs(process.argv).map((a) => resolve(a)))

  app.on('second-instance', (_e, argv, cwd) => {
    openFiles(userArgs(argv).map((a) => resolve(cwd, a)))
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  // macOS delivers file associations and dock drops as open-file events, possibly before ready.
  app.on('open-file', (e, path) => {
    e.preventDefault()
    openFiles([path])
  })

  app.whenReady().then(() => {
    registerIpc()
    sessions.setChangeListener((info) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('session:update', info)
    })
    sessions.setDiskListener((e) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (e.kind === 'reloaded') w.webContents.send('session:reloaded', e.info)
        else w.webContents.send('session:diskConflict', e.tabId)
      }
    })
    setRecentListener(rebuildMenu)
    createWindow()
    app.on('activate', () => {
      if (!mainWindow) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

import { randomUUID } from 'node:crypto'
import { freemem } from 'node:os'
import { statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  RENDERER_METHODS,
  type CsvOptions,
  type ExportFormat,
  type ExportSource,
  type ImportTarget,
  type RendererMethod,
  type SessionInfo
} from '../shared/api'
import { addRecent, recentEntries, recentPaths } from './recent'
import * as sessions from './sessions'

const LARGE_FILE_BYTES = 1024 ** 3
const DB_FILTERS = [
  { name: 'SQLite databases', extensions: ['db', 'sqlite', 'sqlite3', 'db3'] },
  { name: 'All files', extensions: ['*'] }
]

const EXPORT_FILTERS: Record<ExportFormat, Electron.FileFilter> = {
  csv: { name: 'CSV', extensions: ['csv'] },
  json: { name: 'JSON', extensions: ['json'] },
  sql: { name: 'SQL', extensions: ['sql'] }
}

async function pickExportPath(
  win: BrowserWindow,
  name: string,
  ext: string,
  filter: Electron.FileFilter
): Promise<string | null> {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '_')}.${ext}`,
    filters: [filter]
  })
  return canceled || !filePath ? null : filePath
}

/** CSV files picked for import, by token, so the renderer never handles paths. */
const pickedFiles = new Map<string, string>()

function pickedPath(token: string): string {
  const path = pickedFiles.get(token)
  if (!path) throw new Error('The selected file is no longer available; pick it again')
  return path
}

function winOf(e: IpcMainInvokeEvent): BrowserWindow {
  return BrowserWindow.fromWebContents(e.sender)!
}

function formatBytes(n: number): string {
  return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`
}

/** Warn before loading a file that is large or would use much of the free memory. */
async function confirmLargeFile(win: BrowserWindow, path: string): Promise<boolean> {
  const size = statSync(path).size
  if (size < LARGE_FILE_BYTES && size < freemem() * 0.4) return true
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    message: `This database is ${formatBytes(size)}.`,
    detail: `It will be loaded fully into memory (${formatBytes(freemem())} free). Continue?`,
    buttons: ['Open', 'Cancel'],
    defaultId: 0,
    cancelId: 1
  })
  return response === 0
}

export async function openPath(win: BrowserWindow, path: string): Promise<SessionInfo | null> {
  const existing = sessions.findByPath(path)
  if (existing) return sessions.info(existing)
  if (!(await confirmLargeFile(win, path))) return null
  const s = await sessions.open(path)
  addRecent(path)
  return sessions.info(s)
}

async function saveAs(win: BrowserWindow, s: sessions.Session): Promise<boolean> {
  const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: s.path, filters: DB_FILTERS })
  if (canceled || !filePath) return false
  await sessions.save(s, filePath)
  addRecent(filePath)
  return true
}

async function save(win: BrowserWindow, s: sessions.Session): Promise<boolean> {
  if (sessions.changedOnDisk(s)) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      message: 'The file was changed by another program since it was opened.',
      detail: 'Saving will overwrite those changes.',
      buttons: ['Overwrite', 'Save As…', 'Cancel'],
      defaultId: 2,
      cancelId: 2
    })
    if (response === 1) return saveAs(win, s)
    if (response === 2) return false
  }
  await sessions.save(s)
  return true
}

/** Ask to save unsaved changes. Returns false if the user cancelled. */
export async function confirmDiscard(win: BrowserWindow, dirty: sessions.Session[]): Promise<boolean> {
  if (dirty.length === 0) return true
  const names = dirty.map((s) => sessions.info(s).name).join(', ')
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    message: `Save changes to ${names}?`,
    detail: 'Your changes will be lost if you don’t save them.',
    buttons: ['Save', 'Don’t Save', 'Cancel'],
    defaultId: 0,
    cancelId: 2
  })
  if (response === 2) return false
  if (response === 1) return true
  for (const s of dirty) if (!(await save(win, s))) return false
  return true
}

export function registerIpc(): void {
  ipcMain.handle('app:openDialog', async (e) => {
    const win = winOf(e)
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: DB_FILTERS })
    if (canceled || filePaths.length === 0) return null
    return openPath(win, filePaths[0])
  })

  ipcMain.handle('app:openPath', (e, path: unknown) => {
    if (typeof path !== 'string' || path === '') throw new Error('Invalid path')
    return openPath(winOf(e), path)
  })

  ipcMain.handle('app:recent', () => recentEntries())
  ipcMain.handle('app:openRecent', (e, index: number) => {
    const path = recentPaths()[index]
    if (!path) throw new Error('That file is no longer available')
    return openPath(winOf(e), path)
  })

  ipcMain.handle('app:save', (e, tabId: string) => save(winOf(e), sessions.get(tabId)))
  ipcMain.handle('app:reloadFromDisk', (_e, tabId: string) => sessions.reload(sessions.get(tabId)))
  ipcMain.handle('app:saveAs', (e, tabId: string) => saveAs(winOf(e), sessions.get(tabId)))

  ipcMain.handle('app:close', async (e, tabId: string) => {
    const s = sessions.get(tabId)
    if (!(await confirmDiscard(winOf(e), s.state.dirty ? [s] : []))) return false
    await sessions.close(s)
    return true
  })

  ipcMain.handle('app:export', async (e, tabId: string, source: ExportSource, format: ExportFormat, name: string) => {
    const filter = EXPORT_FILTERS[format]
    if (!filter) throw new Error(`Unknown export format: ${format}`)
    const s = sessions.get(tabId)
    const filePath = await pickExportPath(winOf(e), name, format, filter)
    if (!filePath) return null
    const { rows } = await sessions.call(s, 'exportRows', { source, format, path: filePath })
    return { rows, file: basename(filePath) }
  })

  ipcMain.handle('app:exportDatabase', async (e, tabId: string) => {
    const s = sessions.get(tabId)
    const filePath = await pickExportPath(winOf(e), basename(s.path, extname(s.path)), 'sql', EXPORT_FILTERS.sql)
    if (!filePath) return null
    const { rows } = await sessions.call(s, 'exportDatabase', { path: filePath })
    return { rows, file: basename(filePath) }
  })

  ipcMain.handle('app:pickCsv', async (e) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(winOf(e), {
      properties: ['openFile'],
      filters: [
        { name: 'Delimited text', extensions: ['csv', 'tsv', 'txt'] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    if (canceled || filePaths.length === 0) return null
    const token = randomUUID()
    pickedFiles.set(token, filePaths[0])
    return { token, name: basename(filePaths[0], extname(filePaths[0])) }
  })

  ipcMain.handle('app:previewCsv', (_e, tabId: string, token: string, options: CsvOptions) =>
    sessions.call(sessions.get(tabId), 'previewCsv', { path: pickedPath(token), options })
  )

  ipcMain.handle('app:importCsv', async (_e, tabId: string, token: string, options: CsvOptions, target: ImportTarget) => {
    const result = await sessions.call(sessions.get(tabId), 'importCsv', { path: pickedPath(token), options, target })
    pickedFiles.delete(token)
    return result
  })

  ipcMain.handle('db:call', (_e, tabId: string, method: string, args: unknown) => {
    if (!(RENDERER_METHODS as readonly string[]).includes(method)) throw new Error(`Method not allowed: ${method}`)
    return sessions.call(sessions.get(tabId), method as RendererMethod, args as never)
  })
}

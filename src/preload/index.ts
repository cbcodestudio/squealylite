import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  CsvOptions,
  CsvPreview,
  ExportFormat,
  ExportSource,
  ImportTarget,
  MenuCommand,
  RendererMethod,
  SessionInfo,
  WorkerArgs,
  WorkerResult
} from '../shared/api'

const api = {
  openDialog: (): Promise<SessionInfo | null> => ipcRenderer.invoke('app:openDialog'),
  recent: (): Promise<{ name: string; folder: string }[]> => ipcRenderer.invoke('app:recent'),
  openRecent: (index: number): Promise<SessionInfo | null> => ipcRenderer.invoke('app:openRecent', index),
  openFile: (file: File): Promise<SessionInfo | null> =>
    ipcRenderer.invoke('app:openPath', webUtils.getPathForFile(file)),
  save: (tabId: string): Promise<boolean> => ipcRenderer.invoke('app:save', tabId),
  saveAs: (tabId: string): Promise<boolean> => ipcRenderer.invoke('app:saveAs', tabId),
  close: (tabId: string): Promise<boolean> => ipcRenderer.invoke('app:close', tabId),
  /** Load the file's current contents, replacing unsaved edits (undoable). */
  reloadFromDisk: (tabId: string): Promise<void> => ipcRenderer.invoke('app:reloadFromDisk', tabId),

  exportRows: (
    tabId: string,
    source: ExportSource,
    format: ExportFormat,
    name: string
  ): Promise<{ rows: number; file: string } | null> => ipcRenderer.invoke('app:export', tabId, source, format, name),
  exportDatabase: (tabId: string): Promise<{ rows: number; file: string } | null> =>
    ipcRenderer.invoke('app:exportDatabase', tabId),
  pickCsv: (): Promise<{ token: string; name: string } | null> => ipcRenderer.invoke('app:pickCsv'),
  previewCsv: (tabId: string, token: string, options: CsvOptions): Promise<CsvPreview> =>
    ipcRenderer.invoke('app:previewCsv', tabId, token, options),
  importCsv: (tabId: string, token: string, options: CsvOptions, target: ImportTarget): Promise<{ rows: number }> =>
    ipcRenderer.invoke('app:importCsv', tabId, token, options, target),

  db: <M extends RendererMethod>(tabId: string, method: M, args: WorkerArgs<M>): Promise<WorkerResult<M>> =>
    ipcRenderer.invoke('db:call', tabId, method, args),

  onMenu(cb: (cmd: MenuCommand) => void): () => void {
    const listener = (_e: unknown, cmd: MenuCommand) => cb(cmd)
    ipcRenderer.on('menu', listener)
    return () => ipcRenderer.off('menu', listener)
  },

  onSessionOpened(cb: (info: SessionInfo) => void): () => void {
    const listener = (_e: unknown, info: SessionInfo) => cb(info)
    ipcRenderer.on('session:opened', listener)
    return () => ipcRenderer.off('session:opened', listener)
  },

  onError(cb: (message: string) => void): () => void {
    const listener = (_e: unknown, message: string) => cb(message)
    ipcRenderer.on('app:error', listener)
    return () => ipcRenderer.off('app:error', listener)
  },

  /** Another program changed the file and it was reloaded. */
  onSessionReloaded(cb: (info: SessionInfo) => void): () => void {
    const listener = (_e: unknown, info: SessionInfo) => cb(info)
    ipcRenderer.on('session:reloaded', listener)
    return () => ipcRenderer.off('session:reloaded', listener)
  },

  /** Another program changed the file while it has unsaved edits. */
  onDiskConflict(cb: (tabId: string) => void): () => void {
    const listener = (_e: unknown, tabId: string) => cb(tabId)
    ipcRenderer.on('session:diskConflict', listener)
    return () => ipcRenderer.off('session:diskConflict', listener)
  },

  onSessionUpdate(cb: (info: SessionInfo) => void): () => void {
    const listener = (_e: unknown, info: SessionInfo) => cb(info)
    ipcRenderer.on('session:update', listener)
    return () => ipcRenderer.off('session:update', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { MenuCommand, RendererMethod, SessionInfo, WorkerArgs, WorkerResult } from '../shared/api'

const api = {
  openDialog: (): Promise<SessionInfo | null> => ipcRenderer.invoke('app:openDialog'),
  openFile: (file: File): Promise<SessionInfo | null> =>
    ipcRenderer.invoke('app:openPath', webUtils.getPathForFile(file)),
  save: (tabId: string): Promise<boolean> => ipcRenderer.invoke('app:save', tabId),
  saveAs: (tabId: string): Promise<boolean> => ipcRenderer.invoke('app:saveAs', tabId),
  close: (tabId: string): Promise<boolean> => ipcRenderer.invoke('app:close', tabId),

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

  onSessionUpdate(cb: (info: SessionInfo) => void): () => void {
    const listener = (_e: unknown, info: SessionInfo) => cb(info)
    ipcRenderer.on('session:update', listener)
    return () => ipcRenderer.off('session:update', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api

import type { ExportFormat, ExportSource, SchemaObject, SessionInfo, StatementResult } from '../../../shared/api'

export interface Tab extends SessionInfo {
  objects: SchemaObject[]
  selected: string | null
  counts: Record<string, number>
  /** Bumped after every change to the data so views reload. */
  version: number
  /** What the main area shows: the selected object, the new-table editor, or the SQL console. */
  mode: 'object' | 'create' | 'console'
  /** SQL console contents, kept while switching views. */
  console: { text: string; results: StatementResult[]; running: boolean }
  /** Times the file was reloaded after another program changed it; views use it to highlight what changed. */
  reloads: number
  /** Another program changed the file while there are unsaved edits. */
  diskConflict: boolean
}

function isTextField(el: Element | null): boolean {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement)?.isContentEditable
}

/** Strip Electron's "Error invoking remote method 'x': Error: " prefix. */
function message(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')
}

class AppState {
  tabs = $state<Tab[]>([])
  activeId = $state<string | null>(null)
  error = $state<string | null>(null)
  /** A short success message, cleared after a few seconds. */
  notice = $state<string | null>(null)
  /** The CSV import wizard is open. */
  importing = $state(false)
  private noticeTimer: ReturnType<typeof setTimeout> | undefined

  active = $derived(this.tabs.find((t) => t.tabId === this.activeId) ?? null)

  constructor() {
    window.api.onSessionUpdate((info) => {
      const tab = this.tabs.find((t) => t.tabId === info.tabId)
      if (tab) Object.assign(tab, info)
    })
    window.api.onSessionOpened((info) => void this.run(() => this.adopt(info)))
    window.api.onSessionReloaded((info) => {
      const tab = this.tabs.find((t) => t.tabId === info.tabId)
      if (!tab) return
      Object.assign(tab, info)
      tab.diskConflict = false
      tab.reloads++
      void this.dataChanged(tab)
    })
    window.api.onDiskConflict((tabId) => {
      const tab = this.tabs.find((t) => t.tabId === tabId)
      if (tab) tab.diskConflict = true
    })
    window.api.onError((msg) => (this.error = msg))
  }

  /** Run an async call, reporting any failure. Pass `clearError` for user-initiated actions. */
  async run<T>(fn: () => Promise<T>, clearError = false): Promise<T | undefined> {
    try {
      if (clearError) this.error = null
      return await fn()
    } catch (e) {
      this.error = message(e)
      return undefined
    }
  }

  private async adopt(info: SessionInfo | null | undefined): Promise<void> {
    if (!info) return
    if (!this.tabs.some((t) => t.tabId === info.tabId)) {
      this.tabs.push({ ...info, objects: [], selected: null, counts: {}, version: 0, reloads: 0, diskConflict: false,
        mode: 'object',
        console: { text: '', results: [], running: false }
      })
      await this.refresh(info.tabId)
    }
    this.activeId = info.tabId
  }

  notify(message: string) {
    this.notice = message
    clearTimeout(this.noticeTimer)
    this.noticeTimer = setTimeout(() => (this.notice = null), 4000)
  }

  exportRows = (source: ExportSource, format: ExportFormat, name: string) => {
    const tab = this.active
    if (!tab) return
    void this.run(async () => {
      const r = await window.api.exportRows(tab.tabId, source, format, name)
      if (r) this.notify(`Exported ${r.rows.toLocaleString()} row${r.rows === 1 ? '' : 's'} to ${r.file}`)
    }, true)
  }

  exportDatabase = () => {
    const tab = this.active
    if (!tab) return
    void this.run(async () => {
      const r = await window.api.exportDatabase(tab.tabId)
      if (r) this.notify(`Exported the database (${r.rows.toLocaleString()} row${r.rows === 1 ? '' : 's'}) to ${r.file}`)
    }, true)
  }

  open = () => this.run(async () => this.adopt(await window.api.openDialog()), true)

  openRecent = (index: number) => this.run(async () => this.adopt(await window.api.openRecent(index)), true)

  openFile = (file: File) => this.run(async () => this.adopt(await window.api.openFile(file)), true)

  save = () => this.activeId && this.run(() => window.api.save(this.activeId!), true)

  saveAs = () => this.activeId && this.run(() => window.api.saveAs(this.activeId!), true)

  close = (tabId = this.activeId) =>
    tabId &&
    this.run(async () => {
      if (!(await window.api.close(tabId))) return
      const i = this.tabs.findIndex((t) => t.tabId === tabId)
      this.tabs.splice(i, 1)
      if (this.activeId === tabId) this.activeId = this.tabs[Math.min(i, this.tabs.length - 1)]?.tabId ?? null
    })

  refresh = (tabId: string) =>
    this.run(async () => {
      const objects = await window.api.db(tabId, 'listObjects', undefined)
      const tab = this.tabs.find((t) => t.tabId === tabId)
      if (tab) tab.objects = objects
    })

  /**
   * Run a change against the active database, then refresh everything that shows data.
   * `onSuccess` runs before the refresh, e.g. to follow a renamed table.
   */
  mutate = async (fn: (tabId: string) => Promise<unknown>, onSuccess?: (tab: Tab) => void): Promise<boolean> => {
    const tab = this.active
    if (!tab) return false
    const ok = await this.run(async () => {
      await fn(tab.tabId)
      onSuccess?.(tab)
      return true
    }, true)
    // Refresh even on failure: a failed call may still have changed history state.
    await this.dataChanged(tab)
    return ok === true
  }

  /** Refresh everything that shows the tab's data. */
  private async dataChanged(tab: Tab) {
    tab.version++
    tab.counts = {}
    await this.refresh(tab.tabId)
    // The selected object may be gone (dropped by another program, or by undo).
    if (tab.selected && !tab.objects.some((o) => o.name === tab.selected)) tab.selected = null
    if (tab.selected) this.loadCount(tab, tab.selected)
  }

  /** Load the file as it is now, replacing unsaved edits; the replacement can be undone. */
  reloadFromDisk = () => {
    const tab = this.active
    if (!tab) return
    tab.diskConflict = false
    void this.run(() => window.api.reloadFromDisk(tab.tabId), true)
  }

  keepMine = () => {
    if (this.active) this.active.diskConflict = false
  }

  undo = () => {
    if (isTextField(document.activeElement)) document.execCommand('undo')
    else if (this.active?.canUndo) void this.mutate((id) => window.api.db(id, 'undo', undefined))
  }

  redo = () => {
    if (isTextField(document.activeElement)) document.execCommand('redo')
    else if (this.active?.canRedo) void this.mutate((id) => window.api.db(id, 'redo', undefined))
  }

  openConsole = () => {
    if (this.active) this.active.mode = 'console'
  }

  newTable = () => {
    const tab = this.active
    if (!tab) return
    tab.mode = 'create'
    tab.selected = null
  }

  select = (name: string) => {
    const tab = this.active
    if (!tab) return
    tab.mode = 'object'
    tab.selected = name
    this.loadCount(tab, name)
  }

  private loadCount(tab: Tab, name: string) {
    const obj = tab.objects.find((o) => o.name === name)
    if (obj && (obj.type === 'table' || obj.type === 'view') && tab.counts[name] === undefined) {
      void this.run(async () => {
        tab.counts[name] = await window.api.db(tab.tabId, 'rowCount', { table: name })
      })
    }
  }
}

export const app = new AppState()

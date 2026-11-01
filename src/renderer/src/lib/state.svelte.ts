import type { SchemaObject, SessionInfo } from '../../../shared/api'

export interface Tab extends SessionInfo {
  objects: SchemaObject[]
  selected: string | null
  counts: Record<string, number>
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

  active = $derived(this.tabs.find((t) => t.tabId === this.activeId) ?? null)

  constructor() {
    window.api.onSessionUpdate((info) => {
      const tab = this.tabs.find((t) => t.tabId === info.tabId)
      if (tab) Object.assign(tab, info)
    })
    window.api.onSessionOpened((info) => void this.run(() => this.adopt(info)))
    window.api.onError((msg) => (this.error = msg))
  }

  private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      this.error = null
      return await fn()
    } catch (e) {
      this.error = message(e)
      return undefined
    }
  }

  private async adopt(info: SessionInfo | null | undefined): Promise<void> {
    if (!info) return
    if (!this.tabs.some((t) => t.tabId === info.tabId)) {
      this.tabs.push({ ...info, objects: [], selected: null, counts: {} })
      await this.refresh(info.tabId)
    }
    this.activeId = info.tabId
  }

  open = () => this.run(async () => this.adopt(await window.api.openDialog()))

  openFile = (file: File) => this.run(async () => this.adopt(await window.api.openFile(file)))

  save = () => this.activeId && this.run(() => window.api.save(this.activeId!))

  saveAs = () => this.activeId && this.run(() => window.api.saveAs(this.activeId!))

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

  select = (name: string) => {
    const tab = this.active
    if (!tab) return
    tab.selected = name
    const obj = tab.objects.find((o) => o.name === name)
    if (obj && (obj.type === 'table' || obj.type === 'view') && tab.counts[name] === undefined) {
      void this.run(async () => {
        tab.counts[name] = await window.api.db(tab.tabId, 'rowCount', { table: name })
      })
    }
  }
}

export const app = new AppState()

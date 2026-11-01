import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { app } from 'electron'

const MAX = 10

function file(): string {
  return join(app.getPath('userData'), 'recent.json')
}

let paths: string[] | null = null
let onChange: () => void = () => {}

export function setRecentListener(fn: () => void): void {
  onChange = fn
}

export function recentPaths(): string[] {
  if (paths === null) {
    try {
      const parsed = JSON.parse(readFileSync(file(), 'utf8'))
      paths = Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : []
    } catch {
      paths = []
    }
  }
  return paths.filter((p) => existsSync(p))
}

/** Display entries for the renderer: names only, no full paths. */
export function recentEntries(): { name: string; folder: string }[] {
  return recentPaths().map((p) => ({ name: basename(p), folder: basename(dirname(p)) }))
}

function persist(next: string[]): void {
  paths = next
  try {
    writeFileSync(file(), JSON.stringify(next))
  } catch {
    // Recent files are a convenience; failing to save them isn't an error worth surfacing.
  }
  onChange()
}

export function addRecent(path: string): void {
  persist([path, ...recentPaths().filter((p) => p !== path)].slice(0, MAX))
  app.addRecentDocument(path)
}

export function clearRecent(): void {
  persist([])
  app.clearRecentDocuments()
}

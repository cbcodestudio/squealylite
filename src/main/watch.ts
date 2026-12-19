import { watch, watchFile, unwatchFile, type FSWatcher, type StatsListener } from 'node:fs'
import { basename, dirname } from 'node:path'

/** Bursts of writes (a script inserting rows, a checkpoint) settle into one check. */
const SETTLE_MS = 250
/** Stat polling for file systems where change events never arrive. */
const POLL_MS = 1000

/**
 * Call `onChange` (at most once per SETTLE_MS) when a database file, or its
 * -wal/-journal companion, may have changed. Callers compare the file's state
 * themselves; this only says when to look. Returns a function that stops watching.
 *
 * The folder is watched rather than the file so a program that saves by writing
 * a temp file and renaming it over the original is still seen. fs.watch is silent
 * on some file systems (network shares, WSL's /mnt drives), so stat polling backs it up.
 */
export function watchDatabase(path: string, onChange: () => void): () => void {
  const names = new Set([basename(path), `${basename(path)}-wal`, `${basename(path)}-journal`])
  const wal = `${path}-wal`
  let timer: ReturnType<typeof setTimeout> | undefined

  const fire = () => {
    timer ??= setTimeout(() => {
      timer = undefined
      onChange()
    }, SETTLE_MS)
  }

  let watcher: FSWatcher | null = null
  try {
    watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
      if (name === null || names.has(name.toString())) fire()
    })
    watcher.on('error', () => {})
  } catch {
    // Polling below still works.
  }

  const poll: StatsListener = (cur, prev) => {
    if (cur.mtimeMs !== prev.mtimeMs || cur.size !== prev.size || cur.ino !== prev.ino) fire()
  }
  watchFile(path, { interval: POLL_MS, persistent: false }, poll)
  watchFile(wal, { interval: POLL_MS, persistent: false }, poll)

  return () => {
    clearTimeout(timer)
    timer = undefined
    watcher?.close()
    unwatchFile(path, poll)
    unwatchFile(wal, poll)
  }
}

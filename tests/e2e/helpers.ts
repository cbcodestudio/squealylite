import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

/** Outside Electron, the electron package exports the path to its binary. */
const electronBinary = createRequire(import.meta.url)('electron') as string

function appEnv(userData: string): Record<string, string> {
  const env = { ...process.env } as Record<string, string>
  // Terminals inside VS Code export this, which makes Electron behave as plain Node.
  delete env.ELECTRON_RUN_AS_NODE
  env.SQLITE_EDITOR_USER_DATA = userData
  return env
}

/** Launch the built app with the given files, isolated from the user's settings. */
export async function launch(...files: string[]): Promise<{ app: ElectronApplication; win: Page; userData: string }> {
  const userData = mkdtempSync(join(tmpdir(), 'sqlite-editor-profile-'))
  const app = await electron.launch({ args: ['out/main/index.js', ...files], env: appEnv(userData) })
  const win = await app.firstWindow()
  win.setDefaultTimeout(5_000)
  return { app, win, userData }
}

/** Start another instance sharing `userData`, as the OS would when a file is double-clicked; resolves when it exits. */
export function launchSecondInstance(userData: string, ...files: string[]): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(electronBinary, ['out/main/index.js', ...files], { env: appEnv(userData) })
    child.on('error', reject)
    child.on('exit', resolve)
  })
}

/** Click a menu item through the real application menu. */
export function clickMenu(app: ElectronApplication, menu: string, item: string): Promise<void> {
  return app.evaluate(
    ({ Menu }, [m, i]) => {
      const top = Menu.getApplicationMenu()!.items.find((x) => x.label === m)!
      top.submenu!.items.find((x) => x.label === i)!.click()
    },
    [menu, item]
  )
}

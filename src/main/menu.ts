import os from 'node:os'
import { app, Menu, type MenuItemConstructorOptions } from 'electron'

export interface MenuActions {
  openFolder(): void
  openRecent(dir: string): void
  clearRecent(): void
  closeFolder(): void
}

export interface MenuState {
  recent: string[]
  hasFolder: boolean
}

const tildify = (dir: string): string => {
  const home = os.homedir()
  return dir === home || dir.startsWith(home + '/') ? '~' + dir.slice(home.length) : dir
}

export function buildMenu({ recent, hasFolder }: MenuState, actions: MenuActions): void {
  const isMac = process.platform === 'darwin'

  const recentItems: MenuItemConstructorOptions[] = recent.length
    ? [
        ...recent.map((dir) => ({ label: tildify(dir), click: () => actions.openRecent(dir) })),
        { type: 'separator' },
        { label: 'Clear Recently Opened', click: () => actions.clearRecent() }
      ]
    : [{ label: 'No Recent Folders', enabled: false }]

  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ label: app.name, role: 'appMenu' } as const] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: () => actions.openFolder() },
        { label: 'Open Recent', submenu: recentItems },
        { type: 'separator' },
        { label: 'Close Folder', enabled: hasFolder, click: () => actions.closeFolder() },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

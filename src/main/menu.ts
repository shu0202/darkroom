import os from 'node:os'
import { app, Menu, type MenuItemConstructorOptions } from 'electron'
import type { HistoryCommand, ZoomCommand } from '../shared/types'

export interface MenuActions {
  openFolder(): void
  openRecent(dir: string): void
  clearRecent(): void
  closeFolder(): void
  zoom(cmd: ZoomCommand): void
  history(cmd: HistoryCommand): void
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
    {
      // Undo / Redo go to the renderer: text fields use the browser's undo, the editor uses its edit history
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => actions.history('undo') },
        { label: 'Redo', accelerator: isMac ? 'Shift+CmdOrCtrl+Z' : 'CmdOrCtrl+Y', click: () => actions.history('redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      // The zoom items zoom the photo in the viewer (or the thumbnails), not the whole page
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => actions.zoom('in') },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true, click: () => actions.zoom('in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => actions.zoom('out') },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => actions.zoom('actual') },
        { label: 'Zoom to Fit', accelerator: 'CmdOrCtrl+9', click: () => actions.zoom('fit') },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

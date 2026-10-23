import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { DarkroomApi, FolderListing, HistoryCommand, ZoomCommand } from '../shared/types'

const api: DarkroomApi = {
  openFolder: () => ipcRenderer.invoke('library:open'),
  listFolder: (path) => ipcRenderer.invoke('library:list', path),
  restoreLastFolder: () => ipcRenderer.invoke('library:restore'),
  getMeta: (path) => ipcRenderer.invoke('photo:meta', path),
  setLabels: (path, labels) => ipcRenderer.invoke('labels:set', path, labels),
  allLabels: () => ipcRenderer.invoke('labels:all'),
  moveFiles: (files, dest) => ipcRenderer.invoke('files:move', files, dest),
  loadEdit: (path) => ipcRenderer.invoke('edits:load', path),
  saveEdit: (path, params) => ipcRenderer.invoke('edits:save', path, params),
  onHistory: (cb) => {
    const listener = (_e: IpcRendererEvent, cmd: HistoryCommand): void => cb(cmd)
    ipcRenderer.on('edit:history', listener)
    return () => ipcRenderer.removeListener('edit:history', listener)
  },
  onFolderOpened: (cb) => {
    const listener = (_e: IpcRendererEvent, listing: FolderListing): void => cb(listing)
    ipcRenderer.on('library:opened', listener)
    return () => ipcRenderer.removeListener('library:opened', listener)
  },
  onFolderClosed: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on('library:closed', listener)
    return () => ipcRenderer.removeListener('library:closed', listener)
  },
  onZoom: (cb) => {
    const listener = (_e: IpcRendererEvent, cmd: ZoomCommand): void => cb(cmd)
    ipcRenderer.on('view:zoom', listener)
    return () => ipcRenderer.removeListener('view:zoom', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)

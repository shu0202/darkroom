import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { DarkroomApi, ExportProgress, FolderListing, HistoryCommand, RenderJob, ZoomCommand } from '../shared/types'

const api: DarkroomApi = {
  openFolder: () => ipcRenderer.invoke('library:open'),
  listFolder: (path) => ipcRenderer.invoke('library:list', path),
  restoreLastFolder: () => ipcRenderer.invoke('library:restore'),
  getMeta: (path) => ipcRenderer.invoke('photo:meta', path),
  locatePhotos: (path, subfolders) => ipcRenderer.invoke('geo:locate', path, subfolders),
  // undefined does not survive IPC as a value, so "back to EXIF" travels as a missing field
  setLocations: (changes) => ipcRenderer.invoke('geo:set', changes.map((c) => (c.location === undefined ? { path: c.path } : c))),
  openTracks: () => ipcRenderer.invoke('geo:openTracks'),
  photoGeo: (path) => ipcRenderer.invoke('geo:photo', path),
  listLocations: () => ipcRenderer.invoke('locations:list'),
  saveLocation: (location) => ipcRenderer.invoke('locations:save', location),
  deleteLocation: (id) => ipcRenderer.invoke('locations:delete', id),
  searchPlaces: (query) => ipcRenderer.invoke('geo:search', query),
  recentPlaces: () => ipcRenderer.invoke('geo:recent'),
  addRecentPlace: (place) => ipcRenderer.invoke('geo:addRecent', place),
  getMapServices: () => ipcRenderer.invoke('geo:services'),
  setMapServices: (services) => ipcRenderer.invoke('geo:setServices', services),
  setLabels: (path, labels) => ipcRenderer.invoke('labels:set', path, labels),
  allLabels: () => ipcRenderer.invoke('labels:all'),
  moveFiles: (files, dest) => ipcRenderer.invoke('files:move', files, dest),
  loadEdit: (path) => ipcRenderer.invoke('edits:load', path),
  saveEdit: (path, params) => ipcRenderer.invoke('edits:save', path, params),
  loadRoll: (dir) => ipcRenderer.invoke('roll:load', dir),
  saveRoll: (dir, roll) => ipcRenderer.invoke('roll:save', dir, roll),
  exportPhoto: (path, options) => ipcRenderer.invoke('export:run', path, options),
  onExportProgress: (cb) => {
    const listener = (_e: IpcRendererEvent, p: ExportProgress): void => cb(p)
    ipcRenderer.on('export:progress', listener)
    return () => ipcRenderer.removeListener('export:progress', listener)
  },
  chooseExportFolder: () => ipcRenderer.invoke('export:chooseFolder'),
  revealExport: (path) => ipcRenderer.invoke('export:reveal', path),
  showFileMenu: (path) => ipcRenderer.invoke('file:menu', path),
  onRenderJob: (cb) => {
    const listener = (_e: IpcRendererEvent, job: RenderJob): void => cb(job)
    ipcRenderer.on('render:job', listener)
    return () => ipcRenderer.removeListener('render:job', listener)
  },
  renderReady: () => ipcRenderer.send('render:ready'),
  renderChunk: (id, chunk) => ipcRenderer.send('render:chunk', id, chunk),
  renderDone: (id, result) => ipcRenderer.send('render:done', id, result),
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
  },
  listPresets: () => ipcRenderer.invoke('presets:list'),
  savePreset: (name, groups, params, group) => ipcRenderer.invoke('presets:save', name, groups, params, group),
  renamePreset: (id, name) => ipcRenderer.invoke('presets:rename', id, name),
  setPresetFavorite: (id, favorite) => ipcRenderer.invoke('presets:favorite', id, favorite),
  setPresetGroup: (id, group) => ipcRenderer.invoke('presets:group', id, group),
  renamePresetGroup: (from, to) => ipcRenderer.invoke('presets:renameGroup', from, to),
  deletePreset: (id) => ipcRenderer.invoke('presets:delete', id),
  importPresets: () => ipcRenderer.invoke('presets:import'),
  revealPresets: () => ipcRenderer.invoke('presets:reveal'),
  applyPreset: (id, paths, amount) => ipcRenderer.invoke('presets:apply', id, paths, amount),
  listLuts: () => ipcRenderer.invoke('luts:list'),
  importLuts: () => ipcRenderer.invoke('luts:import'),
  readLut: (id) => ipcRenderer.invoke('luts:read', id),
  revealLuts: () => ipcRenderer.invoke('luts:reveal'),
  cameraProfiles: (camera) => ipcRenderer.invoke('profiles:list', camera),
  readCameraProfile: (camera, name) => ipcRenderer.invoke('profiles:read', camera, name)
}

contextBridge.exposeInMainWorld('api', api)

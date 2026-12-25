import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from 'electron'
import { allowRoot, assertAllowed } from './access'
import { kindOfFile } from './formats'
import { getEditedFull, getEditedThumb } from './edited'
import { allowExportFolder, exportPhoto, wasExported } from './export'
import { getCentrePatch, getFullSource, getMeta, getPreview, getProxy, getThumb } from './images'
import { locatePhotos, photoGeo, readTracks, setLocations } from './geo'
import { searchPlaces } from './places'
import { addRecentPlace, recentPlaces } from './recentPlaces'
import { deleteLocation, listLocations, saveLocation } from './locations'
import { mapServicesInfo, setMapServices } from './mapServices'
import { allLabels, setLabels } from './labels'
import { listFolder } from './library'
import { buildMenu } from './menu'
import { moveFiles } from './move'
import {
  applyPresetToFiles,
  deletePreset,
  importPresets,
  listPresets,
  presetsDir,
  renamePreset,
  renamePresetGroup,
  savePreset,
  setPresetFavorite,
  setPresetGroup
} from './presets'
import { loadSettings, saveSettings } from './settings'
import { profilesFor, readProfile } from './cameraProfiles'
import { importLuts, listLuts, lutsDir, readLut } from './luts'
import { centrePatch, decodeRaw, encodeLinear, rawBusy, stopRaw } from './raw'
import { registerRenderWorker } from './renderWorker'
import { registerTileProtocol, TILE_SCHEME } from './tiles'
import { loadEdit, saveEdit } from './sidecar'
import { subjectMask } from './subject'
import { loadRoll, saveRoll } from './roll'
import type { FolderListing } from '../shared/types'
import { NOISE_PATCH_EDGE } from '../shared/edits'

const MAX_RECENT = 10

// photo://thumb|preview|proxy|full|raw|patch|subject/?p=<path>; tile://<server>/<z>/<x>/<y>.png (map tiles, see tiles.ts)
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'photo',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  },
  TILE_SCHEME
])

let win: BrowserWindow | null = null
let currentRoot: string | null = null

async function refreshMenu(): Promise<void> {
  const { recent = [] } = await loadSettings()
  buildMenu(
    { recent, hasFolder: currentRoot !== null },
    {
      openFolder: () => void fromMenu(pickFolder),
      openRecent: (dir) => void fromMenu(() => openRecent(dir)),
      clearRecent: () => void clearRecent(),
      closeFolder: () => void closeFolder(),
      zoom: (cmd) => win?.webContents.send('view:zoom', cmd),
      history: (cmd) => win?.webContents.send('edit:history', cmd)
    }
  )
}

/** Runs a menu action and pushes the result to the window, like the renderer had asked for it. */
async function fromMenu(task: () => Promise<FolderListing | null>): Promise<void> {
  if (!win) createWindow()
  const listing = await task()
  if (listing) win?.webContents.send('library:opened', listing)
}

async function openRoot(dir: string): Promise<FolderListing> {
  const root = allowRoot(dir)
  const listing = await listFolder(root)
  const { recent = [] } = await loadSettings()
  await saveSettings({
    lastRoot: root,
    lastFolder: root,
    recent: [root, ...recent.filter((r) => r !== root)].slice(0, MAX_RECENT)
  })
  app.addRecentDocument(root)
  currentRoot = root
  await refreshMenu()
  return listing
}

async function pickFolder(): Promise<FolderListing | null> {
  const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (res.canceled || !res.filePaths[0]) return null
  return openRoot(res.filePaths[0])
}

async function openRecent(dir: string): Promise<FolderListing | null> {
  try {
    return await openRoot(dir)
  } catch {
    const { recent = [] } = await loadSettings()
    await saveSettings({ recent: recent.filter((r) => r !== dir) })
    await refreshMenu()
    const opts: Electron.MessageBoxOptions = {
      type: 'warning',
      message: 'Folder not found',
      detail: `${dir} was moved or deleted. It is removed from the recent list.`
    }
    if (win) await dialog.showMessageBox(win, opts)
    else await dialog.showMessageBox(opts)
    return null
  }
}

async function clearRecent(): Promise<void> {
  await saveSettings({ recent: [] })
  app.clearRecentDocuments()
  await refreshMenu()
}

async function closeFolder(): Promise<void> {
  currentRoot = null
  await saveSettings({ lastRoot: undefined, lastFolder: undefined })
  win?.webContents.send('library:closed')
  await refreshMenu()
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#141414',
    title: 'Darkroom',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true
    }
  })

  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => {
    win = null
    // The hidden render worker is a window too, so 'window-all-closed' never fires on its own
    if (process.platform !== 'darwin') app.quit()
  })

  // Open external links in the default browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function registerPhotoProtocol(): void {
  protocol.handle('photo', async (req) => {
    try {
      const url = new URL(req.url)
      const file = assertAllowed(url.searchParams.get('p'))
      const kind = await kindOfFile(file)
      if (!kind) return new Response('Unsupported file', { status: 415 })

      // Edited photos show their edits; if that render fails, the original is better than nothing
      const edited = (get: () => Promise<string | null>): Promise<string | null> =>
        get().catch((err: unknown) => {
          console.error(`Edited image for ${file} failed:`, err)
          return null
        })

      // The full RAW decode: 16-bit linear pixels for the GPU (editor, render worker)
      if (url.hostname === 'raw') {
        if (kind !== 'raw') return new Response('Not a RAW file', { status: 415 })
        const size = url.searchParams.get('size') === 'full' ? 'full' : 'proxy'
        const num = (k: string): number => Math.min(100, Math.max(-100, Number(url.searchParams.get(k)) || 0))
        const body = encodeLinear(await decodeRaw(file, size, { temperature: num('temp'), tint: num('tint') }))
        return new Response(new Uint8Array(body.buffer, body.byteOffset, body.byteLength), {
          headers: { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*' }
        })
      }

      // A full-size square from the middle (Auto noise reduction): RAW as a linear decode, else PNG
      if (url.hostname === 'patch') {
        const body =
          kind === 'raw' ? encodeLinear(centrePatch(await decodeRaw(file, 'full'), NOISE_PATCH_EDGE)) : await getCentrePatch(file, NOISE_PATCH_EDGE)
        return new Response(new Uint8Array(body.buffer, body.byteOffset, body.byteLength), {
          headers: { 'Content-Type': kind === 'raw' ? 'application/octet-stream' : 'image/png', 'Access-Control-Allow-Origin': '*' }
        })
      }

      // The subject mask, a grey PNG; the first time, this finds the subject
      if (url.hostname === 'subject') {
        const body = await subjectMask(file, kind)
        return new Response(new Uint8Array(body.buffer as ArrayBuffer, body.byteOffset, body.byteLength), {
          headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' }
        })
      }

      let target: string | null
      const original = url.searchParams.get('orig') === '1'
      if (url.hostname === 'thumb')
        target = (original ? null : await edited(() => getEditedThumb(file, kind))) ?? (await getThumb(file, kind))
      else if (url.hostname === 'preview')
        target = (await edited(() => getEditedFull(file, kind))) ?? (await getPreview(file, kind)) ?? file
      else if (url.hostname === 'proxy') target = await getProxy(file, kind)
      else if (url.hostname === 'full') target = await getFullSource(file, kind)
      else return new Response('Not found', { status: 404 })

      const res = await net.fetch(pathToFileURL(target).toString())
      if (url.hostname !== 'proxy' && url.hostname !== 'full') return res
      // WebGL may only upload pixels from another origin when that origin allows it
      const headers = new Headers(res.headers)
      headers.set('Access-Control-Allow-Origin', '*')
      return new Response(res.body, { status: res.status, headers })
    } catch (err) {
      return new Response(String(err), { status: 500 })
    }
  })
}

function registerIpc(): void {
  ipcMain.handle('library:open', () => pickFolder())

  ipcMain.handle('library:list', async (_e, dir: unknown) => {
    const listing = await listFolder(dir)
    await saveSettings({ lastFolder: listing.path })
    return listing
  })

  ipcMain.handle('library:restore', async () => {
    const { lastRoot, lastFolder } = await loadSettings()
    if (!lastRoot) return null
    allowRoot(lastRoot)
    for (const dir of [lastFolder, lastRoot]) {
      if (!dir) continue
      try {
        const listing = await listFolder(dir)
        currentRoot = listing.root
        await refreshMenu()
        return listing
      } catch {
        // folder moved or deleted; try the next one
      }
    }
    return null
  })

  ipcMain.handle('photo:meta', async (_e, file: unknown) => {
    const abs = assertAllowed(file)
    const kind = await kindOfFile(abs)
    return kind ? getMeta(abs, kind) : null
  })

  ipcMain.handle('geo:locate', (_e, dir: unknown, subfolders: unknown) => locatePhotos(dir, subfolders))
  ipcMain.handle('geo:set', (_e, changes: unknown) => setLocations(changes))
  ipcMain.handle('geo:search', (_e, query: unknown) => searchPlaces(query))
  ipcMain.handle('geo:recent', () => recentPlaces())
  ipcMain.handle('geo:addRecent', (_e, place: unknown) => addRecentPlace(place))
  ipcMain.handle('geo:photo', (_e, file: unknown) => photoGeo(file))
  ipcMain.handle('locations:list', () => listLocations())
  ipcMain.handle('locations:save', (_e, location: unknown) => saveLocation(location))
  ipcMain.handle('locations:delete', (_e, id: unknown) => deleteLocation(id))
  ipcMain.handle('geo:openTracks', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Load Tracklog',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'GPS tracklogs', extensions: ['gpx'] }]
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return res.canceled || !res.filePaths.length ? null : readTracks(res.filePaths)
  })
  ipcMain.handle('geo:services', () => mapServicesInfo())
  ipcMain.handle('geo:setServices', (_e, services: unknown) => setMapServices(services))
  ipcMain.handle('labels:set', (_e, dir: unknown, labels: unknown) => setLabels(assertAllowed(dir), labels))
  ipcMain.handle('labels:all', () => allLabels())
  ipcMain.handle('files:move', (_e, files: unknown, dest: unknown) => moveFiles(files, dest))
  ipcMain.handle('edits:load', (_e, file: unknown) => loadEdit(file))
  ipcMain.handle('edits:save', (_e, file: unknown, params: unknown) => saveEdit(file, params))
  ipcMain.handle('roll:load', (_e, dir: unknown) => loadRoll(dir))
  ipcMain.handle('roll:save', (_e, dir: unknown, roll: unknown) => saveRoll(dir, roll))
  ipcMain.handle('export:run', (e, file: unknown, options: unknown) =>
    exportPhoto(file, options, (progress) => {
      if (!e.sender.isDestroyed()) e.sender.send('export:progress', { path: file, progress })
    })
  )
  ipcMain.handle('export:chooseFolder', async () => {
    const opts: Electron.OpenDialogOptions = { title: 'Export to', properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return res.canceled || !res.filePaths[0] ? null : allowExportFolder(res.filePaths[0])
  })
  ipcMain.handle('export:reveal', (_e, file: unknown) => {
    if (wasExported(file)) shell.showItemInFolder(file)
  })
  ipcMain.handle('file:menu', (e, file: unknown) => {
    const abs = assertAllowed(file)
    const reveal = process.platform === 'darwin' ? 'Show in Finder' : process.platform === 'win32' ? 'Show in Explorer' : 'Show in Folder'
    Menu.buildFromTemplate([{ label: reveal, click: () => shell.showItemInFolder(abs) }]).popup({
      window: BrowserWindow.fromWebContents(e.sender) ?? undefined
    })
  })
  ipcMain.handle('presets:list', () => listPresets())
  ipcMain.handle('presets:save', (_e, name: unknown, groups: unknown, params: unknown, group: unknown) => savePreset(name, groups, params, group))
  ipcMain.handle('presets:rename', (_e, id: unknown, name: unknown) => renamePreset(id, name))
  ipcMain.handle('presets:favorite', (_e, id: unknown, favorite: unknown) => setPresetFavorite(id, favorite))
  ipcMain.handle('presets:group', (_e, id: unknown, group: unknown) => setPresetGroup(id, group))
  ipcMain.handle('presets:renameGroup', (_e, from: unknown, to: unknown) => renamePresetGroup(from, to))
  ipcMain.handle('presets:delete', (_e, id: unknown) => deletePreset(id))
  ipcMain.handle('presets:apply', (_e, id: unknown, files: unknown, amount: unknown) => applyPresetToFiles(id, files, amount))
  ipcMain.handle('presets:import', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Import Presets',
      message: 'Choose preset files or folders: Darkroom (.json), Lightroom and Camera Raw (.xmp, .lrtemplate)',
      // macOS can pick files and folders in one dialog; Windows picks files
      properties: process.platform === 'darwin' ? ['openFile', 'openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
      filters: [{ name: 'Presets', extensions: ['json', 'xmp', 'lrtemplate'] }]
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return res.canceled || !res.filePaths.length ? null : importPresets(res.filePaths)
  })
  ipcMain.handle('presets:reveal', async () => {
    await fs.mkdir(presetsDir(), { recursive: true })
    await shell.openPath(presetsDir())
  })
  ipcMain.handle('profiles:list', async (_e, camera: unknown) =>
    typeof camera === 'string' && camera ? (await profilesFor(camera)).map((p) => p.info) : []
  )
  ipcMain.handle('profiles:read', (_e, camera: unknown, name: unknown) => readProfile(camera, name))
  ipcMain.handle('luts:list', () => listLuts())
  ipcMain.handle('luts:read', (_e, id: unknown) => readLut(id))
  ipcMain.handle('luts:import', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Import LUTs',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '3D LUTs', extensions: ['cube'] }]
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return res.canceled || !res.filePaths.length ? null : importLuts(res.filePaths)
  })
  ipcMain.handle('luts:reveal', async () => {
    await fs.mkdir(lutsDir(), { recursive: true })
    await shell.openPath(lutsDir())
  })
}

app.whenReady().then(() => {
  registerPhotoProtocol()
  registerTileProtocol()
  registerIpc()
  registerRenderWorker()
  void refreshMenu()
  createWindow()

  app.on('activate', () => {
    // Not getAllWindows(): the hidden render worker would count
    if (!win) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Quit only after a running RAW decode has finished (LibRaw aborts the process if it is cut off).
// Its full-size decode of an X-Trans file can take about 10 s; after the time limit the app quits anyway.
const QUIT_WAIT_MS = 12_000
let quitReady = false
app.on('before-quit', (e) => {
  if (quitReady || !rawBusy()) return
  e.preventDefault()
  quitReady = true
  void stopRaw(QUIT_WAIT_MS).finally(() => app.quit())
})

// A kill signal (Activity Monitor, a terminal) quits the same way, not immediately
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => app.quit())

import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { parse as parseExif } from 'exifr'
import type { GeoPhoto, MediaEntry } from '../shared/types'
import { assertAllowed } from './access'
import { listFolder } from './library'
import { setLocation } from './sidecar'

// GPS locations for the Map view. Reading EXIF is fast, but a folder of thousands of RAW files
// still takes seconds, so each result is kept in `gps-index.json` in the user-data folder, keyed by
// path and checked against the file's size and time. Only new or changed files are read again.

interface IndexEntry {
  size: number
  mtimeMs: number
  lat?: number
  lon?: number
  takenAt?: string
}

const INDEX_VERSION = 1
const READ_AT_ONCE = 8
const SAVE_DELAY_MS = 2000

const indexFile = (): string => path.join(app.getPath('userData'), 'gps-index.json')

let index: Map<string, IndexEntry> | null = null
let saveTimer: NodeJS.Timeout | null = null

async function loadIndex(): Promise<Map<string, IndexEntry>> {
  if (index) return index
  try {
    const data = JSON.parse(await fs.readFile(indexFile(), 'utf8')) as { v?: number; files?: Record<string, IndexEntry> }
    index = new Map(data.v === INDEX_VERSION && data.files ? Object.entries(data.files) : [])
  } catch {
    index = new Map()
  }
  return index
}

function saveIndexSoon(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    if (!index) return
    const tmp = `${indexFile()}.tmp`
    const body = JSON.stringify({ v: INDEX_VERSION, files: Object.fromEntries(index) })
    // Atomic write, like the sidecars: a crash never leaves half a file
    void fs
      .writeFile(tmp, body)
      .then(() => fs.rename(tmp, indexFile()))
      .catch((err: unknown) => console.error('GPS index not saved:', err))
  }, SAVE_DELAY_MS)
}

const validCoord = (lat: unknown, lon: unknown): boolean =>
  typeof lat === 'number' &&
  typeof lon === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  Math.abs(lat) <= 90 &&
  Math.abs(lon) <= 180 &&
  // Cameras without a GPS fix often write 0, 0
  !(lat === 0 && lon === 0)

async function readGps(file: string): Promise<Pick<IndexEntry, 'lat' | 'lon' | 'takenAt'>> {
  try {
    const e = (await parseExif(file, {
      tiff: true,
      exif: { pick: ['DateTimeOriginal'] },
      gps: true,
      xmp: false,
      icc: false,
      ifd1: false,
      interop: false,
      makerNote: false,
      userComment: false
    })) as { latitude?: number; longitude?: number; DateTimeOriginal?: unknown } | undefined
    if (!e) return {}
    const out: Pick<IndexEntry, 'lat' | 'lon' | 'takenAt'> = {}
    if (validCoord(e.latitude, e.longitude)) {
      out.lat = e.latitude
      out.lon = e.longitude
    }
    if (e.DateTimeOriginal instanceof Date && !Number.isNaN(e.DateTimeOriginal.getTime()))
      out.takenAt = e.DateTimeOriginal.toISOString()
    return out
  } catch {
    // A container exifr cannot read (for example some CR3 files): no location
    return {}
  }
}

async function locate(f: MediaEntry, idx: Map<string, IndexEntry>): Promise<GeoPhoto> {
  let entry = idx.get(f.path)
  if (!entry || entry.size !== f.size || entry.mtimeMs !== f.mtimeMs) {
    entry = { size: f.size, mtimeMs: f.mtimeMs, ...(await readGps(f.path)) }
    idx.set(f.path, entry)
    saveIndexSoon()
  }
  const exif = entry.lat !== undefined && entry.lon !== undefined ? { lat: entry.lat, lon: entry.lon } : undefined
  // A location from the Map view (sidecar) wins; null hides the EXIF location
  const shown = f.location === undefined ? exif : (f.location ?? undefined)
  return { file: f, lat: shown?.lat, lon: shown?.lon, exif, takenAt: entry.takenAt }
}

/** Saves Map view locations in the photos' sidecars. */
export async function setLocations(changes: unknown): Promise<void> {
  if (!Array.isArray(changes)) throw new Error('Invalid location list')
  for (const c of changes as { path?: unknown; location?: unknown }[]) {
    await setLocation(c?.path, c && 'location' in c ? c.location : undefined)
  }
}

/** Every photo in a folder (and its subfolders, if asked), with its GPS location when it has one. */
export async function locatePhotos(dir: unknown, subfolders: unknown): Promise<GeoPhoto[]> {
  const start = assertAllowed(dir)
  const idx = await loadIndex()

  const files: MediaEntry[] = []
  const queue = [start]
  while (queue.length) {
    const listing = await listFolder(queue.shift()).catch(() => null)
    if (!listing) continue
    files.push(...listing.files)
    if (subfolders === true) queue.push(...listing.folders.map((f) => f.path))
  }

  // A few reads at a time: enough to hide the disk's latency, not so many that the app stalls
  const out: GeoPhoto[] = new Array(files.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < files.length) {
      const i = next++
      out[i] = await locate(files[i], idx)
    }
  }
  await Promise.all(Array.from({ length: READ_AT_ONCE }, worker))
  return out
}

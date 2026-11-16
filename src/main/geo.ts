import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { parse as parseExif } from 'exifr'
import type { GeoPhoto, MediaEntry, PhotoGeo, TrackFile } from '../shared/types'
import { assertAllowed } from './access'
import { listFolder } from './library'
import { readRawMeta, type RawMeta } from './rawMeta'
import { readSidecar, setLocation, sidecarPath } from './sidecar'
import type { GeoLocation } from '../shared/edits'

// GPS locations for the Map view. Reading EXIF is fast, but a folder of thousands of RAW files
// still takes seconds, so each result is kept in `gps-index.json` in the user-data folder, keyed by
// path and checked against the file's size and time. Only new or changed files are read again.

interface IndexEntry {
  size: number
  mtimeMs: number
  lat?: number
  lon?: number
  takenAt?: string
  /** DateTimeOriginal as the camera's clock showed it, "YYYY-MM-DDTHH:mm:ss" with no time zone */
  wallTime?: string
  /** OffsetTimeOriginal (EXIF 2.31) in minutes east of UTC, when the camera wrote it */
  tzOffset?: number
}

// 2: wallTime and tzOffset, for matching photos to GPX tracklogs; 3: RAF and CR3 read too
const INDEX_VERSION = 3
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

type Read = Pick<IndexEntry, 'lat' | 'lon' | 'takenAt' | 'wallTime' | 'tzOffset'>

const pad = (n: number): string => String(n).padStart(2, '0')

/** "+01:00" / "-05:30" → minutes east of UTC */
function parseOffset(raw: unknown): number | undefined {
  const m = typeof raw === 'string' ? /^([+-])(\d{2}):?(\d{2})$/.exec(raw.trim()) : null
  if (!m) return undefined
  const minutes = Number(m[2]) * 60 + Number(m[3])
  return minutes > 14 * 60 ? undefined : m[1] === '-' ? -minutes : minutes
}

async function readGps(file: string): Promise<Read> {
  try {
    const e = (await parseExif(file, {
      tiff: true,
      exif: { pick: ['DateTimeOriginal', 'OffsetTimeOriginal'] },
      gps: true,
      xmp: false,
      icc: false,
      ifd1: false,
      interop: false,
      makerNote: false,
      userComment: false
    })) as { latitude?: number; longitude?: number; DateTimeOriginal?: unknown; OffsetTimeOriginal?: unknown } | undefined
    if (!e) return {}
    const out: Read = {}
    if (validCoord(e.latitude, e.longitude)) {
      out.lat = e.latitude
      out.lon = e.longitude
    }
    const d = e.DateTimeOriginal
    if (d instanceof Date && !Number.isNaN(d.getTime())) {
      out.takenAt = d.toISOString()
      // exifr reads the zone-less EXIF time as this computer's local time, so the local fields
      // give back what the camera's clock showed
      out.wallTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    }
    const tz = parseOffset(e.OffsetTimeOriginal)
    if (tz !== undefined) out.tzOffset = tz
    return out
  } catch {
    // exifr cannot read Fujifilm RAF and Canon CR3; rawMeta.ts reads their EXIF where it is
    return fromRaw(await readRawMeta(file).catch(() => null))
  }
}

function fromRaw(m: RawMeta | null): Read {
  if (!m) return {}
  const out: Read = {}
  if (validCoord(m.lat, m.lon)) {
    out.lat = m.lat
    out.lon = m.lon
  }
  const d = m.dateTimeOriginal && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(m.dateTimeOriginal)
  if (d) {
    out.wallTime = `${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}:${d[6]}`
    // Read as this computer's local time, like exifr does for other files
    out.takenAt = new Date(+d[1], +d[2] - 1, +d[3], +d[4], +d[5], +d[6]).toISOString()
  }
  const tz = parseOffset(m.offsetTimeOriginal)
  if (tz !== undefined) out.tzOffset = tz
  return out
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
  return {
    file: f,
    lat: shown?.lat,
    lon: shown?.lon,
    exif,
    takenAt: entry.takenAt,
    wallTime: entry.wallTime,
    tzOffset: entry.tzOffset
  }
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

/** A GPX file larger than this is not a tracklog of one trip */
const MAX_TRACK_BYTES = 50 * 1024 * 1024

/**
 * The text of GPX files picked in the Load Tracklog dialog (only those paths: the dialog is the
 * user's choice, like an opened folder). The page parses them.
 */
export async function readTracks(paths: string[]): Promise<{ files: TrackFile[]; skipped: string[] }> {
  const files: TrackFile[] = []
  const skipped: string[] = []
  for (const p of paths) {
    try {
      const { size } = await fs.stat(p)
      if (size > MAX_TRACK_BYTES) throw new Error('too large')
      files.push({ name: path.basename(p), text: await fs.readFile(p, 'utf8') })
    } catch {
      skipped.push(path.basename(p))
    }
  }
  return { files, skipped }
}

/** Where a photo was taken, as the Map view shows it: the sidecar's location, else EXIF GPS */
export async function photoLocation(file: string): Promise<GeoLocation | null> {
  const side = await readSidecar(sidecarPath(file)).catch(() => null)
  if (side && side.location !== undefined) return side.location
  const r = await readGps(file)
  return r.lat !== undefined && r.lon !== undefined ? { lat: r.lat, lon: r.lon } : null
}

/** A photo's location for the Viewer: where it shows, and where that comes from */
export async function photoGeo(raw: unknown): Promise<PhotoGeo> {
  const file = assertAllowed(raw)
  const side = await readSidecar(sidecarPath(file)).catch(() => null)
  const r = await readGps(file)
  const exif = r.lat !== undefined && r.lon !== undefined ? { lat: r.lat, lon: r.lon } : null
  if (side && side.location !== undefined) return { location: side.location, source: side.location ? 'manual' : null, exif }
  return { location: exif, source: exif ? 'exif' : null, exif }
}

import fs from 'node:fs/promises'
import { parse as parseExif } from 'exifr'

// Capture time and GPS from the two RAW containers exifr cannot read: Fujifilm RAF and Canon CR3.
// Both keep ordinary TIFF / EXIF data in a known place, so only that part of the file is read:
// - RAF: a header points at the camera's full JPEG, whose EXIF has everything (exifr reads it)
// - CR3 (ISO base media): Canon's `uuid` box in `moov` holds CMT2 (the EXIF IFD) and CMT4 (the GPS
//   IFD) as small TIFF files; a tiny IFD reader takes the few tags needed

export interface RawMeta {
  /** "YYYY:MM:DD HH:MM:SS" as the camera wrote it */
  dateTimeOriginal?: string
  /** "+01:00" */
  offsetTimeOriginal?: string
  lat?: number
  lon?: number
}

/** Reads `length` bytes at `position` (fewer at the end of the file) */
async function readAt(h: fs.FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length)
  const { bytesRead } = await h.read(buf, 0, length, position)
  return buf.subarray(0, bytesRead)
}

const pad = (n: number): string => String(n).padStart(2, '0')

// --- Fujifilm RAF ---

const RAF_MAGIC = 'FUJIFILMCCD-RAW'
/** A RAF's JPEG is a few MB; more than this is not a JPEG preview */
const MAX_RAF_JPEG = 64 * 1024 * 1024

async function readRaf(h: fs.FileHandle): Promise<RawMeta | null> {
  const head = await readAt(h, 0, 92)
  if (head.length < 92 || head.toString('latin1', 0, RAF_MAGIC.length) !== RAF_MAGIC) return null
  const offset = head.readUInt32BE(84)
  const length = head.readUInt32BE(88)
  if (!offset || !length || length > MAX_RAF_JPEG) return null
  const jpeg = await readAt(h, offset, length)
  const e = (await parseExif(jpeg, {
    tiff: true,
    exif: { pick: ['DateTimeOriginal', 'OffsetTimeOriginal'] },
    gps: true,
    xmp: false,
    icc: false,
    ifd1: false,
    interop: false,
    makerNote: false,
    userComment: false
  }).catch(() => null)) as { latitude?: number; longitude?: number; DateTimeOriginal?: unknown; OffsetTimeOriginal?: unknown } | null
  if (!e) return {}
  const out: RawMeta = { lat: e.latitude, lon: e.longitude }
  const d = e.DateTimeOriginal
  // exifr reads the zone-less EXIF time as local time; the local fields give back the camera's text
  if (d instanceof Date && !Number.isNaN(d.getTime()))
    out.dateTimeOriginal = `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  if (typeof e.OffsetTimeOriginal === 'string') out.offsetTimeOriginal = e.OffsetTimeOriginal
  return out
}

// --- TIFF IFD (CR3's CMT boxes) ---

interface Entry {
  type: number
  count: number
  /** Where the value starts, in the buffer */
  at: number
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }

/** The entries of the first IFD of a TIFF stream; null when it is not TIFF */
function firstIfd(buf: Buffer): { le: boolean; entries: Map<number, Entry> } | null {
  if (buf.length < 8) return null
  const order = buf.toString('latin1', 0, 2)
  if (order !== 'II' && order !== 'MM') return null
  const le = order === 'II'
  const u16 = (o: number): number => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o))
  const u32 = (o: number): number => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o))
  const start = u32(4)
  if (start + 2 > buf.length) return null
  const n = u16(start)
  const entries = new Map<number, Entry>()
  for (let i = 0; i < n; i++) {
    const e = start + 2 + i * 12
    if (e + 12 > buf.length) break
    const type = u16(e + 2)
    const count = u32(e + 4)
    const size = (TYPE_SIZE[type] ?? 1) * count
    const at = size <= 4 ? e + 8 : u32(e + 8)
    if (at + size <= buf.length) entries.set(u16(e), { type, count, at })
  }
  return { le, entries }
}

function ascii(buf: Buffer, e: Entry | undefined): string | undefined {
  if (!e || e.type !== 2) return undefined
  return buf.toString('latin1', e.at, e.at + e.count).replace(/\0.*$/s, '').trim() || undefined
}

function rationals(buf: Buffer, le: boolean, e: Entry | undefined): number[] | undefined {
  if (!e || (e.type !== 5 && e.type !== 10)) return undefined
  const out: number[] = []
  for (let i = 0; i < e.count; i++) {
    const o = e.at + i * 8
    const num = le ? buf.readUInt32LE(o) : buf.readUInt32BE(o)
    const den = le ? buf.readUInt32LE(o + 4) : buf.readUInt32BE(o + 4)
    out.push(den ? num / den : NaN)
  }
  return out
}

/** Degrees from GPS degrees / minutes / seconds and a reference ("S" and "W" are negative) */
function degrees(dms: number[] | undefined, ref: string | undefined): number | undefined {
  if (!dms || dms.length < 3 || dms.some((v) => !Number.isFinite(v))) return undefined
  const v = dms[0] + dms[1] / 60 + dms[2] / 3600
  return ref === 'S' || ref === 'W' ? -v : v
}

/** Latitude and longitude from a GPS IFD that is the first IFD of `buf` (CMT4, or for tests) */
export function gpsFromTiff(buf: Buffer): { lat?: number; lon?: number } {
  const ifd = firstIfd(buf)
  if (!ifd) return {}
  const { le, entries } = ifd
  return {
    lat: degrees(rationals(buf, le, entries.get(2)), ascii(buf, entries.get(1))),
    lon: degrees(rationals(buf, le, entries.get(4)), ascii(buf, entries.get(3)))
  }
}

// --- Canon CR3 ---

const CANON_UUID = '85c0b687820f11e08111f4ce462b6a48'
/** moov is at the start of a CR3 and holds only metadata; more than this is not a CR3 moov */
const MAX_MOOV = 16 * 1024 * 1024

interface Box {
  type: string
  /** Where the box's content starts and ends */
  start: number
  end: number
}

/** The boxes in `buf` between `from` and `to` */
function boxes(buf: Buffer, from: number, to: number): Box[] {
  const out: Box[] = []
  let o = from
  while (o + 8 <= to) {
    let size = buf.readUInt32BE(o)
    const type = buf.toString('latin1', o + 4, o + 8)
    let header = 8
    if (size === 1 && o + 16 <= to) {
      size = Number(buf.readBigUInt64BE(o + 8))
      header = 16
    } else if (size === 0) size = to - o
    if (size < header || o + size > to) break
    out.push({ type, start: o + header, end: o + size })
    o += size
  }
  return out
}

async function readCr3(h: fs.FileHandle): Promise<RawMeta | null> {
  // Top-level boxes: ftyp (brand "crx "), then moov
  let pos = 0
  let moov: Buffer | null = null
  for (let i = 0; i < 8 && !moov; i++) {
    const head = await readAt(h, pos, 16)
    if (head.length < 8) return null
    let size = head.readUInt32BE(0)
    const type = head.toString('latin1', 4, 8)
    if (size === 1 && head.length >= 16) size = Number(head.readBigUInt64BE(8))
    if (i === 0 && (type !== 'ftyp' || head.toString('latin1', 8, 12) !== 'crx ')) return null
    if (size < 8) return null
    if (type === 'moov') {
      if (size > MAX_MOOV) return null
      moov = await readAt(h, pos, size)
    }
    pos += size
  }
  if (!moov) return null

  const top = boxes(moov, 0, moov.length).find((b) => b.type === 'moov')
  if (!top) return null
  const canon = boxes(moov, top.start, top.end).find(
    (b) => b.type === 'uuid' && moov!.toString('hex', b.start, b.start + 16) === CANON_UUID
  )
  if (!canon) return {}
  const parts = new Map(boxes(moov, canon.start + 16, canon.end).map((b) => [b.type, moov!.subarray(b.start, b.end)]))

  const out: RawMeta = {}
  const exif = parts.get('CMT2')
  const ifd = exif ? firstIfd(exif) : null
  if (exif && ifd) {
    out.dateTimeOriginal = ascii(exif, ifd.entries.get(0x9003))
    out.offsetTimeOriginal = ascii(exif, ifd.entries.get(0x9011))
  }
  const gps = parts.get('CMT4')
  if (gps) Object.assign(out, gpsFromTiff(gps))
  return out
}

/**
 * Capture time and GPS of a RAF or CR3 file; null when the file is neither (or not one exifr
 * cannot already read).
 */
export async function readRawMeta(file: string): Promise<RawMeta | null> {
  const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase()
  if (ext !== 'raf' && ext !== 'cr3') return null
  const h = await fs.open(file, 'r')
  try {
    return ext === 'raf' ? await readRaf(h) : await readCr3(h)
  } finally {
    await h.close()
  }
}

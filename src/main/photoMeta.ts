import { parse as parseExif } from 'exifr'
import type { Exif } from 'sharp'

// Camera data (EXIF) for exports: read from the original, written into the JPEG (by sharp) or the
// TIFF (by addTiffMeta, because libvips does not write EXIF into TIFF files).
// Location (GPS) only when the export asks for it (see export.ts: never inside a private saved location).

export interface PhotoMetaOut {
  make?: string
  model?: string
  lensMake?: string
  lensModel?: string
  artist?: string
  copyright?: string
  /** 'YYYY:MM:DD HH:MM:SS', as written by the camera */
  dateTimeOriginal?: string
  /** Seconds */
  exposureTime?: number
  fNumber?: number
  iso?: number
  /** mm */
  focalLength?: number
  /** Stops */
  exposureBias?: number
  /** Degrees; written as the GPS directory */
  gps?: { lat: number; lon: number }
}

/** Degrees as GPS degrees / minutes / seconds (seconds to 1/1000) */
function dms(v: number): [[number, number], [number, number], [number, number]] {
  const a = Math.abs(v)
  const d = Math.floor(a)
  const m = Math.floor((a - d) * 60)
  const s = Math.round(((a - d) * 60 - m) * 60 * 1000)
  return [
    [d, 1],
    [m, 1],
    [s, 1000]
  ]
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > -1e6 ? v : undefined)

/** Camera data of the original photo; empty when it has none or cannot be read. */
export async function readPhotoMeta(file: string): Promise<PhotoMetaOut> {
  try {
    // reviveValues: false keeps the dates as the camera wrote them, with no time-zone change
    const e = (await parseExif(file, { tiff: true, exif: true, gps: false, xmp: false, icc: false, reviveValues: false })) as Record<string, unknown> | undefined
    if (!e) return {}
    const iso = num(e.ISO) ?? (Array.isArray(e.ISO) ? num(e.ISO[0]) : undefined)
    return {
      make: str(e.Make),
      model: str(e.Model),
      lensMake: str(e.LensMake),
      lensModel: str(e.LensModel) ?? str(e.Lens),
      artist: str(e.Artist),
      copyright: str(e.Copyright),
      dateTimeOriginal: str(e.DateTimeOriginal) ?? str(e.DateTime),
      exposureTime: num(e.ExposureTime),
      fNumber: num(e.FNumber),
      iso: iso !== undefined ? Math.round(iso) : undefined,
      focalLength: num(e.FocalLength),
      exposureBias: num(e.ExposureCompensation) ?? num(e.ExposureBiasValue)
    }
  } catch {
    return {}
  }
}

/** A number as a fraction: shutter speeds as 1/n, other values to a fixed precision */
function rational(v: number, kind: 'time' | 'tenth' | 'third'): [number, number] {
  if (kind === 'time') return v > 0 && v < 1 ? [1, Math.round(1 / v)] : [Math.round(v * 10), 10]
  if (kind === 'third') return [Math.round(v * 3), 3]
  return [Math.round(v * 10), 10]
}

/** sharp's EXIF object for a JPEG export */
export function sharpExif(m: PhotoMetaOut, software: string): Exif {
  const r = (v: number, kind: 'time' | 'tenth' | 'third'): string => rational(v, kind).join('/')
  const ifd0: Record<string, string> = { Software: software }
  const exif: Record<string, string> = {}
  if (m.make) ifd0.Make = m.make
  if (m.model) ifd0.Model = m.model
  if (m.artist) ifd0.Artist = m.artist
  if (m.copyright) ifd0.Copyright = m.copyright
  if (m.dateTimeOriginal) exif.DateTimeOriginal = m.dateTimeOriginal
  if (m.exposureTime !== undefined) exif.ExposureTime = r(m.exposureTime, 'time')
  if (m.fNumber !== undefined) exif.FNumber = r(m.fNumber, 'tenth')
  if (m.iso !== undefined) exif.ISOSpeedRatings = String(m.iso)
  if (m.focalLength !== undefined) exif.FocalLength = r(m.focalLength, 'tenth')
  if (m.exposureBias !== undefined) exif.ExposureBiasValue = r(m.exposureBias, 'third')
  if (m.lensMake) exif.LensMake = m.lensMake
  if (m.lensModel) exif.LensModel = m.lensModel
  if (!m.gps) return { IFD0: ifd0, IFD2: exif }
  const g = (v: number): string => dms(v).map((x) => x.join('/')).join(' ')
  return {
    IFD0: ifd0,
    IFD2: exif,
    IFD3: {
      GPSVersionID: '2 3 0 0',
      GPSLatitudeRef: m.gps.lat >= 0 ? 'N' : 'S',
      GPSLatitude: g(m.gps.lat),
      GPSLongitudeRef: m.gps.lon >= 0 ? 'E' : 'W',
      GPSLongitude: g(m.gps.lon)
    }
  }
}

// TIFF field types
const ASCII = 2
const SHORT = 3
const LONG = 4
const RATIONAL = 5
const SRATIONAL = 10

interface Field {
  tag: number
  type: number
  count: number
  /** Value bytes, in the file's byte order */
  data: Buffer
}

/**
 * Adds camera data to a TIFF written by sharp: a new main directory (IFD0) with the old entries
 * plus the new tags, and an EXIF directory, both appended at the end of the file. The pixel data
 * and every old value stay where they are; only the header points to the new IFD0.
 */
export function addTiffMeta(tiff: Buffer, m: PhotoMetaOut, software: string): Buffer {
  const le = tiff.toString('latin1', 0, 2) === 'II'
  const u16 = (o: number): number => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o))
  const u32 = (o: number): number => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o))
  // Classic TIFF only (magic 42); BigTIFF (43) is only used above 4 GB and is left as it is
  if (u16(2) !== 42) return tiff

  const short = (v: number): Buffer => {
    const b = Buffer.alloc(2)
    if (le) b.writeUInt16LE(v)
    else b.writeUInt16BE(v)
    return b
  }
  const long = (v: number): Buffer => {
    const b = Buffer.alloc(4)
    if (le) b.writeUInt32LE(v)
    else b.writeUInt32BE(v)
    return b
  }
  const rat = ([n, d]: [number, number], signed: boolean): Buffer => {
    const b = Buffer.alloc(8)
    if (signed) {
      if (le) (b.writeInt32LE(n, 0), b.writeInt32LE(d, 4))
      else (b.writeInt32BE(n, 0), b.writeInt32BE(d, 4))
    } else if (le) (b.writeUInt32LE(n, 0), b.writeUInt32LE(d, 4))
    else (b.writeUInt32BE(n, 0), b.writeUInt32BE(d, 4))
    return b
  }
  const ascii = (tag: number, s: string): Field => {
    const data = Buffer.from(`${s}\0`, 'latin1')
    return { tag, type: ASCII, count: data.length, data }
  }

  // Old IFD0 entries, kept as they are (their offsets still point into the unchanged file)
  const ifd0 = u32(4)
  const n = u16(ifd0)
  const old = new Map<number, Buffer>()
  for (let i = 0; i < n; i++) {
    const at = ifd0 + 2 + i * 12
    old.set(u16(at), tiff.subarray(at, at + 12))
  }
  const nextIfd = u32(ifd0 + 2 + n * 12)

  const main: Field[] = [ascii(305, software)]
  if (m.make) main.push(ascii(271, m.make))
  if (m.model) main.push(ascii(272, m.model))
  if (m.artist) main.push(ascii(315, m.artist))
  if (m.copyright) main.push(ascii(33432, m.copyright))

  const exif: Field[] = []
  if (m.exposureTime !== undefined) exif.push({ tag: 33434, type: RATIONAL, count: 1, data: rat(rational(m.exposureTime, 'time'), false) })
  if (m.fNumber !== undefined) exif.push({ tag: 33437, type: RATIONAL, count: 1, data: rat(rational(m.fNumber, 'tenth'), false) })
  if (m.iso !== undefined) exif.push({ tag: 34855, type: SHORT, count: 1, data: short(Math.min(65535, m.iso)) })
  if (m.dateTimeOriginal) exif.push(ascii(36867, m.dateTimeOriginal))
  if (m.exposureBias !== undefined) exif.push({ tag: 37380, type: SRATIONAL, count: 1, data: rat(rational(m.exposureBias, 'third'), true) })
  if (m.focalLength !== undefined) exif.push({ tag: 37386, type: RATIONAL, count: 1, data: rat(rational(m.focalLength, 'tenth'), false) })
  if (m.lensMake) exif.push(ascii(42035, m.lensMake))
  if (m.lensModel) exif.push(ascii(42036, m.lensModel))

  const parts: Buffer[] = [tiff]
  let end = tiff.length
  const append = (b: Buffer): number => {
    // Every IFD and value starts on a word boundary
    if (end % 2) {
      parts.push(Buffer.alloc(1))
      end += 1
    }
    const at = end
    parts.push(b)
    end += b.length
    return at
  }

  /** Writes a directory (values that do not fit in 4 bytes go after it); returns its offset */
  const writeIfd = (entries: { tag: number; raw?: Buffer; field?: Field }[], next: number): number => {
    entries.sort((a, b) => a.tag - b.tag)
    const size = 2 + entries.length * 12 + 4
    const start = end + (end % 2)
    let valueAt = start + size
    const head: Buffer[] = [short(entries.length)]
    const values: Buffer[] = []
    for (const e of entries) {
      if (e.raw) {
        head.push(e.raw)
        continue
      }
      const f = e.field!
      const entry = Buffer.concat([short(f.tag), short(f.type), long(f.count)])
      if (f.data.length <= 4) {
        head.push(Buffer.concat([entry, f.data, Buffer.alloc(4 - f.data.length)]))
      } else {
        head.push(Buffer.concat([entry, long(valueAt)]))
        const padded = f.data.length % 2 ? Buffer.concat([f.data, Buffer.alloc(1)]) : f.data
        values.push(padded)
        valueAt += padded.length
      }
    }
    head.push(long(next))
    return append(Buffer.concat([...head, ...values]))
  }

  const exifAt = exif.length ? writeIfd(exif.map((field) => ({ tag: field.tag, field })), 0) : 0
  let gpsAt = 0
  if (m.gps) {
    const rats = (v: number): Buffer => Buffer.concat(dms(v).map((x) => rat(x, false)))
    gpsAt = writeIfd(
      [
        { tag: 0, field: { tag: 0, type: 1, count: 4, data: Buffer.from([2, 3, 0, 0]) } },
        { tag: 1, field: ascii(1, m.gps.lat >= 0 ? 'N' : 'S') },
        { tag: 2, field: { tag: 2, type: RATIONAL, count: 3, data: rats(m.gps.lat) } },
        { tag: 3, field: ascii(3, m.gps.lon >= 0 ? 'E' : 'W') },
        { tag: 4, field: { tag: 4, type: RATIONAL, count: 3, data: rats(m.gps.lon) } }
      ],
      0
    )
  }
  const added = new Set(main.map((f) => f.tag))
  const entries: { tag: number; raw?: Buffer; field?: Field }[] = [
    ...[...old].filter(([tag]) => !added.has(tag) && tag !== 34665 && tag !== 34853).map(([tag, raw]) => ({ tag, raw })),
    ...main.map((field) => ({ tag: field.tag, field }))
  ]
  if (exifAt) entries.push({ tag: 34665, field: { tag: 34665, type: LONG, count: 1, data: long(exifAt) } })
  if (gpsAt) entries.push({ tag: 34853, field: { tag: 34853, type: LONG, count: 1, data: long(gpsAt) } })
  const newIfd0 = writeIfd(entries, nextIfd)

  const out = Buffer.concat(parts)
  if (le) out.writeUInt32LE(newIfd0, 4)
  else out.writeUInt32BE(newIfd0, 4)
  return out
}

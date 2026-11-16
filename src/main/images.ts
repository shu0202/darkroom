import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { orientation as readOrientation, parse as parseExif } from 'exifr'
import { readRawMeta } from './rawMeta'
import sharp, { type Sharp } from 'sharp'
import type { MediaKind, PhotoMeta } from '../shared/types'

export const THUMB_EDGE = 480
const TIFF_PREVIEW_EDGE = 4096
const PROXY_EDGE = 2560

// RAW files are 20–100 MB each; cap how many we hold in memory at once
const MAX_JOBS = 3
let running = 0
const waiting: (() => void)[] = []

async function limited<T>(job: () => Promise<T>): Promise<T> {
  if (running >= MAX_JOBS) await new Promise<void>((r) => waiting.push(r))
  running++
  try {
    return await job()
  } finally {
    running--
    waiting.shift()?.()
  }
}

// Not 'cache': on case-insensitive disks (macOS, Windows) that is Chromium's own 'Cache' folder
const cacheDir = (): string => path.join(app.getPath('userData'), 'PhotoCache')
const inFlight = new Map<string, Promise<string>>()

/** Returns a cached file path (JPEG unless `ext` says otherwise), built once per (file, mtime, size, variant). */
export async function cached(file: string, variant: string, build: () => Promise<Buffer>, ext = 'jpg'): Promise<string> {
  const st = await fs.stat(file)
  const key = createHash('sha1')
    .update(`${file}|${st.mtimeMs}|${st.size}|${variant}`)
    .digest('hex')
  const out = path.join(cacheDir(), key.slice(0, 2), `${key}.${ext}`)

  const existing = inFlight.get(out)
  if (existing) return existing

  const task = (async () => {
    try {
      await fs.access(out)
      return out
    } catch {
      const buf = await limited(build)
      await fs.mkdir(path.dirname(out), { recursive: true })
      await fs.writeFile(out, buf)
      return out
    }
  })().finally(() => inFlight.delete(out))

  inFlight.set(out, task)
  return task
}

/**
 * Most RAW formats embed a full-size or near full-size JPEG preview.
 * Scan for every baseline/progressive JPEG stream and keep the largest one.
 */
export function findLargestJpeg(buf: Buffer): Buffer | null {
  const SOI = Buffer.from([0xff, 0xd8, 0xff])
  let best: [number, number] | null = null
  let i = 0
  while ((i = buf.indexOf(SOI, i)) !== -1) {
    const end = jpegEnd(buf, i)
    if (end > 0) {
      if (!best || end - i > best[1] - best[0]) best = [i, end]
      i = end
    } else {
      i += 2
    }
  }
  return best && best[1] - best[0] > 16_000 ? buf.subarray(best[0], best[1]) : null
}

function jpegEnd(buf: Buffer, start: number): number {
  let p = start + 2
  let sof = -1
  while (p + 4 <= buf.length) {
    if (buf[p] !== 0xff) return -1
    const marker = buf[p + 1]
    if (marker === 0xff) {
      p++
      continue
    }
    if (marker === 0xd9) return sof === 0xc0 || sof === 0xc1 || sof === 0xc2 ? p + 2 : -1
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      p += 2
      continue
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      sof = marker
      // Lossless JPEG (SOF3 etc.) is the raw sensor data in CR2/DNG, not a viewable preview
      if (sof !== 0xc0 && sof !== 0xc1 && sof !== 0xc2) return -1
    }
    const len = buf.readUInt16BE(p + 2)
    if (len < 2) return -1
    p += 2 + len
    if (marker === 0xda) {
      // Skip entropy-coded data up to the next real marker
      while (p + 1 < buf.length) {
        if (buf[p] === 0xff) {
          const m = buf[p + 1]
          if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) {
            p += 2
            continue
          }
          if (m === 0xff) {
            p++
            continue
          }
          break
        }
        p++
      }
    }
  }
  return -1
}

async function rawPreviewImage(file: string): Promise<Sharp> {
  const buf = await fs.readFile(file)
  const jpeg = findLargestJpeg(buf)
  if (!jpeg) throw new Error('No embedded preview in RAW file')

  let o: number | undefined
  try {
    o = await readOrientation(file)
  } catch {
    o = undefined
  }
  const img = sharp(jpeg)
  // The RAW's own orientation wins; fall back to EXIF inside the embedded JPEG
  if (o === 3) return img.rotate(180)
  if (o === 6) return img.rotate(90)
  if (o === 8) return img.rotate(270)
  if (o === 1) return img
  return img.rotate()
}

async function sourceImage(file: string, kind: MediaKind): Promise<Sharp> {
  if (kind === 'raw') return rawPreviewImage(file)
  return sharp(file, { limitInputPixels: false }).rotate()
}

export function getThumb(file: string, kind: MediaKind): Promise<string> {
  return cached(file, `thumb${THUMB_EDGE}`, async () =>
    (await sourceImage(file, kind))
      .resize(THUMB_EDGE, THUMB_EDGE, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer()
  )
}

/**
 * The image the editor works on: screen-sized so the GPU pipeline stays real-time.
 * Full resolution is only for export. 4:4:4 chroma keeps color edges clean for color edits.
 */
export function getProxy(file: string, kind: MediaKind): Promise<string> {
  return cached(file, `proxy${PROXY_EDGE}`, async () =>
    (await sourceImage(file, kind))
      .resize(PROXY_EDGE, PROXY_EDGE, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
      .toBuffer()
  )
}

/** Formats Chromium decodes itself, when the file has no EXIF rotation to apply */
const DIRECT = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'bmp'])

/**
 * The full-size, upright source for an export: the original file when the GPU can take it
 * as is, otherwise a lossless PNG copy with the rotation applied (or the RAW's embedded JPEG).
 */
export async function getFullSource(file: string, kind: MediaKind): Promise<string> {
  if (kind === 'raw') return (await getPreview(file, kind))!
  if (kind === 'native') {
    const { orientation = 1 } = await sharp(file).metadata()
    if (orientation === 1 && DIRECT.has(path.extname(file).slice(1).toLowerCase())) return file
  }
  return cached(
    file,
    'full',
    async () => sharp(file, { limitInputPixels: false }).rotate().png({ compressionLevel: 1 }).toBuffer(),
    'png'
  )
}

/**
 * A lossless square from the middle of the full-size, upright photo, at most `edge` pixels on a
 * side (PNG). The noise reduction's Auto measures the photo's noise on it; the proxy is too small
 * for that, because the downscale averages most of the noise away. Not for RAW files (see raw.ts).
 */
export async function getCentrePatch(file: string, edge: number): Promise<Buffer> {
  const meta = await sharp(file).metadata()
  // EXIF orientations 5–8 turn the photo a quarter, so the upright width is the stored height
  const turned = (meta.orientation ?? 1) >= 5
  const width = (turned ? meta.height : meta.width) ?? 0
  const height = (turned ? meta.width : meta.height) ?? 0
  const w = Math.min(edge, width)
  const h = Math.min(edge, height)
  // rotate() before extract(): the crop is taken from the upright photo
  return sharp(file, { limitInputPixels: false })
    .rotate()
    .extract({ left: (width - w) >> 1, top: (height - h) >> 1, width: w, height: h })
    .png({ compressionLevel: 1 })
    .toBuffer()
}

/** Returns a cached JPEG path, or null when Chromium can show the original file as is. */
export async function getPreview(file: string, kind: MediaKind): Promise<string | null> {
  if (kind === 'native') return null
  if (kind === 'raw') {
    return cached(file, 'preview', async () =>
      (await rawPreviewImage(file)).jpeg({ quality: 92 }).toBuffer()
    )
  }
  return cached(file, `preview${TIFF_PREVIEW_EDGE}`, async () =>
    (await sourceImage(file, kind))
      .resize(TIFF_PREVIEW_EDGE, TIFF_PREVIEW_EDGE, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 92 })
      .toBuffer()
  )
}

export async function getMeta(file: string, kind: MediaKind): Promise<PhotoMeta> {
  const meta: PhotoMeta = {}
  try {
    const e = await parseExif(file, { tiff: true, exif: true, gps: false, xmp: false, icc: false })
    if (e) {
      meta.make = e.Make
      meta.model = e.Model
      meta.lens = e.LensModel ?? e.Lens
      meta.iso = e.ISO
      meta.exposureTime = e.ExposureTime
      meta.fNumber = e.FNumber
      meta.focalLength = e.FocalLength
      if (e.DateTimeOriginal instanceof Date) meta.takenAt = e.DateTimeOriginal.toISOString()
      meta.width = e.ExifImageWidth
      meta.height = e.ExifImageHeight
    }
  } catch {
    // exifr cannot read Fujifilm RAF and Canon CR3; at least their capture time comes from rawMeta.ts
    const raw = await readRawMeta(file).catch(() => null)
    const d = raw?.dateTimeOriginal && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(raw.dateTimeOriginal)
    if (d) meta.takenAt = new Date(+d[1], +d[2] - 1, +d[3], +d[4], +d[5], +d[6]).toISOString()
  }
  if (kind !== 'raw') {
    try {
      const m = await sharp(file).metadata()
      const swap = (m.orientation ?? 1) >= 5
      meta.width = swap ? m.height : m.width
      meta.height = swap ? m.width : m.height
    } catch {
      // keep EXIF dimensions
    }
  }
  return meta
}

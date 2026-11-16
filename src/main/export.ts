import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { defaultParams } from '../shared/edits'
import { EXPORT_TEMPLATES, type ExportOptions, type RenderChunk } from '../shared/types'
import { assertAllowed, rootFor } from './access'
import { kindOfFile } from './formats'
import { renderSourceUrl } from './edited'
import { renderExport } from './renderWorker'
import { jpegToPdf } from './pdf'
import { addTiffMeta, readPhotoMeta, sharpExif } from './photoMeta'
import { loadEdit } from './sidecar'
import { photoLocation } from './geo'
import { isPrivate } from './locations'

export const EXPORTS_FOLDER = 'Exports'
const SOFTWARE = 'Darkroom'
const FORMATS = ['jpeg', 'png', 'png16', 'tiff16', 'pdf'] as const
const EXTENSIONS: Record<ExportOptions['format'], string> = { jpeg: 'jpg', png: 'png', png16: 'png', tiff16: 'tif', pdf: 'pdf' }

// Folders the user picked for exports in a dialog; exports may also go anywhere below an opened folder
const pickedFolders = new Set<string>()
// Files this app wrote, so "Show in Finder" cannot be pointed at other paths
const written = new Set<string>()

export function allowExportFolder(dir: string): string {
  const abs = path.resolve(dir)
  pickedFolders.add(abs)
  return abs
}

function exportFolder(photo: string, folder: unknown): string {
  if (folder === null || folder === undefined) return path.join(path.dirname(photo), EXPORTS_FOLDER)
  if (typeof folder !== 'string') throw new Error('Invalid export folder')
  const abs = path.resolve(folder)
  if (!pickedFolders.has(abs) && !rootFor(abs)) throw new Error('Choose the export folder again')
  return abs
}

function readOptions(raw: unknown): ExportOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const quality = typeof o.quality === 'number' && Number.isFinite(o.quality) ? Math.round(Math.min(100, Math.max(50, o.quality))) : 90
  const longEdge =
    typeof o.longEdge === 'number' && Number.isFinite(o.longEdge) && o.longEdge >= 64 ? Math.round(Math.min(65000, o.longEdge)) : null
  return {
    format: (FORMATS as readonly unknown[]).includes(o.format) ? (o.format as ExportOptions['format']) : 'jpeg',
    quality,
    longEdge,
    folder: typeof o.folder === 'string' ? o.folder : null,
    metadata: o.metadata !== false,
    location: o.location === true,
    template: typeof o.template === 'string' && o.template in EXPORT_TEMPLATES ? (o.template as ExportOptions['template']) : 'none'
  }
}

/** Writes `data` to the first free name `base.ext`, `base-2.ext`, … — never over an existing file. */
async function writeNew(dir: string, base: string, ext: string, data: Buffer): Promise<string> {
  for (let n = 1; n < 10_000; n++) {
    const file = path.join(dir, n === 1 ? `${base}.${ext}` : `${base}-${n}.${ext}`)
    try {
      await fs.writeFile(file, data, { flag: 'wx' })
      return file
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
  }
  throw new Error('No free file name in the export folder')
}

/**
 * Renders the photo at full size with its saved edits and writes it in the chosen format: at
 * full size, at a long edge, or centred on a template canvas.
 * Returns the new file's path.
 */
export async function exportPhoto(photo: unknown, rawOptions: unknown, progress: (p: number) => void): Promise<string> {
  const file = assertAllowed(photo)
  const kind = await kindOfFile(file)
  if (!kind) throw new Error('This file type cannot be exported')
  const opts = readOptions(rawOptions)
  const dir = exportFolder(file, opts.folder)
  const params = (await loadEdit(file)) ?? defaultParams()

  progress(0.02)
  // Same protocol as everything else, so the worker reads it like the editor reads its proxy
  const url = await renderSourceUrl(file, kind, 'full', params)

  const depth = opts.format === 'tiff16' || opts.format === 'png16' ? 16 : 8
  let pixels: Uint8Array | Uint16Array | null = null
  const onChunk = (c: RenderChunk): void => {
    pixels ??= depth === 16 ? new Uint16Array(c.width * c.height * 3) : new Uint8Array(c.width * c.height * 3)
    // IPC may deliver a Uint16Array as plain bytes; read the bytes, then view them at the right width
    const bytes = new Uint8Array(c.data.buffer, c.data.byteOffset, c.data.byteLength)
    const values = depth === 16 ? new Uint16Array(bytes.slice().buffer) : bytes
    pixels.set(values, c.y * c.width * 3)
    progress(0.05 + 0.8 * ((c.y + c.rows) / c.height))
  }
  const { width, height } = await renderExport(url, params, depth, onChunk)
  if (!pixels) throw new Error('The render returned no pixels')

  // A Uint16Array input plus a 16-bit pipeline keeps all 16 bits through sharp
  let img = sharp(pixels, { raw: { width, height, channels: 3 }, limitInputPixels: false })
  if (depth === 16) img = img.pipelineColourspace('rgb16')
  if (opts.template !== 'none') {
    // The whole photo, scaled to fit and centred; the space around it is pure white
    const t = EXPORT_TEMPLATES[opts.template]
    img = img.resize(t.width, t.height, { fit: 'contain', position: 'centre', background: '#ffffff' })
  } else if (opts.longEdge) {
    img = img.resize(opts.longEdge, opts.longEdge, { fit: 'inside', withoutEnlargement: true })
  }
  img = img.withIccProfile('srgb')
  let meta = opts.metadata ? await readPhotoMeta(file) : null
  if (opts.location && opts.format !== 'pdf') {
    // The location the Map view shows; never one inside a private saved location
    const loc = await photoLocation(file)
    if (loc && !(await isPrivate(loc))) meta = { ...(meta ?? {}), gps: loc }
  }
  const jpegOptions = { quality: opts.quality, chromaSubsampling: opts.quality >= 90 ? '4:4:4' : '4:2:0', mozjpeg: true }
  let data: Buffer
  if (opts.format === 'tiff16') {
    data = await img.toColourspace('rgb16').tiff({ compression: 'lzw' }).toBuffer()
    // libvips writes no EXIF into TIFF files, so the tags are added afterwards
    if (meta) data = addTiffMeta(data, meta, SOFTWARE)
  } else if (opts.format === 'png16') {
    if (meta) img = img.withExif(sharpExif(meta, SOFTWARE))
    data = await img.toColourspace('rgb16').png({ compressionLevel: 6 }).toBuffer()
  } else if (opts.format === 'png') {
    if (meta) img = img.withExif(sharpExif(meta, SOFTWARE))
    data = await img.png({ compressionLevel: 6 }).toBuffer()
  } else if (opts.format === 'pdf') {
    // Baseline JPEG: every PDF reader decodes it
    const { data: jpeg, info } = await img.jpeg({ ...jpegOptions, progressive: false }).toBuffer({ resolveWithObject: true })
    const { icc } = await sharp(jpeg).metadata()
    data = jpegToPdf(jpeg, info.width, info.height, icc ?? null, { title: path.parse(file).name, author: meta?.artist })
  } else {
    if (meta) img = img.withExif(sharpExif(meta, SOFTWARE))
    data = await img.jpeg(jpegOptions).toBuffer()
  }
  progress(0.95)

  await fs.mkdir(dir, { recursive: true })
  const out = await writeNew(dir, path.parse(file).name, EXTENSIONS[opts.format], data)
  written.add(out)
  progress(1)
  return out
}

export function wasExported(file: unknown): file is string {
  return typeof file === 'string' && written.has(file)
}

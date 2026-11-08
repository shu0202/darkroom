import fs from 'node:fs/promises'
import type { MediaKind } from '../shared/types'

const NATIVE = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'bmp'])
const TIFF = new Set(['tif', 'tiff'])
const RAW = new Set([
  '3fr', 'arw', 'cr2', 'cr3', 'crw', 'dcr', 'dng', 'erf', 'iiq', 'k25', 'kdc', 'mef', 'mos',
  'mrw', 'nef', 'nrw', 'orf', 'pef', 'raf', 'raw', 'rw2', 'rwl', 'sr2', 'srf', 'srw', 'x3f'
])

export function kindOf(ext: string): MediaKind | null {
  const e = ext.toLowerCase()
  if (NATIVE.has(e)) return 'native'
  if (TIFF.has(e)) return 'tiff'
  if (RAW.has(e)) return 'raw'
  return null
}

// Files with a RAW extension that are really JPEG / PNG / TIFF images (an export or a converter that
// kept the camera's file name). Found once per file and remembered for the session.
const sniffed = new Map<string, MediaKind>()

/**
 * The kind of a file: by its extension, but a "RAW" file is checked by its first bytes, so a JPEG
 * named .CR2 opens as a JPEG instead of failing in the RAW decoder.
 */
export async function kindOfFile(file: string): Promise<MediaKind | null> {
  const kind = kindOf(extOf(file))
  if (kind !== 'raw') return kind
  const known = sniffed.get(file)
  if (known) return known
  let head: Buffer
  try {
    const h = await fs.open(file, 'r')
    try {
      head = Buffer.alloc(12)
      await h.read(head, 0, 12, 0)
    } finally {
      await h.close()
    }
  } catch {
    return kind
  }
  const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
  const isPng = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  // A TIFF header without a camera maker's marker after it ('CR' in CR2, …) is left to LibRaw: DNG,
  // NEF and ARW are TIFF files too
  const actual: MediaKind = isJpeg || isPng ? 'native' : 'raw'
  sniffed.set(file, actual)
  return actual
}

export function extOf(file: string): string {
  const i = file.lastIndexOf('.')
  return i === -1 ? '' : file.slice(i + 1).toLowerCase()
}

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

export function extOf(file: string): string {
  const i = file.lastIndexOf('.')
  return i === -1 ? '' : file.slice(i + 1).toLowerCase()
}

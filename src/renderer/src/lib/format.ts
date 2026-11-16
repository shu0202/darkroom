import type { MediaEntry } from '../../../shared/types'

// mtime busts the browser cache when a file changes on disk
const photoUrl = (variant: 'thumb' | 'preview' | 'proxy', f: MediaEntry): string =>
  `photo://${variant}/?p=${encodeURIComponent(f.path)}&v=${Math.round(f.mtimeMs)}` +
  // The editor works on the original; thumbnails and previews show the edits
  (variant !== 'proxy' && f.edited ? `&e=${f.editedAt ?? 0}` : '')

export const thumbUrl = (f: MediaEntry): string => photoUrl('thumb', f)
/** Thumbnail of the photo without its edits */
export const originalThumbUrl = (f: MediaEntry): string => `${photoUrl('thumb', { ...f, edited: false })}&orig=1`
export const previewUrl = (f: MediaEntry): string => photoUrl('preview', f)
/** Screen-sized source for the editor; served with CORS so WebGL can read it */
export const proxyUrl = (f: MediaEntry): string => photoUrl('proxy', f)
/** RAW files: the full LibRaw decode at editor size (16-bit linear, see lib/gl/source.ts) */
export const rawUrl = (f: MediaEntry): string => `photo://raw/?p=${encodeURIComponent(f.path)}&v=${Math.round(f.mtimeMs)}&size=proxy`
/** A full-size square from the middle of the photo (Auto noise reduction): a linear decode for RAW files, else PNG */
export const patchUrl = (f: MediaEntry): string => `photo://patch/?p=${encodeURIComponent(f.path)}&v=${Math.round(f.mtimeMs)}`

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`
}

export function formatShutter(s?: number): string | undefined {
  if (!s) return undefined
  return s >= 1 ? `${s}s` : `1/${Math.round(1 / s)}s`
}

import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import sharp from 'sharp'
import { isDefault, RENDER_VERSION, type EditParams } from '../shared/edits'
import type { MediaKind } from '../shared/types'
import { cached, getFullSource, getProxy, THUMB_EDGE } from './images'
import type { RawSize } from './raw'
import { isConverting } from '../shared/negative'
import { renderPreview } from './renderWorker'
import { loadEdit } from './sidecar'
import { subjectMask } from './subject'
import { usesSubject } from '../shared/masks'

// Thumbnails and viewer previews of edited photos. The render worker draws the editor proxy
// with the sidecar's edits; the result is cached on disk by a hash of the edits, so a change
// in the editor makes a new image and an unchanged photo is never rendered twice.

interface Edit {
  params: EditParams
  /** Changes whenever the edits or the render math change */
  key: string
}

async function editOf(file: string): Promise<Edit | null> {
  const params = await loadEdit(file)
  if (!params || isDefault(params)) return null
  const key = createHash('sha1').update(`${RENDER_VERSION}|${JSON.stringify(params)}`).digest('hex').slice(0, 16)
  return { params, key }
}

/**
 * The URL the render worker loads a photo from. RAW files come as the full LibRaw decode
 * (16-bit linear), other photos as the editor proxy or the full-size source image.
 * The source (and the subject mask, if the edits use it) is made first: building it inside a render job would wait for the same job queue.
 */
export async function renderSourceUrl(file: string, kind: MediaKind, size: RawSize, params?: EditParams): Promise<string> {
  if (kind !== 'raw') await (size === 'proxy' ? getProxy(file, kind) : getFullSource(file, kind))
  if (usesSubject(params?.masks)) await subjectMask(file, kind)
  const { mtimeMs } = await fs.stat(file)
  const host = kind === 'raw' ? 'raw' : size === 'proxy' ? 'proxy' : 'full'
  let url = `photo://${host}/?p=${encodeURIComponent(file)}&v=${Math.round(mtimeMs)}`
  if (kind === 'raw') {
    url += `&size=${size}`
    // A full-size RAW decode applies the photo's white balance itself, before demosaicing
    // (Not for a film negative: its white balance works on the positive, after the conversion)
    const wb = params?.whiteBalance
    if (size === 'full' && wb && (wb.temperature || wb.tint) && !isConverting(params.negative)) url += `&temp=${wb.temperature}&tint=${wb.tint}`
  }
  return url
}

/** The edited photo at editor-proxy size, or null when the photo has no edits. */
export async function getEditedPreview(file: string, kind: MediaKind): Promise<string | null> {
  const edit = await editOf(file)
  if (!edit) return null
  const url = await renderSourceUrl(file, kind, 'proxy', edit.params)
  return cached(file, `edited:${edit.key}`, () => renderPreview(url, edit.params))
}

/**
 * The edited photo at full size, for the viewer (so zoom to 100 % shows every pixel), or null when
 * the photo has no edits. Thumbnails keep using the faster proxy-size render.
 */
export async function getEditedFull(file: string, kind: MediaKind): Promise<string | null> {
  const edit = await editOf(file)
  if (!edit) return null
  const url = await renderSourceUrl(file, kind, 'full', edit.params)
  return cached(file, `edited-full:${edit.key}`, () => renderPreview(url, edit.params))
}

/** Thumbnail of the edited photo, or null when the photo has no edits. */
export async function getEditedThumb(file: string, kind: MediaKind): Promise<string | null> {
  const edit = await editOf(file)
  if (!edit) return null
  const src = await getEditedPreview(file, kind)
  if (!src) return null
  return cached(file, `edited-thumb${THUMB_EDGE}:${edit.key}`, () =>
    sharp(src).resize(THUMB_EDGE, THUMB_EDGE, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true }).toBuffer()
  )
}

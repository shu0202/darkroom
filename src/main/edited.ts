import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import sharp from 'sharp'
import { isDefault, RENDER_VERSION, type EditParams } from '../shared/edits'
import type { MediaKind } from '../shared/types'
import { cached, getFullSource, getProxy, THUMB_EDGE } from './images'
import { renderPreview } from './renderWorker'
import { loadEdit } from './sidecar'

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

const proxyUrl = async (file: string): Promise<string> => {
  const { mtimeMs } = await fs.stat(file)
  return `photo://proxy/?p=${encodeURIComponent(file)}&v=${Math.round(mtimeMs)}`
}

/** The edited photo at editor-proxy size, or null when the photo has no edits. */
export async function getEditedPreview(file: string, kind: MediaKind): Promise<string | null> {
  const edit = await editOf(file)
  if (!edit) return null
  // Make the proxy first: the worker loads it through the photo:// protocol, and building it
  // inside this job would wait for the same job queue (deadlock)
  await getProxy(file, kind)
  const url = await proxyUrl(file)
  return cached(file, `edited:${edit.key}`, () => renderPreview(url, edit.params))
}

/**
 * The edited photo at full size, for the viewer (so zoom to 100 % shows every pixel), or null when
 * the photo has no edits. Thumbnails keep using the faster proxy-size render.
 */
export async function getEditedFull(file: string, kind: MediaKind): Promise<string | null> {
  const edit = await editOf(file)
  if (!edit) return null
  // As above: make the source before the job that loads it
  await getFullSource(file, kind)
  const { mtimeMs } = await fs.stat(file)
  const url = `photo://full/?p=${encodeURIComponent(file)}&v=${Math.round(mtimeMs)}`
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

import fs from 'node:fs/promises'
import path from 'node:path'
import {
  defaultParams,
  EDIT_VERSION,
  isDefault,
  normalizeLocation,
  normalizeParams,
  readDocument,
  type EditDocument,
  type EditParams,
  type GeoLocation
} from '../shared/edits'
import { assertAllowed } from './access'

export const SIDECAR_SUFFIX = '.edit.json'

export const sidecarPath = (photo: string): string => photo + SIDECAR_SUFFIX

/** What a sidecar holds: the edits and the Map view's location (see EditDocument) */
export interface SidecarContent {
  params: EditParams
  location: GeoLocation | null | undefined
}

/** Reads a sidecar file; null when there is none. */
export async function readSidecar(file: string): Promise<SidecarContent | null> {
  let text: string
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    const raw: unknown = JSON.parse(text)
    return { params: readDocument(raw), location: normalizeLocation((raw as { location?: unknown } | null)?.location) }
  } catch (err) {
    throw new Error(`Cannot read ${path.basename(file)}: ${(err as Error).message}`)
  }
}

export async function loadEdit(photo: unknown): Promise<EditParams | null> {
  const content = await readSidecar(sidecarPath(assertAllowed(photo)))
  return content && !isDefault(content.params) ? content.params : null
}

/**
 * Saves the photo's edits. The location in the sidecar stays as it is.
 * Returns true when the photo has edits afterwards.
 */
export async function saveEdit(photo: unknown, raw: unknown): Promise<boolean> {
  const params = normalizeParams(raw)
  const after = await update(sidecarPath(assertAllowed(photo)), (c) => ({ ...c, params }))
  return !isDefault(after.params)
}

/**
 * Sets the location of a photo: a location, null to hide its EXIF location, or undefined to use
 * the EXIF location again. The edits stay as they are.
 */
export async function setLocation(photo: unknown, raw: unknown): Promise<void> {
  const location = normalizeLocation(raw)
  await update(sidecarPath(assertAllowed(photo)), (c) => ({ ...c, location }))
}

const writing = new Map<string, Promise<SidecarContent>>()

/**
 * Reads, changes and writes one sidecar. Changes to one file run one after another, so an edit
 * and a location change never overwrite each other or share the temp file.
 */
function update(file: string, change: (c: SidecarContent) => SidecarContent): Promise<SidecarContent> {
  const prev = writing.get(file) ?? Promise.resolve(null)
  const next = prev
    .catch(() => null)
    .then(async () => {
      const now = (await readSidecar(file).catch(() => null)) ?? { params: defaultParams(), location: undefined }
      const after = change(now)
      await write(file, after)
      return after
    })
  writing.set(file, next)
  void next.finally(() => writing.get(file) === next && writing.delete(file)).catch(() => undefined)
  return next
}

/**
 * Writes the sidecar atomically (temp file, then rename), so a crash never leaves half a file.
 * Default parameters and no location mean "nothing to keep", so the sidecar is removed instead.
 */
async function write(file: string, { params, location }: SidecarContent): Promise<void> {
  if (isDefault(params) && location === undefined) {
    await fs.rm(file, { force: true })
    return
  }
  const doc: EditDocument = { version: EDIT_VERSION, app: 'darkroom', updatedAt: new Date().toISOString() }
  if (!isDefault(params)) doc.params = params
  if (location !== undefined) doc.location = location
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`)
  await fs.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n')
  await fs.rename(tmp, file)
}

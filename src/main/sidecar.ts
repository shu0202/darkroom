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
import { adopt, EDITS_DIR, makeEditsDir } from './editsDir'

export const SIDECAR_SUFFIX = '.edit.json'

/** `<folder>/.darkroom/<photo>.edit.json` (see editsDir.ts) */
export const sidecarPath = (photo: string): string =>
  path.join(path.dirname(photo), EDITS_DIR, path.basename(photo) + SIDECAR_SUFFIX)

/** Where older versions put the sidecar: next to the photo */
export const oldSidecarPath = (photo: string): string => photo + SIDECAR_SUFFIX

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

/** Reads a photo's sidecar, also from its old place; null when there is none. */
export async function readPhotoSidecar(photo: string): Promise<SidecarContent | null> {
  return (
    (await readSidecar(sidecarPath(photo))) ??
    (await readSidecar(oldSidecarPath(photo))) ??
    // adoptSidecar can move the file between the two reads
    (await readSidecar(sidecarPath(photo)))
  )
}

/** Moves a photo's sidecar from its old place into the edits folder */
export const adoptSidecar = (photo: string): Promise<void> =>
  inTurn(photo, () => adopt(oldSidecarPath(photo), sidecarPath(photo)))

export async function loadEdit(photo: unknown): Promise<EditParams | null> {
  const content = await readPhotoSidecar(assertAllowed(photo))
  return content && !isDefault(content.params) ? content.params : null
}

/**
 * Saves the photo's edits. The location in the sidecar stays as it is.
 * Returns true when the photo has edits afterwards.
 */
export async function saveEdit(photo: unknown, raw: unknown): Promise<boolean> {
  const params = normalizeParams(raw)
  const after = await update(assertAllowed(photo), (c) => ({ ...c, params }))
  return !isDefault(after.params)
}

/**
 * Sets the location of a photo: a location, null to hide its EXIF location, or undefined to use
 * the EXIF location again. The edits stay as they are.
 */
export async function setLocation(photo: unknown, raw: unknown): Promise<void> {
  const location = normalizeLocation(raw)
  await update(assertAllowed(photo), (c) => ({ ...c, location }))
}

const writing = new Map<string, Promise<unknown>>()

/**
 * Changes to one photo's sidecar run one after another, so an edit and a location change never
 * overwrite each other or share the temp file.
 */
function inTurn<T>(photo: string, task: () => Promise<T>): Promise<T> {
  const prev = writing.get(photo) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(task)
  writing.set(photo, next)
  void next.finally(() => writing.get(photo) === next && writing.delete(photo)).catch(() => undefined)
  return next
}

/** Reads, changes and writes one photo's sidecar. */
function update(photo: string, change: (c: SidecarContent) => SidecarContent): Promise<SidecarContent> {
  return inTurn(photo, async () => {
    const now = (await readPhotoSidecar(photo).catch(() => null)) ?? { params: defaultParams(), location: undefined }
    const after = change(now)
    await write(photo, after)
    return after
  })
}

/**
 * Writes the sidecar atomically (temp file, then rename), so a crash never leaves half a file.
 * Default parameters and no location mean "nothing to keep", so the sidecar is removed instead.
 */
async function write(photo: string, { params, location }: SidecarContent): Promise<void> {
  const file = sidecarPath(photo)
  const old = oldSidecarPath(photo)
  if (isDefault(params) && location === undefined) {
    await fs.rm(file, { force: true })
    await fs.rm(old, { force: true })
    return
  }
  const doc: EditDocument = { version: EDIT_VERSION, app: 'darkroom', updatedAt: new Date().toISOString() }
  if (!isDefault(params)) doc.params = params
  if (location !== undefined) doc.location = location
  await makeEditsDir(path.dirname(photo))
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`)
  await fs.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n')
  await fs.rename(tmp, file)
  await fs.rm(old, { force: true })
}

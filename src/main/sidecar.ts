import fs from 'node:fs/promises'
import path from 'node:path'
import {
  EDIT_VERSION,
  isDefault,
  normalizeParams,
  readDocument,
  type EditDocument,
  type EditParams
} from '../shared/edits'
import { assertAllowed } from './access'

export const SIDECAR_SUFFIX = '.edit.json'

export const sidecarPath = (photo: string): string => photo + SIDECAR_SUFFIX

export async function loadEdit(photo: unknown): Promise<EditParams | null> {
  const file = sidecarPath(assertAllowed(photo))
  try {
    return readDocument(JSON.parse(await fs.readFile(file, 'utf8')))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(`Cannot read ${path.basename(file)}: ${(err as Error).message}`)
  }
}

/**
 * Writes the sidecar atomically (temp file, then rename), so a crash never leaves half a file.
 * Default parameters mean "not edited", so the sidecar is removed instead.
 * Returns true when a sidecar exists afterwards.
 */
export function saveEdit(photo: unknown, raw: unknown): Promise<boolean> {
  const file = sidecarPath(assertAllowed(photo))
  const params = normalizeParams(raw)
  // Saves to one file run one after another, so they cannot share the temp file
  const prev = writing.get(file) ?? Promise.resolve(false)
  const next = prev.catch(() => false).then(() => write(file, params))
  writing.set(file, next)
  void next.finally(() => writing.get(file) === next && writing.delete(file)).catch(() => undefined)
  return next
}

const writing = new Map<string, Promise<boolean>>()

async function write(file: string, params: EditParams): Promise<boolean> {
  if (isDefault(params)) {
    await fs.rm(file, { force: true })
    return false
  }

  const doc: EditDocument = { version: EDIT_VERSION, app: 'darkroom', updatedAt: new Date().toISOString(), params }
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`)
  await fs.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n')
  await fs.rename(tmp, file)
  return true
}

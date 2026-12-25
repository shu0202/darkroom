import fs from 'node:fs/promises'
import path from 'node:path'
import { isDefault } from '../shared/edits'
import { ROLL_FILE } from '../shared/negative'
import type { FolderEntry, FolderListing, MediaEntry } from '../shared/types'
import { assertAllowed, rootFor } from './access'
import { EDITS_DIR } from './editsDir'
import { extOf, kindOf, kindOfFile } from './formats'
import { loadLabels } from './labels'
import { adoptRoll } from './roll'
import { adoptSidecar, oldSidecarPath, readSidecar, SIDECAR_SUFFIX, sidecarPath } from './sidecar'

const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })

/**
 * Moves the edit files of older versions into the folder's hidden edits folder. A file that cannot
 * move (a read-only drive) stays, and is still read from its old place.
 */
async function adoptOldEdits(dir: string, names: Set<string>): Promise<void> {
  const jobs: Promise<void>[] = []
  for (const name of names) {
    if (kindOf(extOf(name)) && names.has(name + SIDECAR_SUFFIX)) jobs.push(adoptSidecar(path.join(dir, name)))
  }
  if (names.has(ROLL_FILE)) jobs.push(adoptRoll(dir))
  for (const r of await Promise.allSettled(jobs)) {
    if (r.status === 'rejected') console.error(`Old edit file in ${dir} not moved:`, r.reason)
  }
}

export async function listFolder(dir: unknown): Promise<FolderListing> {
  const abs = assertAllowed(dir)
  const root = rootFor(abs)!
  const dirents = await fs.readdir(abs, { withFileTypes: true })
  const labels = await loadLabels()
  const names = new Set(dirents.map((d) => d.name))
  await adoptOldEdits(abs, names)
  const sidecars = new Set(await fs.readdir(path.join(abs, EDITS_DIR)).catch(() => []))

  const folders: FolderEntry[] = []
  const pending: Promise<MediaEntry | null>[] = []

  for (const d of dirents) {
    if (d.name.startsWith('.')) continue
    const full = path.join(abs, d.name)
    if (d.isDirectory()) {
      folders.push({ name: d.name, path: full, labels: labels[full] })
      continue
    }
    if (!d.isFile()) continue
    const ext = extOf(d.name)
    if (!kindOf(ext)) continue
    const sideName = d.name + SIDECAR_SUFFIX
    const sideFile = sidecars.has(sideName) ? sidecarPath(full) : names.has(sideName) ? oldSidecarPath(full) : null
    pending.push(
      Promise.all([
        fs.stat(full),
        sideFile ? fs.stat(sideFile).catch(() => null) : null,
        // A sidecar can hold only a location (Map view); that is not an edit
        sideFile ? readSidecar(sideFile).catch(() => null) : null,
        kindOfFile(full)
      ]).then(
        ([s, e, side, kind]) => {
          const edited = sideFile !== null && (!side || !isDefault(side.params))
          const entry: MediaEntry = {
            name: d.name,
            path: full,
            ext,
            kind: kind!,
            size: s.size,
            mtimeMs: s.mtimeMs,
            edited,
            editedAt: edited && e ? Math.round(e.mtimeMs) : undefined
          }
          if (side && side.location !== undefined) entry.location = side.location
          return entry
        },
        () => null
      )
    )
  }

  const files = (await Promise.all(pending)).filter((f): f is MediaEntry => f !== null)

  const trail: FolderEntry[] = [{ name: path.basename(root) || root, path: root }]
  const rel = path.relative(root, abs)
  if (rel) {
    let cur = root
    for (const part of rel.split(path.sep)) {
      cur = path.join(cur, part)
      trail.push({ name: part, path: cur })
    }
  }

  return {
    path: abs,
    root,
    trail,
    folders: folders.sort(byName),
    files: files.sort(byName),
    labels: labels[abs] ?? []
  }
}

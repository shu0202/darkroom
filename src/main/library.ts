import fs from 'node:fs/promises'
import path from 'node:path'
import { isDefault } from '../shared/edits'
import type { FolderEntry, FolderListing, MediaEntry } from '../shared/types'
import { assertAllowed, rootFor } from './access'
import { extOf, kindOf, kindOfFile } from './formats'
import { loadLabels } from './labels'
import { readSidecar, SIDECAR_SUFFIX } from './sidecar'

const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })

export async function listFolder(dir: unknown): Promise<FolderListing> {
  const abs = assertAllowed(dir)
  const root = rootFor(abs)!
  const dirents = await fs.readdir(abs, { withFileTypes: true })
  const labels = await loadLabels()
  const names = new Set(dirents.map((d) => d.name))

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
    const hasSidecar = names.has(d.name + SIDECAR_SUFFIX)
    pending.push(
      Promise.all([
        fs.stat(full),
        hasSidecar ? fs.stat(full + SIDECAR_SUFFIX).catch(() => null) : null,
        // A sidecar can hold only a location (Map view); that is not an edit
        hasSidecar ? readSidecar(full + SIDECAR_SUFFIX).catch(() => null) : null,
        kindOfFile(full)
      ]).then(
        ([s, e, side, kind]) => {
          const edited = hasSidecar && (!side || !isDefault(side.params))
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

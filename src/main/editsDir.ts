import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

// Edits are kept in a hidden `.darkroom` folder next to the photos: out of sight in Finder, but not
// in the app or its user-data folder, so deleting the app never deletes them, and they move and are
// backed up with the photo folder. Older versions put the files directly between the photos.

export const EDITS_DIR = '.darkroom'

/** Makes the edits folder of a photo folder, hidden on Windows too (a dot is enough elsewhere) */
export async function makeEditsDir(photoDir: string): Promise<void> {
  const dir = path.join(photoDir, EDITS_DIR)
  const made = await fs.mkdir(dir, { recursive: true })
  if (made && process.platform === 'win32') execFile('attrib', ['+h', dir], () => undefined)
}

/**
 * Moves a file of an older version into the edits folder. Never overwrites: if the new place already
 * has a file, the old one stays where it is.
 */
export async function adopt(from: string, to: string): Promise<void> {
  const there = await fs.lstat(to).then(
    () => true,
    () => false
  )
  if (there) return
  await makeEditsDir(path.dirname(from))
  await fs.rename(from, to).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
  })
}

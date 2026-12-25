import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { MoveResult } from '../shared/types'
import { assertAllowed } from './access'
import { makeEditsDir } from './editsDir'
import { oldSidecarPath, sidecarPath } from './sidecar'
import { subjectPath } from './subject'

const exists = (p: string): Promise<boolean> =>
  fs.lstat(p).then(
    () => true,
    () => false
  )

/** The photo's sidecar file (in the edits folder, or in its old place), or null */
async function sidecarOf(photo: string): Promise<string | null> {
  for (const file of [sidecarPath(photo), oldSidecarPath(photo)]) if (await exists(file)) return file
  return null
}

async function moveOne(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to)
  } catch (err) {
    // A rename cannot cross drives; copy (never overwriting), then remove the original
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    await fs.copyFile(from, to, constants.COPYFILE_EXCL)
    await fs.unlink(from)
  }
}

/** Moves photos into a folder. Never overwrites: a name that is already there is skipped. */
export async function moveFiles(files: unknown, dest: unknown): Promise<MoveResult> {
  const dir = assertAllowed(dest)
  if (!(await fs.stat(dir)).isDirectory()) throw new Error('The target is not a folder')
  if (!Array.isArray(files)) throw new Error('Invalid file list')

  const result: MoveResult = { moved: [], skipped: [] }
  for (const raw of new Set(files)) {
    const from = assertAllowed(raw)
    if (path.dirname(from) === dir) continue
    const to = path.join(dir, path.basename(from))
    try {
      if (!(await fs.stat(from)).isFile()) throw new Error('Not a file')
      if (await exists(to)) throw new Error(`${path.basename(from)} is already in that folder`)
      // The edits travel with the photo; a sidecar already at the target blocks the move too
      const edits = await sidecarOf(from)
      if (edits && (await sidecarOf(to))) throw new Error(`Edits for ${path.basename(from)} are already in that folder`)
      const subject = (await exists(subjectPath(from))) ? subjectPath(from) : null
      if (edits || subject) await makeEditsDir(dir)
      // A subject mask with no photo is left over from another photo of that name
      await fs.rm(subjectPath(to), { force: true })
      await moveOne(from, to)
      if (edits) await moveOne(edits, sidecarPath(to))
      // The app can find the subject again, so a failure here does not matter
      if (subject) await moveOne(subject, subjectPath(to)).catch(() => undefined)
      result.moved.push({ from, to })
    } catch (err) {
      result.skipped.push({ path: from, reason: err instanceof Error ? err.message : String(err) })
    }
  }
  return result
}

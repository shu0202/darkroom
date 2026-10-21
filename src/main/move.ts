import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { MoveResult } from '../shared/types'
import { assertAllowed } from './access'

const exists = (p: string): Promise<boolean> =>
  fs.lstat(p).then(
    () => true,
    () => false
  )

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
      await moveOne(from, to)
      result.moved.push({ from, to })
    } catch (err) {
      result.skipped.push({ path: from, reason: err instanceof Error ? err.message : String(err) })
    }
  }
  return result
}

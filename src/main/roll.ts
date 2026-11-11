import fs from 'node:fs/promises'
import path from 'node:path'
import { normalizeRoll, ROLL_FILE, type RollSettings } from '../shared/negative'
import { assertAllowed } from './access'

// Roll sync: one film base and one set of levels for all frames of a roll (a folder). The roll
// file sits in the folder next to the photos, so it moves and is backed up with them. Each frame's
// sidecar also gets a copy of the settings, so thumbnails and exports never need the roll file.

const fileOf = (dir: unknown): string => path.join(assertAllowed(dir), ROLL_FILE)

/** The folder's roll settings, or null when it has none (or the file is not valid) */
export async function loadRoll(dir: unknown): Promise<RollSettings | null> {
  try {
    return normalizeRoll(JSON.parse(await fs.readFile(fileOf(dir), 'utf8')))
  } catch {
    return null
  }
}

/** Saves the folder's roll settings (atomic write); null removes the roll file */
export async function saveRoll(dir: unknown, raw: unknown): Promise<RollSettings | null> {
  const file = fileOf(dir)
  if (raw === null) {
    await fs.rm(file, { force: true })
    return null
  }
  const roll = normalizeRoll(raw)
  if (!roll) throw new Error('These roll settings are not valid')
  const tmp = path.join(path.dirname(file), `.${ROLL_FILE}.${process.pid}.tmp`)
  await fs.writeFile(tmp, JSON.stringify({ version: 1, app: 'darkroom', ...roll }, null, 2) + '\n')
  await fs.rename(tmp, file)
  return roll
}

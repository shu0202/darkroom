import fs from 'node:fs/promises'
import path from 'node:path'
import { normalizeRoll, ROLL_FILE, type RollSettings } from '../shared/negative'
import { assertAllowed } from './access'
import { adopt, EDITS_DIR, makeEditsDir } from './editsDir'

// Roll sync: one film base and one set of levels for all frames of a roll (a folder). The roll
// file sits in the folder's hidden `.darkroom` folder, so it moves and is backed up with them. Each frame's
// sidecar also gets a copy of the settings, so thumbnails and exports never need the roll file.

const fileOf = (dir: unknown): string => path.join(assertAllowed(dir), EDITS_DIR, ROLL_FILE)

/** Where older versions put the roll file: between the photos */
const oldFileOf = (dir: unknown): string => path.join(assertAllowed(dir), ROLL_FILE)

/** Moves the roll file from its old place into the edits folder */
export const adoptRoll = (dir: string): Promise<void> => adopt(oldFileOf(dir), fileOf(dir))

/** The folder's roll settings, or null when it has none (or the file is not valid) */
export async function loadRoll(dir: unknown): Promise<RollSettings | null> {
  try {
    const text = await fs.readFile(fileOf(dir), 'utf8').catch(() => fs.readFile(oldFileOf(dir), 'utf8'))
    return normalizeRoll(JSON.parse(text))
  } catch {
    return null
  }
}

/** Saves the folder's roll settings (atomic write); null removes the roll file */
export async function saveRoll(dir: unknown, raw: unknown): Promise<RollSettings | null> {
  const file = fileOf(dir)
  if (raw === null) {
    await fs.rm(file, { force: true })
    await fs.rm(oldFileOf(dir), { force: true })
    return null
  }
  const roll = normalizeRoll(raw)
  if (!roll) throw new Error('These roll settings are not valid')
  await makeEditsDir(assertAllowed(dir))
  const tmp = path.join(path.dirname(file), `.${ROLL_FILE}.${process.pid}.tmp`)
  await fs.writeFile(tmp, JSON.stringify({ version: 1, app: 'darkroom', ...roll }, null, 2) + '\n')
  await fs.rename(tmp, file)
  await fs.rm(oldFileOf(dir), { force: true })
  return roll
}

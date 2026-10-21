import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'

// Folder labels live in the app's user-data folder, keyed by absolute folder path,
// so the photo folders themselves stay untouched
interface LabelStore {
  version: 1
  folders: Record<string, string[]>
}

const MAX_LABELS = 20
const MAX_LENGTH = 40

const file = (): string => path.join(app.getPath('userData'), 'labels.json')

let store: Promise<LabelStore> | null = null
let writing: Promise<void> = Promise.resolve()

async function read(): Promise<LabelStore> {
  let text: string
  try {
    text = await fs.readFile(file(), 'utf8')
  } catch {
    return { version: 1, folders: {} }
  }
  try {
    const parsed = JSON.parse(text) as Partial<LabelStore>
    const folders: Record<string, string[]> = {}
    for (const [dir, labels] of Object.entries(parsed.folders ?? {})) {
      const clean = normalize(labels)
      if (clean.length) folders[dir] = clean
    }
    return { version: 1, folders }
  } catch {
    // Keep a copy of a damaged file instead of overwriting it on the next save
    await fs.copyFile(file(), `${file()}.bak`).catch(() => undefined)
    return { version: 1, folders: {} }
  }
}

const load = (): Promise<LabelStore> => (store ??= read())

function normalize(labels: unknown): string[] {
  if (!Array.isArray(labels)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of labels) {
    if (typeof raw !== 'string') continue
    const label = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_LENGTH)
    const key = label.toLowerCase()
    if (!label || seen.has(key)) continue
    seen.add(key)
    out.push(label)
  }
  return out.slice(0, MAX_LABELS)
}

async function save(s: LabelStore): Promise<void> {
  // Write to a temp file first, so a crash mid-write cannot leave half a file
  const tmp = `${file()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(s, null, 2))
  await fs.rename(tmp, file())
}

/** Labels for every labelled folder, keyed by absolute path */
export async function loadLabels(): Promise<Readonly<Record<string, string[]>>> {
  return (await load()).folders
}

export async function setLabels(dir: string, labels: unknown): Promise<string[]> {
  const s = await load()
  const next = normalize(labels)
  if (next.length) s.folders[dir] = next
  else delete s.folders[dir]
  // One write at a time, in call order
  const job = writing.then(() => save(s))
  writing = job.catch(() => undefined)
  await job
  return next
}

/** Every label in use, for suggestions */
export async function allLabels(): Promise<string[]> {
  const byKey = new Map<string, string>()
  for (const labels of Object.values((await load()).folders)) {
    for (const l of labels) if (!byKey.has(l.toLowerCase())) byKey.set(l.toLowerCase(), l)
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}

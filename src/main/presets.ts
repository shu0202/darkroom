import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { defaultParams, normalizeParams, type EditGroup, type EditParams } from '../shared/edits'
import { applyPresetAmount, pick, PRESET_VERSION, readPreset, type Preset, type PresetFile } from '../shared/presets'
import type { PresetApplied } from '../shared/types'
import { loadEdit, saveEdit } from './sidecar'

// Presets live in one folder, one JSON file each, so they can be copied to another computer or
// shared as files. Files added to the folder by hand show up the next time the list is read.

export const presetsDir = (): string => path.join(app.getPath('userData'), 'Presets')

const fileOf = (id: string): string => {
  // Ids come from the renderer: only plain file names inside the presets folder
  if (!/^[\w .-]{1,100}$/.test(id) || id.startsWith('.')) throw new Error('Invalid preset')
  return path.join(presetsDir(), `${id}.json`)
}

export async function listPresets(): Promise<Preset[]> {
  let names: string[]
  try {
    names = await fs.readdir(presetsDir())
  } catch {
    return []
  }
  const all = await Promise.all(
    names
      .filter((n) => n.endsWith('.json') && !n.startsWith('.'))
      .map(async (n) => {
        try {
          return readPreset(JSON.parse(await fs.readFile(path.join(presetsDir(), n), 'utf8')), n.slice(0, -5))
        } catch {
          return null
        }
      })
  )
  return all.filter((p): p is Preset => p !== null).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

async function write(id: string, preset: Omit<Preset, 'id'>): Promise<Preset> {
  const file = fileOf(id)
  const doc: PresetFile = { name: preset.name, version: PRESET_VERSION, app: 'darkroom', groups: preset.groups, params: preset.params }
  await fs.mkdir(presetsDir(), { recursive: true })
  const tmp = path.join(presetsDir(), `.${id}.${process.pid}.tmp`)
  await fs.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n')
  await fs.rename(tmp, file)
  return { id, ...doc }
}

/** A file name for a new preset: the name made safe, with -2, -3, … when taken */
async function freeId(name: string): Promise<string> {
  const base = name.replace(/[^\w .-]+/g, '').replace(/^[ .]+/, '').trim().slice(0, 60) || 'Preset'
  const taken = new Set(await fs.readdir(presetsDir()).catch(() => [] as string[]))
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`
    if (!taken.has(`${id}.json`)) return id
  }
}

const cleanName = (name: unknown): string => {
  if (typeof name !== 'string' || !name.trim()) throw new Error('The preset needs a name')
  return name.trim().slice(0, 80)
}

/** Saves the chosen groups of `params`. A preset with the same name is replaced. */
export async function savePreset(name: unknown, groups: unknown, params: unknown): Promise<Preset> {
  const clean = cleanName(name)
  const picked = pick(normalizeParams(params), Array.isArray(groups) ? (groups as EditGroup[]) : [])
  if (!picked.groups.length) throw new Error('Choose at least one group')
  const same = (await listPresets()).find((p) => p.name.toLowerCase() === clean.toLowerCase())
  return write(same?.id ?? (await freeId(clean)), { name: clean, version: PRESET_VERSION, ...picked })
}

export async function renamePreset(id: unknown, name: unknown): Promise<Preset> {
  const preset = (await listPresets()).find((p) => p.id === id)
  if (!preset) throw new Error('This preset no longer exists')
  return write(preset.id, { ...preset, name: cleanName(name) })
}

export async function deletePreset(id: unknown): Promise<void> {
  await fs.rm(fileOf(String(id)), { force: true })
}

/** Copies preset files into the presets folder; files that are not presets are skipped. */
export async function importPresets(files: string[]): Promise<{ imported: number; skipped: number }> {
  const names = new Set((await listPresets()).map((p) => p.name.toLowerCase()))
  let imported = 0
  for (const file of files) {
    const preset = await fs
      .readFile(file, 'utf8')
      .then((text) => readPreset(JSON.parse(text), path.parse(file).name))
      .catch(() => null)
    if (!preset) continue
    // An import never replaces a preset the user has: a taken name gets a number
    let name = preset.name
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${preset.name} ${n}`
    names.add(name.toLowerCase())
    await write(await freeId(name), { ...preset, name })
    imported++
  }
  return { imported, skipped: files.length - imported }
}

/**
 * Applies a preset to the sidecars of many photos, at `amount` percent (0–200, as the editor's
 * Amount slider: each photo's own values move toward the preset's); `before` lets the grid undo it.
 */
export async function applyPresetToFiles(id: unknown, files: unknown, amount: unknown = 100): Promise<PresetApplied[]> {
  const t = typeof amount === 'number' && Number.isFinite(amount) ? Math.min(200, Math.max(0, amount)) / 100 : 1
  const preset = (await listPresets()).find((p) => p.id === id)
  if (!preset) throw new Error('This preset no longer exists')
  if (!Array.isArray(files)) return []
  const out: PresetApplied[] = []
  for (const file of files) {
    const before: EditParams | null = await loadEdit(file)
    const edited = await saveEdit(file, applyPresetAmount(before ?? defaultParams(), preset, t))
    out.push({ path: file as string, edited, before })
  }
  return out
}

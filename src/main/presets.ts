import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { defaultParams, normalizeParams, type EditGroup, type EditParams } from '../shared/edits'
import { fromLightroom, readLrtemplateSettings, readXmpSettings, xmpKind } from '../shared/lightroom'
import { applyPresetAmount, cleanGroup, pick, PRESET_VERSION, readPreset, type Preset, type PresetFile } from '../shared/presets'
import type { PresetApplied, PresetImport } from '../shared/types'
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
  const doc: PresetFile = {
    name: preset.name,
    version: PRESET_VERSION,
    app: 'darkroom',
    group: preset.group,
    favorite: preset.favorite,
    groups: preset.groups,
    params: preset.params
  }
  await fs.mkdir(presetsDir(), { recursive: true })
  const tmp = path.join(presetsDir(), `.${id}.${process.pid}.tmp`)
  await fs.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n')
  await fs.rename(tmp, file)
  return { id, ...doc }
}

/** A file name for a new preset: the name made safe, with -2, -3, … when taken */
async function freeId(name: string): Promise<string> {
  const base = name.replace(/[^\w .-]+/g, '').replace(/\s+/g, ' ').replace(/^[ .]+/, '').trim().slice(0, 60) || 'Preset'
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
export async function savePreset(name: unknown, groups: unknown, params: unknown, group: unknown = null): Promise<Preset> {
  const clean = cleanName(name)
  const picked = pick(normalizeParams(params), Array.isArray(groups) ? (groups as EditGroup[]) : [])
  if (!picked.groups.length) throw new Error('Choose at least one group')
  const same = (await listPresets()).find((p) => p.name.toLowerCase() === clean.toLowerCase())
  return write(same?.id ?? (await freeId(clean)), {
    name: clean,
    version: PRESET_VERSION,
    group: cleanGroup(group),
    favorite: same?.favorite ?? false,
    ...picked
  })
}

async function find(id: unknown): Promise<Preset> {
  const preset = (await listPresets()).find((p) => p.id === id)
  if (!preset) throw new Error('This preset no longer exists')
  return preset
}

export async function renamePreset(id: unknown, name: unknown): Promise<Preset> {
  const preset = await find(id)
  return write(preset.id, { ...preset, name: cleanName(name) })
}

export async function setPresetFavorite(id: unknown, favorite: unknown): Promise<Preset> {
  const preset = await find(id)
  return write(preset.id, { ...preset, favorite: favorite === true })
}

export async function setPresetGroup(id: unknown, group: unknown): Promise<Preset> {
  const preset = await find(id)
  return write(preset.id, { ...preset, group: cleanGroup(group) })
}

/** Gives every preset of one group a new group name (an empty name = no group) */
export async function renamePresetGroup(from: unknown, to: unknown): Promise<void> {
  const old = cleanGroup(from)
  const next = cleanGroup(to)
  for (const p of await listPresets()) if (p.group === old && old !== next) await write(p.id, { ...p, group: next })
}

export async function deletePreset(id: unknown): Promise<void> {
  await fs.rm(fileOf(String(id)), { force: true })
}

const PRESET_EXT = new Set(['.json', '.xmp', '.lrtemplate'])
const MAX_IMPORT = 5000

/**
 * The preset files in what was picked: files as they are, folders searched (4 levels deep). A file
 * in a picked folder gets its folder's name as group when it has none (Lightroom Classic kept its
 * preset groups as folders).
 */
async function collect(picked: string[]): Promise<{ file: string; folder: string | null }[]> {
  const out: { file: string; folder: string | null }[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (out.length >= MAX_IMPORT || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory() && depth < 4) await walk(full, depth + 1)
      else if (e.isFile() && PRESET_EXT.has(path.extname(e.name).toLowerCase())) out.push({ file: full, folder: path.basename(dir) })
    }
  }
  for (const p of picked) {
    const stat = await fs.stat(p).catch(() => null)
    if (stat?.isDirectory()) await walk(p, 0)
    else if (stat?.isFile()) out.push({ file: p, folder: null })
  }
  return out
}

type Read = { preset: Omit<Preset, 'id'>; skipped: string[] } | { error: string }

/** One file as a preset: a Darkroom preset, or a Lightroom / Camera Raw preset (approximate) */
async function readAny(file: string, folder: string | null): Promise<Read> {
  const ext = path.extname(file).toLowerCase()
  const text = await fs.readFile(file, 'utf8')
  const base = path.parse(file).name
  if (ext === '.json') {
    const p = readPreset(JSON.parse(text), base)
    if (!p) return { error: 'not a preset' }
    const { id: _id, ...rest } = p
    return { preset: { ...rest, group: rest.group ?? folder }, skipped: [] }
  }
  const settings = ext === '.xmp' ? readXmpSettings(text) : readLrtemplateSettings(text)
  if (!settings) return { error: 'no Lightroom settings' }
  if (ext === '.xmp' && xmpKind(settings) === 'profile') return { error: 'a profile, not a preset' }
  const lr = fromLightroom(settings, base, folder)
  if (!lr) return { error: 'no settings Darkroom has' }
  return {
    preset: { name: lr.name, version: PRESET_VERSION, group: lr.group, favorite: false, groups: lr.groups, params: lr.params },
    skipped: lr.skipped
  }
}

/**
 * Copies presets into the presets folder: Darkroom `.json` presets, and Lightroom / Camera Raw
 * `.xmp` and `.lrtemplate` presets (converted; what Darkroom does not have is counted in `left`).
 */
export async function importPresets(picked: string[]): Promise<PresetImport> {
  const names = new Set((await listPresets()).map((p) => `${p.group ?? ''}\u0000${p.name.toLowerCase()}`))
  const files = await collect(picked)
  const left: Record<string, number> = {}
  const failed: string[] = []
  let imported = 0
  for (const { file, folder } of files) {
    const read = await readAny(file, folder).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }) as Read)
    if ('error' in read) {
      failed.push(`${path.basename(file)}: ${read.error}`)
      continue
    }
    const { preset } = read
    // An import never replaces a preset the user has: a taken name (in the same group) gets a number
    const key = (n: string): string => `${preset.group ?? ''}\u0000${n.toLowerCase()}`
    let name = preset.name
    for (let n = 2; names.has(key(name)); n++) name = `${preset.name} ${n}`
    names.add(key(name))
    await write(await freeId(preset.group ? `${preset.group} - ${name}` : name), { ...preset, name })
    for (const s of read.skipped) left[s] = (left[s] ?? 0) + 1
    imported++
  }
  return { imported, failed, left }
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

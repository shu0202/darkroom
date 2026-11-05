import { normalizeParams, type EditGroup, type EditParams } from './edits'

/**
 * A preset: a named set of whole edit groups. Applying it replaces those groups in a photo's
 * edits and leaves every other group as it is. Saved as JSON, one file per preset.
 */
export const PRESET_VERSION = 1

export interface Preset {
  /** File name without `.json`; unique in the presets folder */
  id: string
  name: string
  version: number
  /** The groups this preset sets, in the order of PRESET_GROUPS */
  groups: EditGroup[]
  /** Only the groups in `groups` */
  params: Partial<EditParams>
}

/** The file as it is written to disk (the id comes from the file name) */
export type PresetFile = Omit<Preset, 'id'> & { app: 'darkroom' }

/** Groups a preset can hold, with the names the save form shows */
export const PRESET_GROUPS: { group: EditGroup; label: string }[] = [
  { group: 'profile', label: 'Profile & LUT' },
  { group: 'whiteBalance', label: 'White Balance' },
  { group: 'tone', label: 'Exposure, Contrast, Brightness' },
  { group: 'light', label: 'Highlights, Shadows, Whites, Blacks' },
  { group: 'curves', label: 'Curve' },
  { group: 'color', label: 'Vibrance & Saturation' },
  { group: 'colorMixer', label: 'Color Mixer' },
  { group: 'pointColor', label: 'Point Color' },
  { group: 'colorBalance', label: 'Color Grading' },
  { group: 'effects', label: 'Grain & Vignette' },
  { group: 'geometry', label: 'Crop & Rotate' }
]

/** Crop and rotation belong to one photo, so the save form leaves them out unless asked */
export const PHOTO_ONLY_GROUPS: readonly EditGroup[] = ['geometry']

const KNOWN = new Set(PRESET_GROUPS.map((g) => g.group))

/** Reads a preset file; null when it is not a preset. Values are clamped like a sidecar's. */
export function readPreset(raw: unknown, id: string): Preset | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const groups = Array.isArray(o.groups) ? o.groups.filter((g): g is EditGroup => KNOWN.has(g as EditGroup)) : []
  if (!groups.length) return null
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 80) : id
  return { id, name, version: typeof o.version === 'number' ? o.version : PRESET_VERSION, ...pick(normalizeParams(o.params), groups) }
}

/** The groups of `params` that a preset keeps, in a fixed order */
export function pick(params: EditParams, groups: readonly EditGroup[]): Pick<Preset, 'groups' | 'params'> {
  const ordered = PRESET_GROUPS.map((g) => g.group).filter((g) => groups.includes(g))
  return { groups: ordered, params: Object.fromEntries(ordered.map((g) => [g, structuredClone(params[g])])) }
}

/** The photo's edits with the preset's groups replaced */
export function applyPreset(params: EditParams, preset: Pick<Preset, 'params'>): EditParams {
  return { ...params, ...structuredClone(preset.params) }
}

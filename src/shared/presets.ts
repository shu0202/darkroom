import { makeCurve } from './curve'
import {
  GRADE_RANGES,
  MAX_CURVE_POINTS,
  normalizeParams,
  type ColorGrading,
  type ColorWheel,
  type CurveChannel,
  type CurvePoint,
  type Curves,
  type EditGroup,
  type EditParams
} from './edits'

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
  /** The group it is listed under (Lightroom's preset groups), or null for none */
  group: string | null
  /** Listed again at the top, under Favorites */
  favorite: boolean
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
  { group: 'detail', label: 'Noise Reduction' },
  { group: 'masks', label: 'Masks' },
  { group: 'geometry', label: 'Crop & Rotate' }
]

/** Crop and rotation belong to one photo, so the save form leaves them out unless asked */
export const PHOTO_ONLY_GROUPS: readonly EditGroup[] = ['geometry', 'masks']

const KNOWN = new Set(PRESET_GROUPS.map((g) => g.group))

/** Reads a preset file; null when it is not a preset. Values are clamped like a sidecar's. */
export function readPreset(raw: unknown, id: string): Preset | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const groups = Array.isArray(o.groups) ? o.groups.filter((g): g is EditGroup => KNOWN.has(g as EditGroup)) : []
  if (!groups.length) return null
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 80) : id
  return {
    id,
    name,
    group: cleanGroup(o.group),
    favorite: o.favorite === true,
    version: typeof o.version === 'number' ? o.version : PRESET_VERSION,
    ...pick(normalizeParams(o.params), groups)
  }
}

/** A group name: trimmed, at most 60 characters; empty = no group */
export function cleanGroup(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim().replace(/\s+/g, ' ').slice(0, 60) : null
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

/**
 * The photo's edits with a preset applied at `amount` (0 = the photo as it was, 1 = the preset,
 * up to 2 = twice the change), like Lightroom's preset Amount slider. Every value in the preset's
 * groups moves from the photo's value toward the preset's; values are clamped to their ranges.
 */
export function applyPresetAmount(base: EditParams, preset: Pick<Preset, 'params'>, amount: number): EditParams {
  if (amount === 1) return applyPreset(base, preset)
  const out: EditParams = { ...base }
  for (const [group, target] of Object.entries(preset.params) as [EditGroup, unknown][]) {
    ;(out as unknown as Record<string, unknown>)[group] = mixGroup(group, base[group], target, amount)
  }
  return normalizeParams(out)
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

function mixGroup(group: EditGroup, base: unknown, target: unknown, t: number): unknown {
  if (t === 0) return base
  switch (group) {
    // Crop, rotation and mask shapes cannot be "half applied"
    case 'geometry':
    case 'masks':
      return target
    case 'curves': {
      const b = base as Curves
      const p = target as Curves
      return Object.fromEntries((Object.keys(p) as CurveChannel[]).map((ch) => [ch, mixCurve(b[ch], p[ch], t)]))
    }
    case 'pointColor': {
      const b = (base as EditParams['pointColor']).points
      const p = (target as EditParams['pointColor']).points
      // Same colors: blend each value. Other colors: the preset's colors, with their changes scaled
      if (b.length === p.length) return { points: p.map((pt, i) => mixValue(b[i], pt, t)) }
      return { points: p.map((pt) => ({ ...pt, hue: pt.hue * t, saturation: pt.saturation * t, luminance: pt.luminance * t })) }
    }
    case 'colorBalance': {
      const b = base as ColorGrading
      const p = target as ColorGrading
      const out = mixValue(b, p, t) as ColorGrading
      for (const r of GRADE_RANGES) out[r] = { ...out[r], hue: mixHue(b[r], p[r], t) }
      return out
    }
    default:
      return mixValue(base, target, t)
  }
}

/** Numbers move from base to target; anything else takes the target's value */
function mixValue(base: unknown, target: unknown, t: number): unknown {
  if (typeof base === 'number' && typeof target === 'number') return lerp(base, target, t)
  if (Array.isArray(base) && Array.isArray(target) && base.length === target.length) return target.map((v, i) => mixValue(base[i], v, t))
  if (base && target && typeof base === 'object' && typeof target === 'object' && !Array.isArray(target)) {
    const b = base as Record<string, unknown>
    return Object.fromEntries(Object.entries(target).map(([k, v]) => [k, k in b ? mixValue(b[k], v, t) : v]))
  }
  return target
}

/** A wheel's hue takes the short way round the circle; a wheel with no tint takes the other's hue */
function mixHue(base: ColorWheel, target: ColorWheel, t: number): number {
  if (base.amount === 0) return target.hue
  if (target.amount === 0) return base.hue
  const d = ((((target.hue - base.hue) % 360) + 540) % 360) - 180
  return (((base.hue + d * t) % 360) + 360) % 360
}

/** Blends two curves along their shape: both are read at the points of either, then mixed */
function mixCurve(base: CurvePoint[], target: CurvePoint[], t: number): CurvePoint[] {
  const fb = makeCurve(base)
  const ft = makeCurve(target)
  let xs = [...new Set([...base, ...target].map((p) => p[0]))].sort((a, b) => a - b).filter((x, i, all) => i === 0 || x - all[i - 1] >= 0.005)
  if (xs.length > MAX_CURVE_POINTS) xs = Array.from({ length: MAX_CURVE_POINTS }, (_, i) => i / (MAX_CURVE_POINTS - 1))
  return xs.map((x) => [x, Math.min(1, Math.max(0, lerp(fb(x), ft(x), t)))])
}

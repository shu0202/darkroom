import { defaultMasks, normalizeMasks, type Masks } from './masks'
import { defaultNegative, normalizeNegative, type Negative } from './negative'

/**
 * Non-destructive edit parameters. Saved as JSON in a hidden folder next to the photo (`.darkroom/<photo>.edit.json`).
 * Groups match preset groups, so a preset can copy one group as a whole.
 */
export const EDIT_VERSION = 1

export interface ColorWheel {
  /** 0–360 degrees */
  hue: number
  /** 0–100: strength of the tint (distance of the wheel handle from the center) */
  amount: number
  /** −100 … +100: brightness of this tonal range; works without a tint */
  luminance: number
}

/** Color grading (Lightroom's Color Grading panel); the sidecar group keeps its first name, colorBalance */
export interface ColorGrading {
  shadows: ColorWheel
  midtones: ColorWheel
  highlights: ColorWheel
  /** Tints the whole photo; Blending and Balance do not change it */
  global: ColorWheel
  /** 0 … 100, default 50: how much the shadow / midtone / highlight ranges overlap */
  blending: number
  /** −100 … +100: moves the split between ranges; positive = more pixels count as highlights */
  balance: number
}

export const GRADE_RANGES = ['shadows', 'midtones', 'highlights', 'global'] as const
export type GradeRange = (typeof GRADE_RANGES)[number]

/** [input, output], both 0–1 in perceptual (gamma) space */
export type CurvePoint = [number, number]

export type CurveChannel = 'rgb' | 'red' | 'green' | 'blue'

/** Tone curves. `rgb` applies to all channels first, then each color channel has its own curve. */
export type Curves = Record<CurveChannel, CurvePoint[]>

export const MAX_CURVE_POINTS = 16

/** Crop rectangle, 0–1 of the rotated, flipped, perspective-corrected and straightened frame (origin top left) */
export interface CropRect {
  x: number
  y: number
  w: number
  h: number
}

export interface Geometry {
  /** Quarter turns clockwise, 0–3 */
  rotate: number
  /** Mirror left–right, after the quarter turns (so it flips what you see) */
  flipH: boolean
  /** Mirror top–bottom, after the quarter turns */
  flipV: boolean
  /** Degrees, −45 … +45, positive = clockwise. The photo zooms in so no empty corners show. */
  straighten: number
  /** −100 … +100: tilts the photo forward / back, to make leaning verticals (buildings) parallel */
  vertical: number
  /** −100 … +100: turns the photo left / right, to make converging horizontals parallel */
  horizontal: number
  crop: CropRect
  /** Locked crop ratio (width / height in pixels), or null for a free crop */
  aspect: number | null
}

/**
 * Bump when the render math changes, so cached edited thumbnails and previews are made again.
 * Main and renderer both use it.
 */
export const RENDER_VERSION = 3

/** The 8 color ranges of the color mixer, in hue order */
export const MIX_RANGES = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const
export type MixRange = (typeof MIX_RANGES)[number]

export interface MixAdjust {
  /** −100 … +100: shifts the range's hue toward its neighbors */
  hue: number
  /** −100 … +100 */
  saturation: number
  /** −100 … +100 */
  luminance: number
}

/** One color picked with the Point Color eyedropper */
export interface PointColor {
  /** The picked color, linear-light RGB 0–1, as it enters the color stage (after tone and curves) */
  color: [number, number, number]
  /** −100 … +100 */
  hue: number
  saturation: number
  luminance: number
  /** 0 … 100: how far from the picked color the change reaches */
  range: number
}

export const MAX_POINT_COLORS = 8

export interface Effects {
  grain: {
    /** 0 … 100 */
    amount: number
    /** 0 … 100: grain size, relative to the photo's long edge (so every output size looks the same) */
    size: number
    /** 0 … 100: 0 = smooth, even grain; 100 = coarse, uneven grain */
    roughness: number
  }
  vignette: {
    /** −100 (darker edges) … +100 (lighter edges); follows the crop */
    amount: number
    /** 0 … 100: how far from the center the fall-off starts */
    midpoint: number
    /** 0 … 100: how soft the fall-off is */
    feather: number
    /** −100 (rectangle) … 0 (oval, follows the frame) … +100 (circle) */
    roundness: number
  }
}

/**
 * Detail panel: classic noise reduction (Lightroom's Noise Reduction sliders, same names and
 * defaults except Color, which Lightroom sets to 25 for RAW files). Off while Luminance and Color are 0.
 */
export interface Detail {
  /** 0 … 100: luminance (grain) noise reduction */
  luminance: number
  /** 0 … 100, default 50: higher keeps more fine detail (and some noise) */
  luminanceDetail: number
  /** 0 … 100, default 0: higher keeps more local contrast in larger shapes */
  luminanceContrast: number
  /** 0 … 100: color noise reduction */
  color: number
  /** 0 … 100, default 50: higher keeps thin color edges (less color bleed, some speckles stay) */
  colorDetail: number
  /** 0 … 100, default 50: higher also removes large, soft color blotches (mottling) */
  smoothness: number
}

/** Base look for RAW files, like Lightroom's Adobe Color / Adobe Neutral; other photos already have one */
export const CAMERA_PROFILES = ['color', 'neutral', 'linear'] as const
/**
 * A built-in profile, or `dcp:<profile name>`: a camera profile (.dcp) that Adobe software installed
 * on this computer, for example "dcp:Adobe Standard" or "dcp:Camera Portrait". By name, so a preset
 * picks the same profile for another camera; a photo whose camera has no such profile shows 'color'.
 */
export type CameraProfile = (typeof CAMERA_PROFILES)[number] | `dcp:${string}`

/** The DCP profile name in a CameraProfile, or null for a built-in one */
export const dcpName = (camera: CameraProfile): string | null => (camera.startsWith('dcp:') ? camera.slice(4) : null)

export interface Profile {
  /** RAW only: the camera's color matrix plus this tone curve (linear = none) */
  camera: CameraProfile
  /** An imported .cube LUT (its id in the LUTs folder), or null */
  lut: string | null
  /** 0 … 200: how strongly the LUT is applied; 100 = as made */
  lutAmount: number
}

export interface EditParams {
  /** Film negative conversion: the first step, before everything else (src/shared/negative.ts) */
  negative: Negative
  profile: Profile
  geometry: Geometry
  whiteBalance: {
    /** −100 (cooler) … +100 (warmer), relative to the photo as shot */
    temperature: number
    /** −100 (green) … +100 (magenta) */
    tint: number
  }
  tone: {
    /** Stops, −5 … +5 */
    exposure: number
    /** −100 … +100 */
    contrast: number
    /** −100 … +100, midtones only */
    brightness: number
  }
  /** Global for now; phase 4 makes Highlights / Shadows edge-aware with the same values */
  light: {
    /** −100 … +100 */
    highlights: number
    shadows: number
    whites: number
    blacks: number
  }
  curves: Curves
  color: {
    /** −100 … +100 */
    saturation: number
    /** −100 … +100, affects muted colors more than saturated ones */
    vibrance: number
  }
  colorBalance: ColorGrading
  colorMixer: Record<MixRange, MixAdjust>
  pointColor: { points: PointColor[] }
  effects: Effects
  detail: Detail
  /** Local adjustments (src/shared/masks.ts) */
  masks: Masks
}

export type EditGroup = keyof EditParams

export interface EditDocument {
  version: number
  app: 'darkroom'
  updatedAt: string
  /** Left out when the photo has no edits and the sidecar only holds a location */
  params?: EditParams
  /**
   * A location set in the Map view; it overrides the photo's EXIF GPS. `null` hides the EXIF
   * location; no field means the EXIF location (if any) is used. Not an edit: it is not part of
   * `params`, so presets, history and the render cache never see it.
   */
  location?: GeoLocation | null
}

export interface GeoLocation {
  /** Degrees, −90 … +90 */
  lat: number
  /** Degrees, −180 … +180 */
  lon: number
}

/** A sidecar's `location` field: a valid location, null (hidden), or undefined (none) */
export function normalizeLocation(raw: unknown): GeoLocation | null | undefined {
  if (raw === null) return null
  if (!raw || typeof raw !== 'object') return undefined
  const { lat, lon } = raw as { lat?: unknown; lon?: unknown }
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return undefined
  // The map can wrap around the world; keep longitudes in −180 … +180
  const wrapped = Math.abs(lon) <= 180 ? lon : ((((lon + 180) % 360) + 360) % 360) - 180
  return { lat: Math.max(-90, Math.min(90, lat)), lon: wrapped }
}

const wheel = (): ColorWheel => ({ hue: 0, amount: 0, luminance: 0 })

export const defaultGrading = (): ColorGrading => ({
  shadows: wheel(),
  midtones: wheel(),
  highlights: wheel(),
  global: wheel(),
  blending: 50,
  balance: 0
})

export const identityCurve = (): CurvePoint[] => [
  [0, 0],
  [1, 1]
]

export const fullCrop = (): CropRect => ({ x: 0, y: 0, w: 1, h: 1 })

export const defaultGeometry = (): Geometry => ({
  rotate: 0,
  flipH: false,
  flipV: false,
  straighten: 0,
  vertical: 0,
  horizontal: 0,
  crop: fullCrop(),
  aspect: null
})

const mixer = (): Record<MixRange, MixAdjust> =>
  Object.fromEntries(MIX_RANGES.map((r) => [r, { hue: 0, saturation: 0, luminance: 0 }])) as Record<MixRange, MixAdjust>

export const defaultEffects = (): Effects => ({
  grain: { amount: 0, size: 25, roughness: 50 },
  vignette: { amount: 0, midpoint: 50, feather: 50, roundness: 0 }
})

export const defaultDetail = (): Detail => ({
  luminance: 0,
  luminanceDetail: 50,
  luminanceContrast: 0,
  color: 0,
  colorDetail: 50,
  smoothness: 50
})

/** Side of the full-size centre patch that Auto noise reduction measures the photo's noise on */
export const NOISE_PATCH_EDGE = 512

/** True when the noise reduction passes run */
export const denoiseOn = (d: Detail): boolean => d.luminance > 0 || d.color > 0

export const defaultProfile = (): Profile => ({ camera: 'color', lut: null, lutAmount: 100 })

export const defaultParams = (): EditParams => ({
  negative: defaultNegative(),
  profile: defaultProfile(),
  geometry: defaultGeometry(),
  whiteBalance: { temperature: 0, tint: 0 },
  tone: { exposure: 0, contrast: 0, brightness: 0 },
  curves: { rgb: identityCurve(), red: identityCurve(), green: identityCurve(), blue: identityCurve() },
  color: { saturation: 0, vibrance: 0 },
  colorBalance: defaultGrading(),
  light: { highlights: 0, shadows: 0, whites: 0, blacks: 0 },
  colorMixer: mixer(),
  pointColor: { points: [] },
  effects: defaultEffects(),
  detail: defaultDetail(),
  masks: defaultMasks()
})

const clamp = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}

const readWheel = (v: unknown): ColorWheel => {
  const w = obj(v)
  return { hue: clamp(w.hue, 0, 360, 0), amount: clamp(w.amount, 0, 100, 0), luminance: clamp(w.luminance, -100, 100, 0) }
}

const round4 = (v: number): number => Math.round(v * 10000) / 10000

/** Sorted points with fixed ends at x = 0 and x = 1; anything invalid becomes the identity curve. */
export function normalizeCurve(raw: unknown): CurvePoint[] {
  if (!Array.isArray(raw)) return identityCurve()
  const pts = raw
    .filter((p): p is [number, number] => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n)))
    .map(([x, y]): CurvePoint => [round4(clamp(x, 0, 1, 0)), round4(clamp(y, 0, 1, 0))])
    .sort((a, b) => a[0] - b[0])
    .filter((p, i, all) => i === 0 || p[0] - all[i - 1][0] >= 0.005)
  if (pts.length < 2) return identityCurve()
  pts[0][0] = 0
  pts[pts.length - 1][0] = 1
  if (pts.length <= MAX_CURVE_POINTS) return pts
  return [...pts.slice(0, MAX_CURVE_POINTS - 1), pts[pts.length - 1]]
}

/** Smallest crop side, as a fraction of the frame */
export const MIN_CROP = 0.02

function readGeometry(raw: unknown): Geometry {
  const g = obj(raw)
  const c = obj(g.crop)
  const w = round4(clamp(c.w, MIN_CROP, 1, 1))
  const h = round4(clamp(c.h, MIN_CROP, 1, 1))
  const aspect = typeof g.aspect === 'number' && Number.isFinite(g.aspect) && g.aspect > 0 ? clamp(g.aspect, 0.1, 10, 1) : null
  return {
    rotate: (((Math.round(clamp(g.rotate, -100, 100, 0)) % 4) + 4) % 4),
    flipH: g.flipH === true,
    flipV: g.flipV === true,
    straighten: round4(clamp(g.straighten, -45, 45, 0)),
    vertical: round4(clamp(g.vertical, -100, 100, 0)),
    horizontal: round4(clamp(g.horizontal, -100, 100, 0)),
    crop: { x: round4(clamp(c.x, 0, 1 - w, 0)), y: round4(clamp(c.y, 0, 1 - h, 0)), w, h },
    aspect
  }
}

/** Fills missing values with defaults and clamps every number to its range. */
export function normalizeParams(raw: unknown): EditParams {
  const p = obj(raw)
  const wb = obj(p.whiteBalance)
  const tone = obj(p.tone)
  const color = obj(p.color)
  const curves = obj(p.curves)
  const cb = obj(p.colorBalance)
  const light = obj(p.light)
  const mix = obj(p.colorMixer)
  const fx = obj(p.effects)
  const grain = obj(fx.grain)
  const vig = obj(fx.vignette)
  const prof = obj(p.profile)
  const det = obj(p.detail)
  return {
    negative: normalizeNegative(p.negative),
    profile: {
      camera:
        (CAMERA_PROFILES as readonly unknown[]).includes(prof.camera) ||
        (typeof prof.camera === 'string' && /^dcp:[^\u0000-\u001f]{1,120}$/.test(prof.camera))
          ? (prof.camera as CameraProfile)
          : 'color',
      lut: typeof prof.lut === 'string' && /^[\w .-]{1,100}$/.test(prof.lut) && !prof.lut.startsWith('.') ? prof.lut : null,
      lutAmount: clamp(prof.lutAmount, 0, 200, 100)
    },
    geometry: readGeometry(p.geometry),
    whiteBalance: { temperature: clamp(wb.temperature, -100, 100, 0), tint: clamp(wb.tint, -100, 100, 0) },
    tone: {
      exposure: clamp(tone.exposure, -5, 5, 0),
      contrast: clamp(tone.contrast, -100, 100, 0),
      brightness: clamp(tone.brightness, -100, 100, 0)
    },
    curves: {
      rgb: normalizeCurve(curves.rgb),
      red: normalizeCurve(curves.red),
      green: normalizeCurve(curves.green),
      blue: normalizeCurve(curves.blue)
    },
    color: { saturation: clamp(color.saturation, -100, 100, 0), vibrance: clamp(color.vibrance, -100, 100, 0) },
    colorBalance: {
      shadows: readWheel(cb.shadows),
      midtones: readWheel(cb.midtones),
      highlights: readWheel(cb.highlights),
      global: readWheel(cb.global),
      blending: clamp(cb.blending, 0, 100, 50),
      balance: clamp(cb.balance, -100, 100, 0)
    },
    light: {
      highlights: clamp(light.highlights, -100, 100, 0),
      shadows: clamp(light.shadows, -100, 100, 0),
      whites: clamp(light.whites, -100, 100, 0),
      blacks: clamp(light.blacks, -100, 100, 0)
    },
    colorMixer: Object.fromEntries(
      MIX_RANGES.map((r) => {
        const m = obj(mix[r])
        return [r, { hue: clamp(m.hue, -100, 100, 0), saturation: clamp(m.saturation, -100, 100, 0), luminance: clamp(m.luminance, -100, 100, 0) }]
      })
    ) as Record<MixRange, MixAdjust>,
    pointColor: {
      points: (Array.isArray(obj(p.pointColor).points) ? (obj(p.pointColor).points as unknown[]) : [])
        .slice(0, MAX_POINT_COLORS)
        .map((raw) => {
          const pc = obj(raw)
          const rgb = Array.isArray(pc.color) ? pc.color : []
          return {
            color: [0, 1, 2].map((i) => round4(clamp(rgb[i], 0, 4, 0))) as [number, number, number],
            hue: clamp(pc.hue, -100, 100, 0),
            saturation: clamp(pc.saturation, -100, 100, 0),
            luminance: clamp(pc.luminance, -100, 100, 0),
            range: clamp(pc.range, 0, 100, 50)
          }
        })
    },
    effects: {
      grain: {
        amount: clamp(grain.amount, 0, 100, 0),
        size: clamp(grain.size, 0, 100, 25),
        roughness: clamp(grain.roughness, 0, 100, 50)
      },
      vignette: {
        amount: clamp(vig.amount, -100, 100, 0),
        midpoint: clamp(vig.midpoint, 0, 100, 50),
        feather: clamp(vig.feather, 0, 100, 50),
        roundness: clamp(vig.roundness, -100, 100, 0)
      }
    },
    detail: {
      luminance: clamp(det.luminance, 0, 100, 0),
      luminanceDetail: clamp(det.luminanceDetail, 0, 100, 50),
      luminanceContrast: clamp(det.luminanceContrast, 0, 100, 0),
      color: clamp(det.color, 0, 100, 0),
      colorDetail: clamp(det.colorDetail, 0, 100, 50),
      smoothness: clamp(det.smoothness, 0, 100, 50)
    },
    masks: normalizeMasks(p.masks)
  }
}

/** Reads a sidecar file's JSON. Unknown or newer versions still load what they can. */
export function readDocument(raw: unknown): EditParams {
  return normalizeParams(obj(raw).params)
}

export function isDefault(p: EditParams): boolean {
  return JSON.stringify(p) === JSON.stringify(defaultParams())
}

export function sameParams(a: EditParams, b: EditParams): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

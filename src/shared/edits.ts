/**
 * Non-destructive edit parameters. Saved as JSON next to the photo (`<photo>.edit.json`).
 * Groups match preset groups, so a preset can copy one group as a whole.
 */
export const EDIT_VERSION = 1

export interface ColorWheel {
  /** 0–360 degrees */
  hue: number
  /** 0–100 */
  amount: number
}

/** [input, output], both 0–1 in perceptual (gamma) space */
export type CurvePoint = [number, number]

export type CurveChannel = 'rgb' | 'red' | 'green' | 'blue'

/** Tone curves. `rgb` applies to all channels first, then each color channel has its own curve. */
export type Curves = Record<CurveChannel, CurvePoint[]>

export const MAX_CURVE_POINTS = 16

/** Crop rectangle, 0–1 of the rotated, flipped and straightened frame (origin top left) */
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
  crop: CropRect
  /** Locked crop ratio (width / height in pixels), or null for a free crop */
  aspect: number | null
}

/**
 * Bump when the render math changes, so cached edited thumbnails and previews are made again.
 * Main and renderer both use it.
 */
export const RENDER_VERSION = 1

export interface EditParams {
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
  curves: Curves
  color: {
    /** −100 … +100 */
    saturation: number
    /** −100 … +100, affects muted colors more than saturated ones */
    vibrance: number
  }
  colorBalance: {
    shadows: ColorWheel
    midtones: ColorWheel
    highlights: ColorWheel
  }
}

export type EditGroup = keyof EditParams

export interface EditDocument {
  version: number
  app: 'darkroom'
  updatedAt: string
  params: EditParams
}

const wheel = (): ColorWheel => ({ hue: 0, amount: 0 })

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
  crop: fullCrop(),
  aspect: null
})

export const defaultParams = (): EditParams => ({
  geometry: defaultGeometry(),
  whiteBalance: { temperature: 0, tint: 0 },
  tone: { exposure: 0, contrast: 0, brightness: 0 },
  curves: { rgb: identityCurve(), red: identityCurve(), green: identityCurve(), blue: identityCurve() },
  color: { saturation: 0, vibrance: 0 },
  colorBalance: { shadows: wheel(), midtones: wheel(), highlights: wheel() }
})

const clamp = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}

const readWheel = (v: unknown): ColorWheel => {
  const w = obj(v)
  return { hue: clamp(w.hue, 0, 360, 0), amount: clamp(w.amount, 0, 100, 0) }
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
  return {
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
      highlights: readWheel(cb.highlights)
    }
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

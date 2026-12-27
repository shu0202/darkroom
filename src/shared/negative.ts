import { makeCurve } from './curve'

/**
 * Film negative conversion (like Negative Lab Pro). Runs first in the pipeline, on the scan as it
 * comes from the file (linear light), so every other tool works on the positive image.
 *
 * Per channel:
 *   s = log10(base / pixel)          negative: density above the clear film (orange mask divided out)
 *   s = log10(pixel)                 slide: log of the transmission
 *   x = (s − lo) / (hi − lo)         auto levels: lo / hi are percentiles of s in the analysis area
 *   x += shadow / highlight colour   crossover correction, strongest at the ends
 *   y = (10^(R·(x − 1)) − 10^−R) / (1 − 10^−R)   back to linear light; R = the scene range in log10
 *   tone profile curve per channel (gamma 2.2 space), then saturation
 *
 * The shader in lib/gl/pipeline.ts ('negative' pass) and convertPixel() below do the same math.
 */

export const NEGATIVE_TYPES = ['none', 'color', 'bw', 'slide'] as const
export type NegativeType = (typeof NEGATIVE_TYPES)[number]

export const TONE_PROFILES = ['neutral', 'frontier', 'noritsu', 'linear'] as const
export type ToneProfile = (typeof TONE_PROFILES)[number]

export type Rgb = [number, number, number]

export interface NegativeLevels {
  /** Per channel: s at the black point (shadows of the scene) */
  lo: Rgb
  /** Per channel: s at the white point */
  hi: Rgb
}

export interface Negative {
  type: NegativeType
  /** Colour of the clear film (orange mask), linear light 0–1, as it comes from the file; null = not set */
  base: Rgb | null
  /** Auto levels; null = not measured yet (the photo shows the plain scan) */
  levels: NegativeLevels | null
  /** 0 … 2 %: pixels clipped to black per channel */
  blackClip: number
  /** 0 … 2 %: pixels clipped to white per channel */
  whiteClip: number
  /** 0 … 25 %: frame border (rebate, sprocket holes) left out of the levels, on each side */
  border: number
  profile: ToneProfile
  /** −100 (cool) … +100 (warm): colour of the shadows after conversion */
  shadows: number
  /** −100 (cool) … +100 (warm): colour of the highlights after conversion */
  highlights: number
  /** Uses the roll's film base and levels (the folder's roll file) */
  roll: boolean
}

export const defaultNegative = (): Negative => ({
  type: 'none',
  base: null,
  levels: null,
  blackClip: 0.1,
  whiteClip: 0.05,
  border: 5,
  profile: 'neutral',
  shadows: 0,
  highlights: 0,
  roll: false
})

/** Contrast of the film: how many log10 units of density per log10 unit of scene light */
const GAMMA: Record<Exclude<NegativeType, 'none'>, number> = { color: 0.6, bw: 0.65, slide: 1 }

/**
 * Scene range in log10 units between the black and white points. A negative's levels already mark
 * the scene's black and white, so its range stays in a normal print range (about 4 to 7 stops);
 * a wider one (edge print or a dense patch) would turn the midtones black. A slide is plain
 * transmission: its own span (gamma 1), up to about 11 stops.
 */
export function sceneRange(type: NegativeType, levels: NegativeLevels): number {
  if (type === 'none') return 2
  const span = (levels.hi[0] - levels.lo[0] + levels.hi[1] - levels.lo[1] + levels.hi[2] - levels.lo[2]) / 3
  return type === 'slide' ? Math.min(3.5, Math.max(1, span)) : Math.min(2.2, Math.max(1.2, span / GAMMA[type]))
}

/** Built-in look of each tone profile, in gamma 2.2 space; shadow / highlight colour adds to the user's */
export const PROFILE_LOOKS: Record<ToneProfile, { label: string; curve: [number, number][] | null; saturation: number; shadows: number; highlights: number }> = {
  neutral: { label: 'Neutral', curve: [[0, 0], [0.25, 0.225], [0.5, 0.5], [0.75, 0.775], [1, 1]], saturation: 1, shadows: 0, highlights: 0 },
  // Lab-scanner styles: contrast and colour in the spirit of those scanners, not measured copies
  frontier: { label: 'Frontier-like', curve: [[0, 0], [0.2, 0.155], [0.5, 0.52], [0.8, 0.86], [1, 1]], saturation: 1.12, shadows: -12, highlights: 10 },
  noritsu: { label: 'Noritsu-like', curve: [[0, 0.015], [0.25, 0.235], [0.5, 0.5], [0.75, 0.765], [1, 0.99]], saturation: 1.04, shadows: 0, highlights: 3 },
  linear: { label: 'Linear', curve: null, saturation: 1, shadows: 0, highlights: 0 }
}

/** Largest shift of x by the shadow / highlight colour at ±100 */
const CROSSOVER = 0.08

/** Warm (+) / cool (−) as a per-channel shift in x */
export const warmth = (amount: number): Rgb => {
  const k = (amount / 100) * CROSSOVER
  return [k, k * 0.1, -k]
}

/** A tone profile curve as a 256-entry table (gamma 2.2 space), for the GPU and convertPixel() */
export const PROFILE_TABLE = 256
export function profileTable(profile: ToneProfile): Float32Array {
  const points = PROFILE_LOOKS[profile].curve ?? [[0, 0], [1, 1]]
  const curve = makeCurve(points)
  const out = new Float32Array(PROFILE_TABLE)
  for (let i = 0; i < PROFILE_TABLE; i++) out[i] = curve(i / (PROFILE_TABLE - 1))
  return out
}

/** True when the conversion changes the photo (a type is chosen and levels were measured) */
export const isConverting = (n: Negative): boolean => n.type !== 'none' && n.levels !== null && (n.type === 'slide' || n.base !== null)

/** Everything the shader needs, worked out once */
export interface NegativeSetup {
  mode: 0 | 1 | 2 | 3
  base: Rgb
  lo: Rgb
  hi: Rgb
  range: number
  shadows: Rgb
  highlights: Rgb
  saturation: number
}

export function negativeSetup(n: Negative): NegativeSetup {
  const on = isConverting(n)
  const look = PROFILE_LOOKS[n.profile]
  const levels = n.levels ?? { lo: [0, 0, 0], hi: [1, 1, 1] }
  return {
    mode: !on ? 0 : n.type === 'color' ? 1 : n.type === 'bw' ? 2 : 3,
    base: n.base ?? [1, 1, 1],
    lo: levels.lo,
    // A channel with no spread would divide by zero
    hi: levels.hi.map((h, i) => Math.max(h, levels.lo[i] + 0.01)) as Rgb,
    range: on ? sceneRange(n.type, levels) : 2,
    shadows: warmth(n.shadows + look.shadows),
    highlights: warmth(n.highlights + look.highlights),
    saturation: n.type === 'bw' ? 0 : look.saturation
  }
}

const LUMA: Rgb = [0.2126, 0.7152, 0.0722]

/** s of one channel value (see the top of this file) */
const signal = (mode: number, base: number, v: number): number =>
  mode === 3 ? Math.log10(Math.max(v, 1e-6)) : Math.log10(base / Math.max(v, 1e-6))

/**
 * One pixel through the conversion, on the CPU (roll sheet previews, profile thumbnails).
 * Same math as the shader. `table` is profileTable(n.profile).
 */
export function convertPixel(setup: NegativeSetup, table: Float32Array | null, rgb: Rgb): Rgb {
  if (setup.mode === 0) return rgb
  const x: Rgb = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const s = signal(setup.mode, setup.base[c], rgb[c])
    x[c] = (s - setup.lo[c]) / (setup.hi[c] - setup.lo[c])
  }
  if (setup.mode === 2) {
    const m = (x[0] + x[1] + x[2]) / 3
    x[0] = x[1] = x[2] = m
  }
  const k = Math.pow(10, -setup.range)
  const y: Rgb = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const t = Math.min(1.2, Math.max(-0.2, x[c]))
    const lo = Math.max(1 - t, 0)
    const hi = Math.max(t, 0)
    const xc = t + setup.shadows[c] * lo * lo + setup.highlights[c] * hi * hi
    y[c] = Math.max(0, (Math.pow(10, setup.range * (xc - 1)) - k) / (1 - k))
    // Above white the curve does not reach; those values stay for Highlights / Whites to recover
    if (table && y[c] <= 1) {
      const at = Math.pow(y[c], 1 / 2.2) * (PROFILE_TABLE - 1)
      const i = Math.min(PROFILE_TABLE - 2, Math.floor(at))
      const q = table[i] + (table[i + 1] - table[i]) * (at - i)
      y[c] = Math.pow(Math.max(q, 0), 2.2)
    }
  }
  const l = LUMA[0] * y[0] + LUMA[1] * y[1] + LUMA[2] * y[2]
  return y.map((v) => Math.max(0, l + (v - l) * setup.saturation)) as Rgb
}

/** A scan at a small size: linear RGB 0–1, top row first (EditPipeline.analysisImage()) */
export interface ScanImage {
  width: number
  height: number
  data: Float32Array
}

/**
 * The light level of the scan: per channel, the brightest values (sprocket holes and gaps between
 * frames let all of the light through). Every pixel near it in all channels is plain light, not film.
 */
function lightLevel(img: ScanImage): Rgb {
  const n = img.width * img.height
  const step = Math.max(1, Math.floor(n / 50000))
  const out: Rgb = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const v: number[] = []
    for (let i = 0; i < n; i += step) v.push(img.data[i * 3 + c])
    v.sort((a, b) => a - b)
    out[c] = v[Math.min(v.length - 1, Math.floor(v.length * 0.999))]
  }
  return out
}

/** Light: within 8 % of the light level in every channel. Void: black in some channel (nothing to measure) */
const isLight = (r: number, g: number, b: number, l: Rgb): boolean => r >= 0.92 * l[0] && g >= 0.92 * l[1] && b >= 0.92 * l[2]
/** Outer band of a scan where the clear film border is looked for first */
const EDGE_BAND = 0.12
/** log10 units a pixel may be thinner than the film base before it does not count as film (noise allowance) */
const THINNER = 0.06

const isVoid = (r: number, g: number, b: number): boolean => Math.min(r, g, b) < 0.0005

/**
 * The clear film colour, found automatically: the brightest pixels that are not plain light.
 * Without a film border, the brightest image parts are the nearest to the clear film.
 */
export function detectBase(img: ScanImage): Rgb {
  const n = img.width * img.height
  let light = lightLevel(img)
  // Light through holes is about neutral; when the brightest part is coloured (an orange mask), it is
  // the film itself (a scan without holes or gaps), so nothing counts as plain light
  if (Math.min(...light) < 0.8 * Math.max(...light)) light = [Infinity, Infinity, Infinity]
  // Luminance of each film pixel; −1 = not film. The same 32-bit values are sorted and compared.
  const lum = new Float32Array(n)
  let kept = 0
  for (let i = 0; i < n; i++) {
    const r = img.data[i * 3]
    const g = img.data[i * 3 + 1]
    const b = img.data[i * 3 + 2]
    if (isLight(r, g, b, light) || isVoid(r, g, b)) lum[i] = -1
    else {
      lum[i] = LUMA[0] * r + LUMA[1] * g + LUMA[2] * b
      kept++
    }
  }
  if (!kept) return light.map(round4) as Rgb
  // The clear film (rebate, gaps between frames) is at the edges of a scan: look there first, in an
  // outer band of EDGE_BAND on each side. A scan cropped to the image has no such film; then the
  // whole scan counts.
  const band = (i: number): boolean => {
    const x = i % img.width
    const y = Math.floor(i / img.width)
    const bx = img.width * EDGE_BAND
    const by = img.height * EDGE_BAND
    return x < bx || x >= img.width - bx || y < by || y >= img.height - by
  }
  let inBand = 0
  for (let i = 0; i < n; i++) if (lum[i] >= 0 && band(i)) inBand++
  if (inBand >= 50) for (let i = 0; i < n; i++) if (lum[i] >= 0 && !band(i)) lum[i] = -1
  const films = inBand >= 50 ? inBand : kept
  // A large, even area: the most common colour among the brightest film pixels there. Thin bright
  // things (edges of holes, dust) are few, so they do not win.
  const sorted = lum.slice().sort()
  const cut = sorted[n - films + Math.floor(films * 0.7)]
  const BINS = 12
  const bin = (i: number): number => {
    let k = 0
    for (let c = 0; c < 3; c++) k = k * BINS + Math.min(BINS - 1, Math.floor(Math.min(1, Math.max(0, img.data[i * 3 + c])) * BINS))
    return k
  }
  const votes = new Map<number, number>()
  for (let i = 0; i < n; i++) if (lum[i] >= 0 && lum[i] >= cut) votes.set(bin(i), (votes.get(bin(i)) ?? 0) + 1)
  let best = -1
  let most = 0
  for (const [k, v] of votes) if (v > most) [best, most] = [k, v]
  const sum = [0, 0, 0]
  let count = 0
  for (let i = 0; i < n; i++) {
    if (lum[i] < 0 || lum[i] < cut || bin(i) !== best) continue
    for (let c = 0; c < 3; c++) sum[c] += img.data[i * 3 + c]
    count++
  }
  return sum.map((s) => round4(s / Math.max(1, count))) as Rgb
}

/** The average colour of a square of `size` pixels around (u, v) (0–1, origin top left), and how even it is */
export function sampleArea(img: ScanImage, u: number, v: number, size = 9): { color: Rgb; even: boolean } {
  const half = Math.floor(size / 2)
  const cx = Math.round(u * (img.width - 1))
  const cy = Math.round(v * (img.height - 1))
  const sum = [0, 0, 0]
  const sq = [0, 0, 0]
  let count = 0
  for (let y = cy - half; y <= cy + half; y++) {
    if (y < 0 || y >= img.height) continue
    for (let x = cx - half; x <= cx + half; x++) {
      if (x < 0 || x >= img.width) continue
      for (let c = 0; c < 3; c++) {
        const val = img.data[(y * img.width + x) * 3 + c]
        sum[c] += val
        sq[c] += val * val
      }
      count++
    }
  }
  const mean = sum.map((s) => s / Math.max(1, count)) as Rgb
  // Even: every channel varies less than 6 % of its mean (no image detail, dust or edge in the square)
  const even = mean.every((m, c) => Math.sqrt(Math.max(0, sq[c] / Math.max(1, count) - m * m)) <= 0.06 * Math.max(m, 0.02))
  return { color: mean.map(round4) as Rgb, even }
}

/** s of every pixel inside the analysis area, per channel, sorted */
export function signals(img: ScanImage, n: Pick<Negative, 'type' | 'base' | 'border'>, all = false): [Float32Array, Float32Array, Float32Array] {
  const mode = n.type === 'slide' ? 3 : 1
  const base = n.base ?? [1, 1, 1]
  const bx = Math.round((img.width * n.border) / 100)
  const by = Math.round((img.height * n.border) / 100)
  const x0 = Math.min(bx, img.width - 1)
  const y0 = Math.min(by, img.height - 1)
  const x1 = Math.max(x0 + 1, img.width - bx)
  const y1 = Math.max(y0 + 1, img.height - by)
  const count = (x1 - x0) * (y1 - y0)
  const out: [Float32Array, Float32Array, Float32Array] = [new Float32Array(count), new Float32Array(count), new Float32Array(count)]
  // Plain light (holes, gaps) and black (backdrop) are not film: they would set the end points
  const light = lightLevel(img)
  let i = 0
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const p = (y * img.width + x) * 3
      const r = img.data[p]
      const g = img.data[p + 1]
      const b = img.data[p + 2]
      if (!all && (isVoid(r, g, b) || (mode !== 3 && isLight(r, g, b, light)))) continue
      const sr = signal(mode, base[0], r)
      const sg = signal(mode, base[1], g)
      const sb = signal(mode, base[2], b)
      // A negative is nowhere thinner than its clear film: such pixels are light around holes or
      // the frame (half lit), not image
      if (!all && mode !== 3 && Math.min(sr, sg, sb) < -THINNER) continue
      out[0][i] = sr
      out[1][i] = sg
      out[2][i] = sb
      i++
    }
  // Most of the area thinner than the base means the base is wrong; then every pixel counts
  if (i < count * 0.3 && !all) return signals(img, n, true)
  const kept = out.map((ch) => ch.slice(0, i).sort()) as [Float32Array, Float32Array, Float32Array]
  return kept
}

const at = (sorted: Float32Array, fraction: number): number =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(fraction * (sorted.length - 1))))]

/** Auto black / white points per channel, with the clipping of `n` */
export function measureLevels(img: ScanImage, n: Pick<Negative, 'type' | 'base' | 'border' | 'blackClip' | 'whiteClip'>): NegativeLevels {
  return levelsOf(signals(img, n), n)
}

/** Auto black / white points from signals() made earlier (sliders move the clipping without sorting again) */
export function levelsOf(s: [Float32Array, Float32Array, Float32Array], n: Pick<Negative, 'blackClip' | 'whiteClip'>): NegativeLevels {
  const lo = s.map((ch) => round4(at(ch, n.blackClip / 100))) as Rgb
  const hi = s.map((ch, c) => round4(Math.max(at(ch, 1 - n.whiteClip / 100), lo[c] + 0.01))) as Rgb
  return { lo, hi }
}

/** Histogram of x (0–1 = black to white point) per channel, for the Levels graph */
export function levelsHistogram(s: [Float32Array, Float32Array, Float32Array], n: Negative, bins = 128): [Uint32Array, Uint32Array, Uint32Array] | null {
  if (!n.levels || n.type === 'none') return null
  const out: [Uint32Array, Uint32Array, Uint32Array] = [new Uint32Array(bins), new Uint32Array(bins), new Uint32Array(bins)]
  for (let c = 0; c < 3; c++) {
    const lo = n.levels.lo[c]
    const span = Math.max(0.01, n.levels.hi[c] - lo)
    // The graph shows a little past each end, so clipping shows as a spike at the edge
    for (const v of s[c]) {
      const x = (v - lo) / span
      const b = Math.round(((x + 0.1) / 1.2) * (bins - 1))
      out[c][Math.min(bins - 1, Math.max(0, b))]++
    }
  }
  return out
}

/**
 * Per channel: how far apart the colours of two film bases are, as a fraction (0.07 = 7 %). Brightness
 * is divided out: a scan made with a little more light only makes the frame brighter after a sync,
 * while a base of another colour (another film, other light) gives it a colour cast.
 */
export const baseDifference = (a: Rgb, b: Rgb): Rgb => {
  const ma = (a[0] + a[1] + a[2]) / 3
  const mb = (b[0] + b[1] + b[2]) / 3
  return a.map((v, i) => v / Math.max(1e-6, ma) / Math.max(1e-6, b[i] / Math.max(1e-6, mb)) - 1) as Rgb
}

/** Median of each channel of a list of levels */
export function medianLevels(all: NegativeLevels[]): NegativeLevels | null {
  if (!all.length) return null
  const med = (values: number[]): number => {
    const s = [...values].sort((a, b) => a - b)
    const m = Math.floor(s.length / 2)
    return round4(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2)
  }
  const pick = (key: 'lo' | 'hi'): Rgb => [0, 1, 2].map((c) => med(all.map((l) => l[key][c]))) as Rgb
  return { lo: pick('lo'), hi: pick('hi') }
}

const round4 = (v: number): number => Math.round(v * 10000) / 10000

const clamp = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback

const readRgb = (v: unknown, min: number, max: number): Rgb | null =>
  Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x))
    ? (v.map((x: number) => round4(Math.min(max, Math.max(min, x)))) as Rgb)
    : null

/** Reads a sidecar's (or roll file's) negative group; anything invalid gets its default */
export function normalizeNegative(raw: unknown): Negative {
  const d = defaultNegative()
  const n = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const lv = n.levels && typeof n.levels === 'object' ? (n.levels as Record<string, unknown>) : null
  const lo = lv ? readRgb(lv.lo, -2, 6) : null
  const hi = lv ? readRgb(lv.hi, -2, 6) : null
  return {
    type: (NEGATIVE_TYPES as readonly unknown[]).includes(n.type) ? (n.type as NegativeType) : d.type,
    base: readRgb(n.base, 1e-4, 4),
    levels: lo && hi ? { lo, hi } : null,
    blackClip: clamp(n.blackClip, 0, 2, d.blackClip),
    whiteClip: clamp(n.whiteClip, 0, 2, d.whiteClip),
    border: clamp(n.border, 0, 25, d.border),
    profile: (TONE_PROFILES as readonly unknown[]).includes(n.profile) ? (n.profile as ToneProfile) : d.profile,
    shadows: clamp(n.shadows, -100, 100, 0),
    highlights: clamp(n.highlights, -100, 100, 0),
    roll: n.roll === true
  }
}

/** What a roll shares: one film base and one set of levels for every frame (kept in the folder's roll file) */
export interface RollSettings {
  type: Exclude<NegativeType, 'none'>
  base: Rgb | null
  levels: NegativeLevels
  blackClip: number
  whiteClip: number
  border: number
  /** File name of the frame the base came from */
  reference: string
  /** 'reference' = levels of the reference frame; 'median' = median of the synced frames */
  levelsFrom: 'reference' | 'median'
}

/** The roll file's name in the folder */
export const ROLL_FILE = 'darkroom-roll.json'

export function normalizeRoll(raw: unknown): RollSettings | null {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!r) return null
  const n = normalizeNegative(r)
  if (n.type === 'none' || !n.levels) return null
  return {
    type: n.type,
    base: n.base,
    levels: n.levels,
    blackClip: n.blackClip,
    whiteClip: n.whiteClip,
    border: n.border,
    reference: typeof r.reference === 'string' ? r.reference.slice(0, 255) : '',
    levelsFrom: r.levelsFrom === 'median' ? 'median' : 'reference'
  }
}

/** A frame's negative group with the roll's settings (its own profile and colour stay) */
export const withRoll = (n: Negative, roll: RollSettings): Negative => ({
  ...n,
  type: roll.type,
  base: roll.base,
  levels: roll.levels,
  blackClip: roll.blackClip,
  whiteClip: roll.whiteClip,
  border: roll.border,
  roll: true
})

/** True when the frame already uses exactly the roll's settings */
export const matchesRoll = (n: Negative, roll: RollSettings): boolean =>
  n.roll && JSON.stringify(withRoll(n, roll)) === JSON.stringify(n)

/** Film type and tone profile a film stock label starts with */
export function stockStart(stockId: string | undefined): { type: Exclude<NegativeType, 'none'>; profile: ToneProfile } {
  const id = stockId ?? ''
  if (id === 'tri-x-400' || id === 'hp5-plus' || id === 'double-x') return { type: 'bw', profile: 'neutral' }
  if (id.startsWith('portra') || id.startsWith('ektar')) return { type: 'color', profile: 'frontier' }
  if (id.startsWith('cinestill') || id.startsWith('vision3') || id.startsWith('eterna') || id === 'reala-500d') return { type: 'color', profile: 'neutral' }
  if (id) return { type: 'color', profile: 'noritsu' }
  return { type: 'color', profile: 'neutral' }
}

/** A scan for display: linear values encoded to sRGB, as an 8-bit RGBA buffer */
export function encodeSrgb(rgb: Rgb): Rgb {
  return rgb.map((v) => {
    const c = Math.min(1, Math.max(0, v))
    return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055))
  }) as Rgb
}

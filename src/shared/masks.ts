/**
 * Masks: local adjustments, like Lightroom's Masking panel. A mask is a list of components (linear
 * gradient, radial gradient, brush, subject) combined in order, and one set of adjustments that applies
 * where the mask is. Coordinates are fractions of the source photo (0–1, origin top left, before
 * crop and rotation), so a mask stays on the subject when the photo is cropped or turned.
 */

export const MAX_MASKS = 16
export const MAX_COMPONENTS = 8
/** Brush components per mask: each is one texture in the mask pass */
export const MAX_BRUSHES = 4
const MAX_STROKES = 400
const MAX_POINTS = 4000

/** Add: the component adds to the mask so far; subtract: it is cut out of it */
export type MaskMode = 'add' | 'subtract'

/** Full effect at (x0, y0), none at (x1, y1); a smooth change in between, along that direction */
export interface LinearComponent {
  id: string
  kind: 'linear'
  mode: MaskMode
  invert: boolean
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Full effect inside the ellipse's inner part, fading to none at its edge */
export interface RadialComponent {
  id: string
  kind: 'radial'
  mode: MaskMode
  /** true = outside the ellipse */
  invert: boolean
  cx: number
  cy: number
  /** Half axes, as fractions of the photo's width and height */
  rx: number
  ry: number
  /** Degrees, clockwise */
  angle: number
  /** 0 … 100: how much of the radius fades */
  feather: number
}

export interface BrushStroke {
  /** Diameter, as a fraction of the photo's long edge */
  size: number
  /** 0 … 100: how much of the radius fades */
  feather: number
  /** 0 … 100: how much each dab adds (low flow builds up slowly) */
  flow: number
  /** true = erases from this brush component */
  erase: boolean
  /** x0, y0, x1, y1, … as fractions of the photo */
  points: number[]
}

export interface BrushComponent {
  id: string
  kind: 'brush'
  mode: MaskMode
  invert: boolean
  strokes: BrushStroke[]
}

/**
 * The main people, animals or things in the photo, found by the app. The mask itself is not in the
 * edits: each photo gets its own (src/main/subject.ts), so a preset with a Subject works on any photo.
 */
export interface SubjectComponent {
  id: string
  kind: 'subject'
  mode: MaskMode
  invert: boolean
}

export type MaskComponent = LinearComponent | RadialComponent | BrushComponent | SubjectComponent
/** The kinds that are drawn on the photo with a drag */
export type DrawnKind = Exclude<MaskComponent['kind'], 'subject'>

/** What a mask changes where it is; 0 = no change */
export interface LocalAdjust {
  /** −100 … +100 */
  temperature: number
  tint: number
  /** Stops, −4 … +4 */
  exposure: number
  /** −100 … +100 */
  contrast: number
  highlights: number
  shadows: number
  whites: number
  blacks: number
  saturation: number
}

export interface Mask {
  id: string
  name: string
  visible: boolean
  /** 0 … 200 %: scales every adjustment, like Lightroom's mask Amount */
  amount: number
  components: MaskComponent[]
  adjust: LocalAdjust
}

/** The sidecar group */
export interface Masks {
  list: Mask[]
}

export const LOCAL_ADJUST_KEYS = ['temperature', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'saturation'] as const

export const defaultAdjust = (): LocalAdjust => ({
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  saturation: 0
})

export const defaultMasks = (): Masks => ({ list: [] })

/** A short random id (masks and components are found by id, not by their place in the list) */
export const newId = (): string => Math.random().toString(36).slice(2, 10)

const clamp = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const r4 = (v: number): number => Math.round(v * 10000) / 10000
const id = (v: unknown): string => (typeof v === 'string' && /^[\w-]{1,24}$/.test(v) ? v : newId())
const mode = (v: unknown): MaskMode => (v === 'subtract' ? 'subtract' : 'add')
/** Positions may be a little outside the photo (a gradient can start off the edge) */
const pos = (v: unknown, fallback: number): number => r4(clamp(v, -2, 3, fallback))

function readComponent(raw: unknown): MaskComponent | null {
  const c = obj(raw)
  const base = { id: id(c.id), mode: mode(c.mode), invert: c.invert === true }
  if (c.kind === 'linear') {
    return { ...base, kind: 'linear', x0: pos(c.x0, 0.5), y0: pos(c.y0, 0.3), x1: pos(c.x1, 0.5), y1: pos(c.y1, 0.7) }
  }
  if (c.kind === 'radial') {
    return {
      ...base,
      kind: 'radial',
      cx: pos(c.cx, 0.5),
      cy: pos(c.cy, 0.5),
      rx: r4(clamp(c.rx, 0.005, 3, 0.25)),
      ry: r4(clamp(c.ry, 0.005, 3, 0.25)),
      angle: r4(clamp(c.angle, -360, 360, 0)),
      feather: clamp(c.feather, 0, 100, 50)
    }
  }
  if (c.kind === 'brush') {
    let points = 0
    const strokes: BrushStroke[] = []
    for (const s of Array.isArray(c.strokes) ? c.strokes.slice(0, MAX_STROKES) : []) {
      const st = obj(s)
      const pts = (Array.isArray(st.points) ? st.points : []).filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      const even = pts.slice(0, pts.length - (pts.length % 2)).slice(0, Math.max(0, (MAX_POINTS - points) * 2))
      if (!even.length) continue
      points += even.length / 2
      strokes.push({
        size: r4(clamp(st.size, 0.002, 0.5, 0.05)),
        feather: clamp(st.feather, 0, 100, 50),
        flow: clamp(st.flow, 1, 100, 100),
        erase: st.erase === true,
        points: even.map((n) => r4(clamp(n, -1, 2, 0)))
      })
    }
    return { ...base, kind: 'brush', strokes }
  }
  if (c.kind === 'subject') return { ...base, kind: 'subject' }
  return null
}

/** Fills missing values with defaults and clamps every number; unknown components are dropped */
export function normalizeMasks(raw: unknown): Masks {
  const list = Array.isArray(obj(raw).list) ? (obj(raw).list as unknown[]) : []
  return {
    list: list.slice(0, MAX_MASKS).map((m, i) => {
      const o = obj(m)
      const a = obj(o.adjust)
      const components = (Array.isArray(o.components) ? o.components : []).map(readComponent).filter((c): c is MaskComponent => c !== null)
      let brushes = 0
      return {
        id: id(o.id),
        name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 40) : `Mask ${i + 1}`,
        visible: o.visible !== false,
        amount: clamp(o.amount, 0, 200, 100),
        components: components
          .filter((c) => c.kind !== 'brush' || ++brushes <= MAX_BRUSHES)
          .slice(0, MAX_COMPONENTS),
        adjust: Object.fromEntries(
          LOCAL_ADJUST_KEYS.map((k) => [k, k === 'exposure' ? clamp(a[k], -4, 4, 0) : clamp(a[k], -100, 100, 0)])
        ) as unknown as LocalAdjust
      }
    })
  }
}

/** True when a mask needs the photo's subject mask */
export const usesSubject = (masks: Masks | undefined): boolean => !!masks?.list.some((m) => m.components.some((c) => c.kind === 'subject'))

/** A mask that changes nothing (hidden, no components, or no adjustments) is skipped by the pipeline */
export const maskActive = (m: Mask): boolean =>
  m.visible && m.amount > 0 && m.components.length > 0 && LOCAL_ADJUST_KEYS.some((k) => m.adjust[k] !== 0)

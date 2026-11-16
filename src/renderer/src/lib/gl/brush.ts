import type { BrushComponent, BrushStroke } from '../../../../shared/masks'

// Brush mask components, drawn as soft dabs on a canvas (alpha = coverage). The canvas has a fixed
// size for the photo's shape (BRUSH_EDGE on the long side), so the proxy, thumbnails and export use
// the same brush mask; brushes are soft, so its resolution is enough. The GPU samples it smoothly.

export const BRUSH_EDGE = 1024

type Canvas = OffscreenCanvas

interface Cached {
  /** Key of every stroke but the last one, and the canvas with only those strokes */
  prefixKey: string
  prefix: Canvas
}

const cache = new Map<string, Cached>()

/** A cheap hash of a stroke's numbers, so a change anywhere makes a new key */
function strokeKey(s: BrushStroke): string {
  let h = 2166136261
  for (const n of s.points) h = Math.imul(h ^ Math.round(n * 1e4), 16777619)
  return `${s.size},${s.feather},${s.flow},${s.erase ? 1 : 0},${s.points.length},${h >>> 0}`
}

/** Key of the whole component at a canvas size: the pipeline uploads the texture again only when it changes */
export const brushKey = (c: BrushComponent, w: number, h: number): string => `${w}x${h}|${c.strokes.map(strokeKey).join(';')}`

export function brushSize(srcW: number, srcH: number): [number, number] {
  const k = BRUSH_EDGE / Math.max(srcW, srcH)
  return [Math.max(1, Math.round(srcW * k)), Math.max(1, Math.round(srcH * k))]
}

/**
 * One stroke: dabs along the path at full strength on a scratch canvas (lighten: overlapping dabs do
 * not add up), then that coverage is added to the mask at the stroke's flow (or erased from it).
 */
function drawStroke(ctx: OffscreenCanvasRenderingContext2D, s: BrushStroke, w: number, h: number): void {
  const scratch = new OffscreenCanvas(w, h)
  const g = scratch.getContext('2d')!
  g.globalCompositeOperation = 'lighten'
  const r = Math.max(0.5, (s.size * Math.max(w, h)) / 2)
  const inner = r * (1 - s.feather / 100)
  const dab = (x: number, y: number): void => {
    const grad = g.createRadialGradient(x, y, Math.min(inner, r - 0.01), x, y, r)
    grad.addColorStop(0, 'rgba(255,255,255,1)')
    grad.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = grad
    g.beginPath()
    g.arc(x, y, r, 0, Math.PI * 2)
    g.fill()
  }
  const step = Math.max(0.5, r * 0.2)
  const p = s.points
  let px = p[0] * w
  let py = p[1] * h
  dab(px, py)
  for (let i = 2; i + 1 < p.length; i += 2) {
    const x = p[i] * w
    const y = p[i + 1] * h
    const d = Math.hypot(x - px, y - py)
    for (let t = step; t <= d; t += step) dab(px + ((x - px) * t) / d, py + ((y - py) * t) / d)
    px = x
    py = y
  }
  ctx.globalAlpha = s.flow / 100
  ctx.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over'
  ctx.drawImage(scratch, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
}

/**
 * The component's coverage as a canvas (alpha). While a stroke is drawn only its last stroke
 * changes, so the strokes before it are kept as a ready canvas and only the last one is drawn again.
 */
export function brushCanvas(c: BrushComponent, srcW: number, srcH: number): Canvas {
  const [w, h] = brushSize(srcW, srcH)
  const before = c.strokes.slice(0, -1)
  const prefixKey = `${w}x${h}|${before.map(strokeKey).join(';')}`
  let cached = cache.get(c.id)
  if (!cached || cached.prefixKey !== prefixKey) {
    const prefix = new OffscreenCanvas(w, h)
    const pctx = prefix.getContext('2d')!
    for (const s of before) drawStroke(pctx, s, w, h)
    cached = { prefixKey, prefix }
    cache.set(c.id, cached)
    // A photo's brushes are few; forget the oldest so long sessions do not grow
    if (cache.size > 32) cache.delete(cache.keys().next().value!)
  }
  const out = new OffscreenCanvas(w, h)
  const ctx = out.getContext('2d')!
  ctx.drawImage(cached.prefix, 0, 0)
  const last = c.strokes.at(-1)
  if (last) drawStroke(ctx, last, w, h)
  return out
}

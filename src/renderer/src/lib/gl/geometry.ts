import { fullCrop, MIN_CROP, type CropRect, type Geometry } from '../../../../shared/edits'

// Crop, rotate, straighten and flip. The order is: quarter turns → flip → straighten → crop.
// "Frame" = the photo after quarter turns (and flips); the crop rectangle is a fraction of it.

/** Size of the frame: the source with its quarter turns applied */
export function frameSize(srcW: number, srcH: number, rotate: number): [number, number] {
  return rotate % 2 === 1 ? [srcH, srcW] : [srcW, srcH]
}

/** Zoom that keeps a straightened photo covering the whole frame, so no empty corners show */
export function coverScale(fw: number, fh: number, degrees: number): number {
  const a = (Math.abs(degrees) * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  return Math.max(c + (fh / fw) * s, c + (fw / fh) * s)
}

/** Pixel size of the rendered result. `fullFrame` ignores the crop (used while cropping). */
export function outputSize(srcW: number, srcH: number, g: Geometry, fullFrame = false): [number, number] {
  const [fw, fh] = frameSize(srcW, srcH, g.rotate)
  const c = fullFrame ? fullCrop() : g.crop
  return [Math.max(1, Math.round(c.w * fw)), Math.max(1, Math.round(c.h * fh))]
}

/** Turns the crop rectangle with the photo, so the same area stays selected. `dir` 1 = clockwise. */
export function rotateGeometry(g: Geometry, dir: 1 | -1): Geometry {
  const { x, y, w, h } = g.crop
  const crop = dir === 1 ? { x: 1 - (y + h), y: x, w: h, h: w } : { x: y, y: 1 - (x + w), w: h, h: w }
  return {
    ...g,
    rotate: (((g.rotate + dir) % 4) + 4) % 4,
    // A left–right flip seen after a quarter turn is a top–bottom flip before it
    flipH: g.flipV,
    flipV: g.flipH,
    crop: round(crop),
    aspect: g.aspect === null ? null : 1 / g.aspect
  }
}

export function flipGeometry(g: Geometry, axis: 'h' | 'v'): Geometry {
  const { x, y, w, h } = g.crop
  return axis === 'h'
    ? { ...g, flipH: !g.flipH, straighten: -g.straighten, crop: round({ x: 1 - x - w, y, w, h }) }
    : { ...g, flipV: !g.flipV, straighten: -g.straighten, crop: round({ x, y: 1 - y - h, w, h }) }
}

/**
 * The largest rectangle with pixel ratio `aspect` (width / height) that fits in `within`,
 * centered on it. Sizes are fractions of a frame of fw × fh pixels.
 */
export function fitAspect(within: CropRect, aspect: number, fw: number, fh: number): CropRect {
  // In frame fractions, width / height = aspect × fh / fw
  const r = (aspect * fh) / fw
  let w = within.w
  let h = w / r
  if (h > within.h) {
    h = within.h
    w = h * r
  }
  w = Math.max(MIN_CROP, Math.min(1, w))
  h = Math.max(MIN_CROP, Math.min(1, h))
  const cx = within.x + within.w / 2
  const cy = within.y + within.h / 2
  return round({
    x: Math.min(1 - w, Math.max(0, cx - w / 2)),
    y: Math.min(1 - h, Math.max(0, cy - h / 2)),
    w,
    h
  })
}

const r4 = (v: number): number => Math.round(v * 10000) / 10000
const round = (c: CropRect): CropRect => ({ x: r4(c.x), y: r4(c.y), w: r4(c.w), h: r4(c.h) })

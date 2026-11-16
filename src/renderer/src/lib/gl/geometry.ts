import { fullCrop, MIN_CROP, type CropRect, type Geometry } from '../../../../shared/edits'

// Crop, rotate, perspective, straighten and flip. The order is:
//   quarter turns → flip → perspective (vertical, horizontal) → straighten → zoom → crop.
// "Frame" = the photo after quarter turns (and flips); the crop rectangle is a fraction of it.

/** Row-major 3 × 3 matrix */
export type Mat3 = [number, number, number, number, number, number, number, number, number]

/** Tilt of the photo plane at ±100 on the Vertical / Horizontal sliders */
const MAX_TILT_DEG = 25
/** Focal length of the virtual camera that sees the tilted photo, × the frame's long side */
const FOCAL = 1

/** Size of the frame: the source with its quarter turns applied */
export function frameSize(srcW: number, srcH: number, rotate: number): [number, number] {
  return rotate % 2 === 1 ? [srcH, srcW] : [srcW, srcH]
}

const mul = (a: Mat3, b: Mat3): Mat3 => {
  const r = [0, 0, 0, 0, 0, 0, 0, 0, 0] as Mat3
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j]
  return r
}
const apply = (m: Mat3, x: number, y: number): [number, number, number] => [
  m[0] * x + m[1] * y + m[2],
  m[3] * x + m[4] * y + m[5],
  m[6] * x + m[7] * y + m[8]
]
const rad = (deg: number): number => (deg * Math.PI) / 180

/**
 * Inverse of the perspective correction: output point → source point, both in pixels from the
 * frame center (y down). The photo plane tilts in 3D (vertical = about the x axis, horizontal =
 * about the y axis) and is seen by a virtual camera; the photo's center stays at the center.
 */
function perspectiveInverse(fw: number, fh: number, vertical: number, horizontal: number): Mat3 {
  const f = FOCAL * Math.max(fw, fh)
  const v = rad((vertical / 100) * MAX_TILT_DEG)
  const h = rad((horizontal / 100) * MAX_TILT_DEG)
  const rx: Mat3 = [1, 0, 0, 0, Math.cos(v), -Math.sin(v), 0, Math.sin(v), Math.cos(v)]
  const ry: Mat3 = [Math.cos(h), 0, Math.sin(h), 0, 1, 0, -Math.sin(h), 0, Math.cos(h)]
  const r = mul(ry, rx)
  const rt: Mat3 = [r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8]]
  const k: Mat3 = [f, 0, 0, 0, f, 0, 0, 0, 1]
  const kInv: Mat3 = [1 / f, 0, 0, 0, 1 / f, 0, 0, 0, 1]
  // Forward: H = K R K⁻¹. It moves the center to (f·r02/r22, f·r12/r22); shift that back.
  const shift: Mat3 = [1, 0, (f * r[2]) / r[8], 0, 1, (f * r[5]) / r[8], 0, 0, 1]
  return mul(mul(k, mul(rt, kInv)), shift)
}

/**
 * Output → source mapping for the whole geometry except crop, flips and quarter turns:
 * pixels from the frame center (y down), homogeneous. It includes the smallest zoom that keeps
 * the frame filled with photo, so no empty corners show.
 */
export function warpMatrix(fw: number, fh: number, g: Pick<Geometry, 'straighten' | 'vertical' | 'horizontal'>): Mat3 {
  const persp = perspectiveInverse(fw, fh, g.vertical, g.horizontal)
  const a = rad(g.straighten)
  const c = Math.cos(a)
  const s = Math.sin(a)
  const at = (zoom: number): Mat3 => mul(persp, [c / zoom, s / zoom, 0, -s / zoom, c / zoom, 0, 0, 0, 1])
  // A homography maps the frame to a quadrilateral, so the 4 corners decide whether it fits
  const fits = (m: Mat3): boolean =>
    [
      [-fw / 2, -fh / 2],
      [fw / 2, -fh / 2],
      [fw / 2, fh / 2],
      [-fw / 2, fh / 2]
    ].every(([x, y]) => {
      const [u, v, w] = apply(m, x, y)
      return w > 0 && Math.abs(u / w) <= fw / 2 + 1e-6 && Math.abs(v / w) <= fh / 2 + 1e-6
    })
  if (fits(at(1))) return at(1)
  let lo = 1
  let hi = 2
  while (!fits(at(hi)) && hi < 64) hi *= 2
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (fits(at(mid))) hi = mid
    else lo = mid
  }
  return at(hi)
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
    // Seen a quarter turn later, a vertical tilt is a horizontal one (and the other way round)
    vertical: dir === 1 ? -g.horizontal : g.horizontal,
    horizontal: dir === 1 ? g.vertical : -g.vertical,
    crop: round(crop),
    aspect: g.aspect === null ? null : 1 / g.aspect
  }
}

export function flipGeometry(g: Geometry, axis: 'h' | 'v'): Geometry {
  const { x, y, w, h } = g.crop
  return axis === 'h'
    ? { ...g, flipH: !g.flipH, straighten: -g.straighten, horizontal: -g.horizontal, crop: round({ x: 1 - x - w, y, w, h }) }
    : { ...g, flipV: !g.flipV, straighten: -g.straighten, vertical: -g.vertical, crop: round({ x, y: 1 - y - h, w, h }) }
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

/**
 * Where a point of the rendered result comes from in the source photo, the same mapping as the
 * output shader. Both points are 0–1 with the origin top left. `fullFrame` = the crop tool view.
 */
export function outputToSource(srcW: number, srcH: number, g: Geometry, tx: number, ty: number, fullFrame = false): [number, number] {
  const [fw, fh] = frameSize(srcW, srcH, g.rotate)
  const c = fullFrame ? fullCrop() : g.crop
  const m = warpMatrix(fw, fh, g)
  const px = (c.x + tx * c.w - 0.5) * fw
  const py = (c.y + ty * c.h - 0.5) * fh
  const [u, v, w] = apply(m, px, py)
  const o = [u / w / fw + 0.5, v / w / fh + 0.5]
  if (g.flipH) o[0] = 1 - o[0]
  if (g.flipV) o[1] = 1 - o[1]
  const q = g.rotate
  return (q === 0 ? o : q === 1 ? [o[1], 1 - o[0]] : q === 2 ? [1 - o[0], 1 - o[1]] : [1 - o[1], o[0]]) as [number, number]
}

const invert3 = (m: Mat3): Mat3 => {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h
  const B = -(d * i - f * g)
  const C = d * h - e * g
  const det = a * A + b * B + c * C || 1e-12
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det]
}

/**
 * Where a source point (0–1, origin top left) shows in the rendered result: the inverse of
 * outputToSource, for drawing mask handles on the photo. May be outside 0–1 (cropped away).
 */
export function sourceToOutput(srcW: number, srcH: number, g: Geometry, u: number, v: number, fullFrame = false): [number, number] {
  const [fw, fh] = frameSize(srcW, srcH, g.rotate)
  const c = fullFrame ? fullCrop() : g.crop
  const q = g.rotate
  const o: [number, number] = q === 0 ? [u, v] : q === 1 ? [1 - v, u] : q === 2 ? [1 - u, 1 - v] : [v, 1 - u]
  if (g.flipH) o[0] = 1 - o[0]
  if (g.flipV) o[1] = 1 - o[1]
  const [x, y, w] = apply(invert3(warpMatrix(fw, fh, g)), (o[0] - 0.5) * fw, (o[1] - 0.5) * fh)
  return [(x / w / fw + 0.5 - c.x) / c.w, (y / w / fh + 0.5 - c.y) / c.h]
}

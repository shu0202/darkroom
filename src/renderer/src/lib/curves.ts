import type { CurvePoint, Curves } from '../../../shared/edits'

/** Entries per channel in the GPU lookup table */
export const LUT_SIZE = 1024

/**
 * Monotone cubic spline through the points (Fritsch–Carlson). It never overshoots
 * between points, so a curve cannot get bumps that the user did not draw.
 */
export function makeCurve(points: CurvePoint[]): (x: number) => number {
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const n = points.length
  const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
  if (n < 2) return clamp01

  const d: number[] = []
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]))

  const m: number[] = new Array(n)
  m[0] = d[0]
  m[n - 1] = d[n - 2]
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2

  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    const a = m[i] / d[i]
    const b = m[i + 1] / d[i]
    const s = a * a + b * b
    if (s > 9) {
      const t = 3 / Math.sqrt(s)
      m[i] = t * a * d[i]
      m[i + 1] = t * b * d[i]
    }
  }

  return (x: number): number => {
    if (x <= xs[0]) return ys[0]
    if (x >= xs[n - 1]) return ys[n - 1]
    let i = 0
    while (x > xs[i + 1]) i++
    const h = xs[i + 1] - xs[i]
    const t = (x - xs[i]) / h
    const t2 = t * t
    const t3 = t2 * t
    return clamp01(
      (2 * t3 - 3 * t2 + 1) * ys[i] +
        (t3 - 2 * t2 + t) * h * m[i] +
        (-2 * t3 + 3 * t2) * ys[i + 1] +
        (t3 - t2) * h * m[i + 1]
    )
  }
}

/** RGBA lookup table: R, G, B = the color channel curves, A = the master (rgb) curve. */
export function curvesLut(curves: Curves): Float32Array {
  const fns = [makeCurve(curves.red), makeCurve(curves.green), makeCurve(curves.blue), makeCurve(curves.rgb)]
  const lut = new Float32Array(LUT_SIZE * 4)
  for (let i = 0; i < LUT_SIZE; i++) {
    const x = i / (LUT_SIZE - 1)
    for (let c = 0; c < 4; c++) lut[i * 4 + c] = fns[c](x)
  }
  return lut
}

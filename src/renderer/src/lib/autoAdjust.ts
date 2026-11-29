import type { EditParams } from '../../../shared/edits'
import type { ScanImage } from '../../../shared/negative'
import type { Mat3, Vec3 } from '../../../shared/rawColor'
import { outputToSource } from './gl/geometry'

// Auto Light and Auto Color (like Lightroom's Auto buttons). Both only set slider values, so the
// result can be changed by hand afterwards, and each is one undo step.

const LUMA: Vec3 = [0.2126, 0.7152, 0.0722]

/** Grid of samples across the cropped frame (what the export shows), on the long side */
const GRID = 160

/**
 * Linear RGB samples of the cropped, rotated frame, read from a small image of the whole source.
 * The crop matters: Lightroom's Auto also looks only at what is inside the crop.
 */
export function frameSamples(img: ScanImage, srcW: number, srcH: number, geometry: EditParams['geometry']): Float32Array {
  const aspect = srcW / srcH
  const cols = aspect >= 1 ? GRID : Math.max(8, Math.round(GRID * aspect))
  const rows = aspect >= 1 ? Math.max(8, Math.round(GRID / aspect)) : GRID
  const out = new Float32Array(cols * rows * 3)
  let n = 0
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const [u, v] = outputToSource(srcW, srcH, geometry, (i + 0.5) / cols, (j + 0.5) / rows)
      if (u < 0 || u > 1 || v < 0 || v > 1) continue
      const x = Math.min(img.width - 1, Math.floor(u * img.width))
      const y = Math.min(img.height - 1, Math.floor(v * img.height))
      const k = (y * img.width + x) * 3
      out[n++] = img.data[k]
      out[n++] = img.data[k + 1]
      out[n++] = img.data[k + 2]
    }
  }
  return out.subarray(0, n)
}

function percentile(sorted: Float32Array, p: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))]
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/* The tone pass of the pipeline, on luminance only (without the edge-aware base layer) */
const toE = (y: number, k: number): number => Math.pow(0.18 * Math.pow(Math.max(y, 1e-6) / 0.18, k), 1 / 2.2)
const lights = (e: number, hl: number, sh: number): number =>
  e < 1 ? e + 0.9 * (sh * e * (1 - e) * (1 - e) + hl * e * e * (1 - e)) : e

export interface AutoLight {
  tone: Pick<EditParams['tone'], 'exposure' | 'contrast'>
  light: EditParams['light']
}

/**
 * Auto Light from linear samples of the image as it enters the tone pass, with Exposure at 0.
 * Exposure brings the scene's average (log) brightness to mid grey; Contrast evens out a flat or
 * a harsh spread; Highlights and Shadows pull in the ends; Whites and Blacks then set the end
 * points just inside clipping, like levels.
 */
export function autoLight(samples: Float32Array): AutoLight {
  const n = samples.length / 3
  const y = new Float32Array(n)
  for (let i = 0; i < n; i++) y[i] = Math.max(0, LUMA[0] * samples[i * 3] + LUMA[1] * samples[i * 3 + 1] + LUMA[2] * samples[i * 3 + 2])
  const sorted = y.slice().sort()

  // Exposure: log average of the middle 98 %, so a few lamps or deep shadows do not pull it
  const lo = percentile(sorted, 0.01)
  const hi = percentile(sorted, 0.99)
  let sum = 0
  let count = 0
  for (const v of sorted) {
    if (v < lo || v > hi) continue
    sum += Math.log(v + 1e-4)
    count++
  }
  const key = count ? Math.exp(sum / count) : 0.18
  // Short of the full way to mid grey: a night or snow scene keeps some of its mood
  const ev = clamp(0.85 * Math.log2(0.17 / Math.max(key, 1e-4)), -3, 3)
  const exposure = Number((Math.round(ev / 0.05) * 0.05).toFixed(2))
  const gain = Math.pow(2, exposure)

  // Contrast: the spread between the darkest and brightest 5 % (perceptual), against a normal spread
  const e0 = new Float32Array(n)
  for (let i = 0; i < n; i++) e0[i] = toE(y[i] * gain, 1)
  const s0 = e0.slice().sort()
  const spread = percentile(s0, 0.95) - percentile(s0, 0.05)
  const contrast = Math.round(clamp((0.62 - spread) * 110, -15, 35))
  const k = 1 + (contrast / 100) * 0.6

  // Highlights / Shadows: how much of the frame sits near white or near black
  const e1 = new Float32Array(n)
  for (let i = 0; i < n; i++) e1[i] = toE(y[i] * gain, k)
  const s1 = e1.slice().sort()
  const highlights = -Math.round(clamp((percentile(s1, 0.97) - 0.72) / 0.28, 0, 1) * 70)
  const shadows = Math.round(clamp((0.24 - percentile(s1, 0.06)) / 0.24, 0, 1) * 55)

  // Whites / Blacks: the brightest and darkest 0.2 % just inside 1 and 0
  const e2 = new Float32Array(n)
  for (let i = 0; i < n; i++) e2[i] = lights(e1[i], highlights / 100, shadows / 100)
  const s2 = e2.sort()
  const top = percentile(s2, 0.998)
  const bottom = percentile(s2, 0.002)
  const range = Math.max(0.2, (top - bottom) / 0.985)
  const black = bottom - 0.005 * range
  const white = black + range
  // Part of the way only: a misty or a low-key photo is not forced to full black and white
  const whites = Math.round(clamp(0.6 * ((1 - white) / 0.15) * 100, -60, 60))
  const blacks = Math.round(clamp(0.6 * (-black / 0.1) * 100, -60, 60))

  return { tone: { exposure, contrast }, light: { highlights, shadows, whites, blacks } }
}

const apply = (m: Mat3, c: ArrayLike<number>, o = 0): Vec3 => [
  m[0] * c[o] + m[1] * c[o + 1] + m[2] * c[o + 2],
  m[3] * c[o] + m[4] * c[o + 1] + m[5] * c[o + 2],
  m[6] * c[o] + m[7] * c[o + 1] + m[8] * c[o + 2]
]

/** How far a color is from grey: red / green and blue / green as log ratios */
function cast(c: Vec3): [number, number] {
  const g = Math.max(c[1], 1e-6)
  return [Math.log(Math.max(c[0], 1e-6) / g), Math.log(Math.max(c[2], 1e-6) / g)]
}

export interface WhiteBalance {
  temperature: number
  tint: number
}

/**
 * Temperature and Tint that make `color` (as it enters the develop pass) grey. `matrixFor` gives the
 * develop pass's matrix (to linear sRGB) for a Temperature and Tint. A coarse grid, then finer steps
 * around the best point, so it works for any of the matrix kinds (image, RAW, DCP).
 */
export function neutralize(color: Vec3, matrixFor: (wb: WhiteBalance) => Mat3): WhiteBalance {
  const cost = (t: number, tint: number): number => {
    const [r, b] = cast(apply(matrixFor({ temperature: t, tint }), color))
    return r * r + b * b
  }
  let best = { t: 0, tint: 0, c: cost(0, 0) }
  const search = (ct: number, ctint: number, reach: number, step: number): void => {
    for (let t = ct - reach; t <= ct + reach + 1e-9; t += step) {
      for (let tint = ctint - reach; tint <= ctint + reach + 1e-9; tint += step) {
        const tt = clamp(t, -100, 100)
        const ti = clamp(tint, -100, 100)
        const c = cost(tt, ti)
        if (c < best.c) best = { t: tt, tint: ti, c }
      }
    }
  }
  search(0, 0, 100, 10)
  search(best.t, best.tint, 10, 2)
  search(best.t, best.tint, 2, 1)
  return { temperature: Math.round(best.t), tint: Math.round(best.tint) }
}

/**
 * Auto white balance from samples of the image as it enters the develop pass. A grey-world average
 * that trusts colors near grey most: each round, pixels close to neutral (with the balance found so
 * far) weigh more, so a big colored object (sky, grass, a wall) pulls the result less. Clipped and
 * very dark pixels do not count.
 */
export function autoWhiteBalance(samples: Float32Array, start: WhiteBalance, matrixFor: (wb: WhiteBalance) => Mat3): WhiteBalance {
  const n = samples.length / 3
  let max = 0
  for (let i = 0; i < samples.length; i++) max = Math.max(max, samples[i])
  const clip = 0.97 * max
  let wb = start
  for (let round = 0; round < 4; round++) {
    const m = matrixFor(wb)
    const ys = new Float32Array(n)
    const casts = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const o = apply(m, samples, i * 3)
      ys[i] = LUMA[0] * o[0] + LUMA[1] * o[1] + LUMA[2] * o[2]
      const [r, b] = cast(o)
      casts[i] = Math.hypot(r, b)
    }
    const dark = percentile(ys.slice().sort(), 0.05)
    // How near grey counts as "near": the typical cast of this frame, not less than a small one
    const sigma = Math.max(0.08, percentile(casts.slice().sort(), 0.3))
    const sum: Vec3 = [0, 0, 0]
    let weight = 0
    for (let i = 0; i < n; i++) {
      const k = i * 3
      if (ys[i] <= dark || samples[k] >= clip || samples[k + 1] >= clip || samples[k + 2] >= clip) continue
      const w = Math.exp(-((casts[i] / sigma) ** 2)) * Math.sqrt(Math.max(ys[i], 0))
      sum[0] += samples[k] * w
      sum[1] += samples[k + 1] * w
      sum[2] += samples[k + 2] * w
      weight += w
    }
    if (weight <= 0) break
    const next = neutralize([sum[0] / weight, sum[1] / weight, sum[2] / weight], matrixFor)
    const done = next.temperature === wb.temperature && next.tint === wb.tint
    wb = next
    if (done) break
  }
  return wb
}

/**
 * A little Vibrance for a dull frame (none for a colorful one), as Lightroom's Auto adds. From
 * samples entering the develop pass and its matrix with the new white balance.
 */
export function autoVibrance(samples: Float32Array, m: Mat3): number {
  let sum = 0
  let count = 0
  for (let i = 0; i < samples.length; i += 3) {
    const o = apply(m, samples, i)
    const hi = Math.max(o[0], o[1], o[2])
    if (hi < 0.02) continue
    sum += (hi - Math.min(o[0], o[1], o[2])) / hi
    count++
  }
  const saturation = count ? sum / count : 0.3
  return Math.round(clamp((0.35 - saturation) * 70, 0, 20))
}

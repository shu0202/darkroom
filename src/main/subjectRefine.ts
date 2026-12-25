// Fits a subject mask to the edges of the photo. The detectors' masks are a little soft and can
// reach past the subject; brightening the subject would then draw a light line around it.

/** Window radius of the guided filter, as a fraction of the long edge */
const RADIUS = 0.004
/** Luminance variance (0–1 scale) below which the filter smooths instead of following the photo */
const EPS = 1e-4
/** Mask values this far from 0 and 1 are stretched to 0 and 1: takes the soft spill off */
const TRIM = 0.12

/** Mean over a (2r + 1)² window, clipped at the borders; running sums, so the radius costs nothing */
function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const o = y * w
    let sum = 0
    for (let x = 0; x < Math.min(r, w); x++) sum += src[o + x]
    for (let x = 0; x < w; x++) {
      if (x + r < w) sum += src[o + x + r]
      if (x - r - 1 >= 0) sum -= src[o + x - r - 1]
      tmp[o + x] = sum / (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1)
    }
  }
  const col = new Float64Array(w)
  for (let y = 0; y < Math.min(r, h); y++) for (let x = 0; x < w; x++) col[x] += tmp[y * w + x]
  for (let y = 0; y < h; y++) {
    const n = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1
    for (let x = 0; x < w; x++) {
      if (y + r < h) col[x] += tmp[(y + r) * w + x]
      if (y - r - 1 >= 0) col[x] -= tmp[(y - r - 1) * w + x]
      out[y * w + x] = col[x] / n
    }
  }
  return out
}

/**
 * A guided filter (He, Sun & Tang, 2013) with the photo's luminance as the guide: near an edge of
 * the photo, the mask gets its edge at the same place. `rgb` is 8-bit RGB, `mask` one byte per pixel.
 */
export function refineMask(rgb: Uint8Array, mask: Uint8Array, w: number, h: number): Uint8Array {
  const n = w * h
  const r = Math.max(1, Math.round(RADIUS * Math.max(w, h)))
  const guide = new Float32Array(n)
  const p = new Float32Array(n)
  const gg = new Float32Array(n)
  const gp = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const g = (0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2]) / 255
    guide[i] = g
    p[i] = mask[i] / 255
    gg[i] = g * g
    gp[i] = g * p[i]
  }
  const mg = boxMean(guide, w, h, r)
  const mp = boxMean(p, w, h, r)
  const mgg = boxMean(gg, w, h, r)
  const mgp = boxMean(gp, w, h, r)
  const a = new Float32Array(n)
  const b = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    a[i] = (mgp[i] - mg[i] * mp[i]) / (Math.max(0, mgg[i] - mg[i] * mg[i]) + EPS)
    b[i] = mp[i] - a[i] * mg[i]
  }
  const ma = boxMean(a, w, h, r)
  const mb = boxMean(b, w, h, r)
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const v = (ma[i] * guide[i] + mb[i] - TRIM) / (1 - 2 * TRIM)
    out[i] = Math.round(255 * Math.min(1, Math.max(0, v)))
  }
  return out
}

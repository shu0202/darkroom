// Camera-space white balance for RAW files. Main uses it to give LibRaw the white balance
// multipliers for an export (so they apply before demosaicing); the editor uses it for the
// camera → sRGB matrix on the GPU. Matrices are row-major 3×3 arrays.

export type Mat3 = [number, number, number, number, number, number, number, number, number]
export type Vec3 = [number, number, number]

/** What the GPU needs to turn a camera-space decode into linear sRGB */
export interface RawColor {
  /** LibRaw's camera → linear sRGB matrix (for white-balanced camera values) */
  rgbCam: Mat3
  /** Daylight multipliers: they make the camera's response to D65 equal in all channels */
  preMul: Vec3
  /** The camera's own ("as shot") white balance multipliers */
  asShot: Vec3
  /** The multipliers the decode was made with (as shot, or the photo's own white balance for an export) */
  decoded: Vec3
}

/** Slider ±100 moves the light source by ±100 mired; the same scale as for other photos */
export const MIRED_PER_STEP = 1
/** Slider ±100 moves the light source ±0.025 Δuv off the Planckian locus */
export const DUV_PER_STEP = 0.00025

export const SRGB_TO_XYZ: Mat3 = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041]
export const XYZ_TO_SRGB: Mat3 = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252]

export function mul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j]
  return r
}

export const apply = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2]
]

export function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h
  const B = -(d * i - f * g)
  const C = d * h - e * g
  const det = a * A + b * B + c * C || 1e-12
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det]
}

/** CIE xy of a black body at `kelvin` (Kim et al. 2002 cubic fit, 1667 K – 25000 K) */
export function planckXy(kelvin: number): [number, number] {
  const t = Math.min(25000, Math.max(1667, kelvin))
  const t2 = t * t
  const t3 = t2 * t
  const x =
    t <= 4000
      ? -0.2661239e9 / t3 - 0.2343589e6 / t2 + 0.8776956e3 / t + 0.17991
      : -3.0258469e9 / t3 + 2.1070379e6 / t2 + 0.2226347e3 / t + 0.24039
  const x2 = x * x
  const x3 = x2 * x
  const y =
    t <= 2222
      ? -1.1063814 * x3 - 1.3481102 * x2 + 2.18555832 * x - 0.20219683
      : t <= 4000
        ? -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867
        : 3.081758 * x3 - 5.8733867 * x2 + 3.75112997 * x - 0.37001483
  return [x, y]
}

export const xyToUv = ([x, y]: [number, number]): [number, number] => {
  const d = -2 * x + 12 * y + 3
  return [(4 * x) / d, (6 * y) / d]
}
export const uvToXy = ([u, v]: [number, number]): [number, number] => {
  const d = 2 * u - 8 * v + 4
  return [(3 * u) / d, (2 * v) / d]
}

/** A light source in CIE 1960 uv: on the locus at `kelvin`, moved `duv` along its normal (+ = toward green) */
export function locusUv(kelvin: number, duv: number): [number, number] {
  const [u0, v0] = xyToUv(planckXy(kelvin))
  const [u1, v1] = xyToUv(planckXy(kelvin + 1))
  const len = Math.hypot(u1 - u0, v1 - v0) || 1
  let nu = -(v1 - v0) / len
  let nv = (u1 - u0) / len
  if (nv < 0) {
    nu = -nu
    nv = -nv
  }
  return [u0 + nu * duv, v0 + nv * duv]
}

/** Nearest point on the locus: correlated color temperature (K) and Δuv of a light source */
export function cctOf(uv: [number, number]): { kelvin: number; duv: number } {
  let best = { mired: 0, d: Infinity }
  // Coarse search in mired (even steps in perceived color), then a finer one around the best
  for (let m = 40; m <= 600; m += 2) {
    const [u, v] = xyToUv(planckXy(1e6 / m))
    const d = Math.hypot(uv[0] - u, uv[1] - v)
    if (d < best.d) best = { mired: m, d }
  }
  for (let m = best.mired - 2; m <= best.mired + 2; m += 0.05) {
    const [u, v] = xyToUv(planckXy(1e6 / m))
    const d = Math.hypot(uv[0] - u, uv[1] - v)
    if (d < best.d) best = { mired: m, d }
  }
  const kelvin = 1e6 / best.mired
  const [u0, v0] = locusUv(kelvin, 0)
  const [nu, nv] = ((): [number, number] => {
    const [u1, v1] = locusUv(kelvin, 1)
    return [u1 - u0, v1 - v0]
  })()
  return { kelvin, duv: (uv[0] - u0) * nu + (uv[1] - v0) * nv }
}

const norm = (v: Vec3): Vec3 => [v[0] / v[1], 1, v[2] / v[1]]

/** uv of the light source that `multipliers` make neutral */
function lightOf(c: RawColor, multipliers: Vec3): [number, number] {
  // Native camera response to that light is 1 / multipliers; × preMul gives LibRaw's normalized camera space
  const camera: Vec3 = [c.preMul[0] / multipliers[0], c.preMul[1] / multipliers[1], c.preMul[2] / multipliers[2]]
  const [X, Y, Z] = apply(SRGB_TO_XYZ, apply(c.rgbCam, camera))
  const s = X + Y + Z || 1
  return xyToUv([X / s, Y / s])
}

/** Multipliers that make the light source at uv neutral */
function multipliersFor(c: RawColor, uv: [number, number]): Vec3 {
  const [x, y] = uvToXy(uv)
  const xyz: Vec3 = [x / y, 1, (1 - x - y) / y]
  const camera = apply(invert(c.rgbCam), apply(XYZ_TO_SRGB, xyz))
  return norm([c.preMul[0] / Math.max(1e-6, camera[0]), c.preMul[1] / Math.max(1e-6, camera[1]), c.preMul[2] / Math.max(1e-6, camera[2])])
}

/**
 * White balance multipliers for the Temperature / Tint sliders (relative to as shot):
 * +temperature = warmer (the light is taken as bluer), +tint = more magenta (the light is taken as greener).
 */
export function rawMultipliers(c: RawColor, temperature: number, tint: number): Vec3 {
  if (temperature === 0 && tint === 0) return norm(c.asShot)
  const uv = lightOf(c, c.asShot)
  const shot = cctOf(uv)
  const mired = Math.min(600, Math.max(40, 1e6 / shot.kelvin - temperature * MIRED_PER_STEP))
  const target = locusUv(1e6 / mired, shot.duv + tint * DUV_PER_STEP)
  // Move by the slider change only, so (0, 0) is exactly as shot even where the locus fit is not exact
  const from = locusUv(shot.kelvin, shot.duv)
  return multipliersFor(c, [uv[0] + target[0] - from[0], uv[1] + target[1] - from[1]])
}

/** Camera decode → linear sRGB with the photo's white balance: rgbCam × (new multipliers / decoded ones) */
export function rawColorMatrix(c: RawColor, temperature: number, tint: number): Mat3 {
  const m = rawMultipliers(c, temperature, tint)
  const d = norm(c.decoded)
  return mul(c.rgbCam, [m[0] / d[0], 0, 0, 0, 1, 0, 0, 0, m[2] / d[2]])
}

// Color math for the edit pipeline. Matrices are row-major 3×3 arrays.
type Mat3 = [number, number, number, number, number, number, number, number, number]
type Vec3 = [number, number, number]

const SRGB_TO_XYZ: Mat3 = [
  0.4124564, 0.3575761, 0.1804375,
  0.2126729, 0.7151522, 0.072175,
  0.0193339, 0.119192, 0.9503041
]
const XYZ_TO_SRGB: Mat3 = [
  3.2404542, -1.5371385, -0.4985314,
  -0.969266, 1.8760108, 0.041556,
  0.0556434, -0.2040259, 1.0572252
]
const BRADFORD: Mat3 = [
  0.8951, 0.2664, -0.1614,
  -0.7502, 1.7135, 0.0367,
  0.0389, -0.0685, 1.0296
]
const BRADFORD_INV: Mat3 = [
  0.9869929, -0.1470543, 0.1599627,
  0.4323053, 0.5183603, 0.0492912,
  -0.0085287, 0.0400428, 0.9684867
]

/** Rec. 709 luminance weights, for linear light */
export const LUMA: Vec3 = [0.2126, 0.7152, 0.0722]

const NEUTRAL_KELVIN = 6504
/** Slider ±100 moves the assumed light source by ±100 mired (about 3900 K … 18600 K) */
const MIRED_PER_STEP = 1
/** Slider ±100 moves the light source ±0.025 Δuv off the Planckian locus */
const DUV_PER_STEP = 0.00025

export function mul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j]
  return r
}

const apply = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2]
]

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

const xyToUv = ([x, y]: [number, number]): [number, number] => {
  const d = -2 * x + 12 * y + 3
  return [(4 * x) / d, (6 * y) / d]
}
const uvToXy = ([u, v]: [number, number]): [number, number] => {
  const d = 2 * u - 8 * v + 4
  return [(3 * u) / d, (2 * v) / d]
}

/** Light source at `kelvin`, moved `duv` off the locus (+ = toward green) */
function whitePoint(kelvin: number, duv: number): Vec3 {
  const [u0, v0] = xyToUv(planckXy(kelvin))
  const [u1, v1] = xyToUv(planckXy(kelvin + 1))
  const len = Math.hypot(u1 - u0, v1 - v0) || 1
  // Normal to the locus, pointing to +v (green)
  let nu = -(v1 - v0) / len
  let nv = (u1 - u0) / len
  if (nv < 0) {
    nu = -nu
    nv = -nv
  }
  const [x, y] = uvToXy([u0 + nu * duv, v0 + nv * duv])
  return [x / y, 1, (1 - x - y) / y]
}

/**
 * Linear-sRGB matrix for the white balance sliders. The photo is treated as if it was
 * balanced for a different light, then adapted (Bradford) back to neutral.
 * temperature +100 = warmer, tint +100 = more magenta. (0, 0) gives the identity.
 */
export function whiteBalanceMatrix(temperature: number, tint: number): Mat3 {
  const neutralMired = 1e6 / NEUTRAL_KELVIN
  const kelvin = 1e6 / Math.max(1, neutralMired - temperature * MIRED_PER_STEP)
  const src = whitePoint(kelvin, tint * DUV_PER_STEP)
  const dst = whitePoint(NEUTRAL_KELVIN, 0)
  const s = apply(BRADFORD, src)
  const d = apply(BRADFORD, dst)
  const scale: Mat3 = [d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]]
  return mul(XYZ_TO_SRGB, mul(BRADFORD_INV, mul(scale, mul(BRADFORD, SRGB_TO_XYZ))))
}

/** Row-major → column-major, for gl.uniformMatrix3fv */
export const toGl = (m: Mat3): Float32Array =>
  new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]])

/** Fully saturated color at `hue` degrees, as an offset with zero luminance */
export function hueOffset(hue: number): Vec3 {
  const h = (((hue % 360) + 360) % 360) / 60
  const x = 1 - Math.abs((h % 2) - 1)
  const rgb: Vec3 =
    h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x]
  const y = rgb[0] * LUMA[0] + rgb[1] * LUMA[1] + rgb[2] * LUMA[2]
  return [rgb[0] - y, rgb[1] - y, rgb[2] - y]
}

/**
 * Hue (0–1), saturation (0–1) and lightness (0–1) of a linear-light color, measured the way the
 * color pass measures each pixel for Point Color: HSV of the gamma-2.2 values, lightness from luminance.
 */
export function pointRef([r, g, b]: [number, number, number]): Vec3 {
  const e = [r, g, b].map((v) => Math.pow(Math.max(v, 0), 1 / 2.2))
  const max = Math.max(...e)
  const min = Math.min(...e)
  const d = max - min
  let h = 0
  if (d > 1e-10) {
    if (max === e[0]) h = ((e[1] - e[2]) / d + 6) % 6
    else if (max === e[1]) h = (e[2] - e[0]) / d + 2
    else h = (e[0] - e[1]) / d + 4
  }
  const y = r * LUMA[0] + g * LUMA[1] + b * LUMA[2]
  return [h / 6, max > 1e-10 ? d / max : 0, Math.min(1, Math.pow(Math.max(y, 0), 1 / 2.2))]
}

/** sRGB CSS color of a linear-light color, for swatches */
export function cssOfLinear([r, g, b]: [number, number, number]): string {
  const enc = (v: number): number => {
    const c = Math.min(1, Math.max(0, v))
    return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055))
  }
  return `rgb(${enc(r)}, ${enc(g)}, ${enc(b)})`
}

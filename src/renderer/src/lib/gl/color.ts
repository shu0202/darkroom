// Color math for the edit pipeline. Matrices are row-major 3×3 arrays.
import { apply, DUV_PER_STEP, locusUv, MIRED_PER_STEP, mul, SRGB_TO_XYZ, uvToXy, XYZ_TO_SRGB, type Mat3, type Vec3 } from '../../../../shared/rawColor'

export { mul }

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
/** Light source at `kelvin`, moved `duv` off the locus (+ = toward green), as XYZ with Y = 1 */
function whitePoint(kelvin: number, duv: number): Vec3 {
  const [x, y] = uvToXy(locusUv(kelvin, duv))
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

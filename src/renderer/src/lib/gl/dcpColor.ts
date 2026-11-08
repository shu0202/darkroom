import type { CameraProfileData, HueSatMap } from '../../../../shared/dcp'
import {
  apply,
  cctOf,
  invert,
  mul,
  rawMultipliers,
  xyToUv,
  type Mat3,
  type RawColor,
  type Vec3
} from '../../../../shared/rawColor'

// Camera profile (.dcp) math, after the DNG specification 1.6, chapter 6. The editor's decode is
// camera RGB scaled by the multipliers it was made with; the profile maps it to linear ProPhoto RGB
// (where its hue / saturation tables and tone curve work), then the pipeline converts to sRGB.

/** XYZ (D50) → linear ProPhoto RGB, and ProPhoto → linear sRGB (Bradford D50 → D65) */
const XYZ_D50_TO_PROPHOTO: Mat3 = [1.3459433, -0.2556075, -0.0511118, -0.5445989, 1.5081673, 0.0205351, 0, 0, 1.2118128]
export const PROPHOTO_TO_SRGB: Mat3 = [2.0341926, -0.7274198, -0.3067728, -0.2288153, 1.2317261, -0.0029108, -0.0085556, -0.1532711, 1.1618267]
const D50: Vec3 = [0.9642, 1, 0.8249]
const BRADFORD: Mat3 = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296]

/** Weight of the first calibration light for a light source at `kelvin` (linear in 1 / T, clamped) */
function weightAt(p: CameraProfileData, kelvin: number): number {
  if (p.temp2 === null) return 1
  const [lo, hi, loIsFirst] = p.temp1 < p.temp2 ? [p.temp1, p.temp2, true] : [p.temp2, p.temp1, false]
  const t = Math.min(hi, Math.max(lo, kelvin))
  const g = (1 / t - 1 / hi) / (1 / lo - 1 / hi)
  return loIsFirst ? g : 1 - g
}

const mix = (a: number[], b: number[] | null, w: number): Mat3 => (b ? a.map((v, i) => v * w + b[i] * (1 - w)) : a.slice(0, 9)) as Mat3

/** The light source that a camera neutral (camera response to white) comes from: its weight and xy */
function whiteOf(p: CameraProfileData, neutral: Vec3): { weight: number; xy: [number, number] } {
  // Iterate: the matrix depends on the light, the light on the matrix (DNG spec, "Translating Camera Neutral Coordinates")
  let xy: [number, number] = [0.3457, 0.3585]
  let weight = 0.5
  for (let i = 0; i < 30; i++) {
    weight = weightAt(p, cctOf(xyToUv(xy)).kelvin)
    const [X, Y, Z] = apply(invert(mix(p.colorMatrix1, p.colorMatrix2, weight)), neutral)
    const s = X + Y + Z || 1
    const next: [number, number] = [X / s, Y / s]
    if (Math.abs(next[0] - xy[0]) + Math.abs(next[1] - xy[1]) < 1e-7) {
      xy = next
      break
    }
    xy = next
  }
  return { weight, xy }
}

/** Bradford adaptation matrix from one white (XYZ) to another */
function adapt(from: Vec3, to: Vec3): Mat3 {
  const s = apply(BRADFORD, from)
  const d = apply(BRADFORD, to)
  return mul(invert(BRADFORD), mul([d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]], BRADFORD))
}

export interface DcpSetup {
  /** Decode (camera RGB, scaled by `decoded`) → linear ProPhoto RGB with the photo's white balance */
  toProPhoto: Mat3
  /** Weight of calibration light 1, for the hue / saturation map */
  weight: number
}

/** The matrix for the photo's white balance; the multipliers come from the same math as the export decode */
export function dcpSetup(p: CameraProfileData, color: RawColor, temperature: number, tint: number): DcpSetup {
  const m = rawMultipliers(color, temperature, tint)
  const neutral: Vec3 = [1 / m[0], 1, 1 / m[2]]
  const { weight, xy } = whiteOf(p, neutral)
  // White-balanced camera values (white = 1, 1, 1) from the decode: × new multipliers / decoded ones
  const d = color.decoded
  const balance: Mat3 = [m[0] / (d[0] / d[1]), 0, 0, 0, 1, 0, 0, 0, m[2] / (d[2] / d[1])]
  let toXyzD50: Mat3
  const fm = p.forwardMatrix1 ? mix(p.forwardMatrix1, p.forwardMatrix2, weight) : null
  if (fm) {
    toXyzD50 = fm
  } else {
    // No forward matrix: invert the color matrix, scale white to Y = 1, adapt the white to D50
    const camToXyz = mul(invert(mix(p.colorMatrix1, p.colorMatrix2, weight)), [neutral[0], 0, 0, 0, 1, 0, 0, 0, neutral[2]])
    const white: Vec3 = [xy[0] / xy[1], 1, (1 - xy[0] - xy[1]) / xy[1]]
    const y = apply(camToXyz, [1, 1, 1])[1] || 1
    toXyzD50 = mul(adapt(white, D50), camToXyz.map((v) => v / y) as Mat3)
  }
  return { toProPhoto: mul(XYZ_D50_TO_PROPHOTO, mul(toXyzD50, balance)), weight }
}

/** A hue / saturation / value table as 3D texture data: x = saturation, y = hue (+ 1 row to wrap), z = value */
export function hueSatTexture(a: HueSatMap, b: HueSatMap | null, weight: number): { width: number; height: number; depth: number; data: Float32Array } {
  const { hues, sats, vals } = a
  const same = b && b.hues === hues && b.sats === sats && b.vals === vals
  const depth = Math.max(2, vals)
  const out = new Float32Array(sats * (hues + 1) * depth * 3)
  for (let z = 0; z < depth; z++) {
    const v = Math.min(z, vals - 1)
    for (let y = 0; y <= hues; y++) {
      const h = y % hues
      for (let x = 0; x < sats; x++) {
        const src = ((v * hues + h) * sats + x) * 3
        const dst = ((z * (hues + 1) + y) * sats + x) * 3
        for (let c = 0; c < 3; c++) out[dst + c] = same ? a.data[src + c] * weight + b!.data[src + c] * (1 - weight) : a.data[src + c]
      }
    }
  }
  return { width: sats, height: hues + 1, depth, data: out }
}

/**
 * Exposure (EV) that makes the profile's rendering about as bright as the camera's JPEG: the
 * profile's tone curve brightens by itself, so the base exposure found for the plain decode does
 * not fit. Uses the matrices and the curve (not the hue / saturation tables) on a sample of pixels.
 */
export function matchExposure(samples: Float32Array, toProPhoto: Mat3, curve: (x: number) => number, target: number): number {
  const toSrgb = PROPHOTO_TO_SRGB
  const meanAt = (ev: number): number => {
    const g = Math.pow(2, ev)
    let sum = 0
    for (let i = 0; i < samples.length; i += 3) {
      const p = apply(toProPhoto, [samples[i], samples[i + 1], samples[i + 2]]).map((v) => Math.min(1, Math.max(0, v * g)))
      const hi = Math.max(p[0], p[1], p[2])
      const lo = Math.min(p[0], p[1], p[2])
      const fh = curve(hi)
      const fl = curve(lo)
      const t = p.map((v) => (hi > lo ? fl + ((fh - fl) * (v - lo)) / (hi - lo) : fh)) as Vec3
      const s = apply(toSrgb, t)
      sum += 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2]
    }
    return sum / (samples.length / 3)
  }
  let lo = -4
  let hi = 4
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (meanAt(mid) < target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

import { MIX_RANGES, type MixRange } from '../../../shared/edits'
import { pointRef } from './gl/color'

/** Range centers in degrees; the same as CENTERS in the color pass shader */
const CENTERS = [0, 30, 60, 120, 180, 240, 270, 300]

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * The two Color Mixer ranges a linear-light color belongs to, with their weights, computed as the
 * color pass does. Greys get (almost) no weight, as they have no clear hue.
 */
export function mixWeights(color: [number, number, number]): { a: MixRange; b: MixRange; wa: number; wb: number } {
  const [h01, sat] = pointRef(color)
  const h = h01 * 360
  let i = 7
  let fr = (h - 300) / 60
  for (let k = 0; k < 7; k++) {
    if (h >= CENTERS[k] && h < CENTERS[k + 1]) {
      i = k
      fr = (h - CENTERS[k]) / (CENTERS[k + 1] - CENTERS[k])
    }
  }
  const s = smoothstep(0, 1, fr)
  const strength = smoothstep(0.02, 0.2, sat)
  return { a: MIX_RANGES[i], b: MIX_RANGES[(i + 1) % 8], wa: (1 - s) * strength, wb: s * strength }
}

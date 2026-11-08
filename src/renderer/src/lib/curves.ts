import type { Curves } from '../../../shared/edits'
import { makeCurve } from '../../../shared/curve'

export { makeCurve }

/** Entries per channel in the GPU lookup table */
export const LUT_SIZE = 1024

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

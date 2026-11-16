import { convertPixel, encodeSrgb, negativeSetup, profileTable, type Negative, type Rgb, type ScanImage } from '../../../shared/negative'

/**
 * A small picture of a scan for the panel and the roll sheet, drawn on the CPU (no GPU context):
 * the plain scan, or the scan through a negative conversion. Returns a JPEG data URL.
 */
export function scanPreview(scan: ScanImage, negative: Negative | null, width: number): string {
  const w = Math.max(1, Math.min(width, scan.width))
  const h = Math.max(1, Math.round((scan.height * w) / scan.width))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  const out = ctx.createImageData(w, h)
  const setup = negative ? negativeSetup(negative) : null
  const table = negative && negative.profile !== 'linear' ? profileTable(negative.profile) : null
  for (let y = 0; y < h; y++) {
    const sy = Math.min(scan.height - 1, Math.floor(((y + 0.5) * scan.height) / h))
    for (let x = 0; x < w; x++) {
      const sx = Math.min(scan.width - 1, Math.floor(((x + 0.5) * scan.width) / w))
      const p = (sy * scan.width + sx) * 3
      const rgb: Rgb = [scan.data[p], scan.data[p + 1], scan.data[p + 2]]
      const [r, g, b] = encodeSrgb(setup ? convertPixel(setup, table, rgb) : rgb)
      const o = (y * w + x) * 4
      out.data[o] = r
      out.data[o + 1] = g
      out.data[o + 2] = b
      out.data[o + 3] = 255
    }
  }
  ctx.putImageData(out, 0, 0)
  return canvas.toDataURL('image/jpeg', 0.85)
}

/** CSS colour of a linear colour, for swatches */
export const cssOfScan = (rgb: Rgb): string => {
  const [r, g, b] = encodeSrgb(rgb)
  return `rgb(${r}, ${g}, ${b})`
}

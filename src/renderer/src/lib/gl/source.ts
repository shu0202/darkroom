import type { Mat3, RawColor, Vec3 } from '../../../../shared/rawColor'

/**
 * A RAW photo decoded by LibRaw in the main process (photo://raw/): 16-bit linear camera RGB;
 * `color` turns it into sRGB with the photo's white balance. Other photos are plain images.
 */
export interface LinearSource {
  width: number
  height: number
  /** Exposure in EV that brings the linear decode near the camera's own JPEG */
  baseline: number
  /** Camera RGB, 0–65535, linear light, top row first */
  data: Uint16Array
  color: RawColor
  /** "Make Model", to find the camera's profiles */
  camera: string
}

export type EditSource = HTMLImageElement | LinearSource

export const isLinear = (s: EditSource): s is LinearSource => !(s instanceof HTMLImageElement)

/** Width and height of either kind of source */
export const sourceSize = (s: EditSource): [number, number] =>
  isLinear(s) ? [s.width, s.height] : [s.naturalWidth, s.naturalHeight]

/**
 * Reads a photo://raw/ response: 'DRL3', width, height (uint32 LE), then float32 LE: base exposure,
 * rgbCam (9), preMul (3), asShot (3), decoded (3); the camera name (uint16 LE length, UTF-8, padded
 * to even); then the pixels (see src/main/raw.ts)
 */
export async function loadLinear(url: string, signal?: AbortSignal): Promise<LinearSource> {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error((await res.text()) || `Could not decode the RAW file (${res.status})`)
  const buf = await res.arrayBuffer()
  const view = new DataView(buf)
  const HEADER = 12 + 4 * 19
  if (buf.byteLength < HEADER + 2 || String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'DRL3') throw new Error('Not a RAW decode')
  const width = view.getUint32(4, true)
  const height = view.getUint32(8, true)
  const f = Array.from({ length: 19 }, (_, i) => view.getFloat32(12 + i * 4, true))
  const color: RawColor = {
    rgbCam: f.slice(1, 10) as Mat3,
    preMul: f.slice(10, 13) as Vec3,
    asShot: f.slice(13, 16) as Vec3,
    decoded: f.slice(16, 19) as Vec3
  }
  const nameLength = view.getUint16(HEADER, true)
  const camera = new TextDecoder().decode(new Uint8Array(buf, HEADER + 2, nameLength))
  const data = new Uint16Array(buf, HEADER + 2 + nameLength + (nameLength % 2), width * height * 3)
  return { width, height, baseline: f[0], data, color, camera }
}

/** Every pixel at the same place as an image; plain images load through an <img>, RAW decodes through fetch */
export async function loadSource(url: string): Promise<EditSource> {
  if (url.startsWith('photo://raw/')) return loadLinear(url)
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  await img.decode()
  return img
}

/** A smaller copy of a linear source (box average), for thumbnails */
export function shrinkLinear(src: LinearSource, edge: number): LinearSource {
  const step = Math.max(1, Math.floor(Math.max(src.width, src.height) / edge))
  if (step === 1) return src
  const width = Math.floor(src.width / step)
  const height = Math.floor(src.height / step)
  const data = new Uint16Array(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 3; c++) {
        let sum = 0
        for (let dy = 0; dy < step; dy++) for (let dx = 0; dx < step; dx++) sum += src.data[((y * step + dy) * src.width + x * step + dx) * 3 + c]
        data[(y * width + x) * 3 + c] = sum / (step * step)
      }
  return { width, height, baseline: src.baseline, data, color: src.color, camera: src.camera }
}

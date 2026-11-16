import fs from 'node:fs/promises'
import { LibRaw } from 'lightdrift-libraw'
import sharp from 'sharp'
import { apply, rawMultipliers, type Mat3, type RawColor, type Vec3 } from '../shared/rawColor'

// Full RAW decode with LibRaw: 16-bit linear camera RGB, for the editor, edited previews and
// export. The GPU turns it into linear sRGB with the camera's matrix and the photo's white balance
// (shared/rawColor.ts). The grid and the viewer keep the embedded JPEG, which is much faster.
//
// White balance is set in camera space: the editor scales the as-shot decode (fast, live), and
// a full-size decode for export gets the photo's own multipliers, so LibRaw applies them before
// demosaicing.
//
// A decoded photo is large (a 24 MP photo is about 150 MB at 16 bits), so decodes are not
// written to disk: the last few stay in memory, and the edited results (JPEG) are cached as before.

/** Long edge of the editor proxy, as for other photos */
export const RAW_PROXY_EDGE = 2560
/** Base exposure when a RAW has no embedded JPEG to compare with */
const DEFAULT_BASELINE = 1
/**
 * Header: magic 'DRL3', width, height (uint32 LE), then float32 LE: base exposure (EV),
 * rgbCam (9), preMul (3), asShot (3), decoded (3); then the camera name: length (uint16 LE)
 * and UTF-8 bytes, padded to an even length so the 16-bit pixels that follow stay aligned
 */
const HEADER = 12 + 4 * 19

export type RawSize = 'proxy' | 'full'

export interface LinearImage {
  width: number
  height: number
  /** Exposure in EV that makes the linear decode about as bright as the camera's own JPEG */
  baseline: number
  /** Camera RGB, 16 bits per channel, linear light, top row first */
  data: Uint16Array
  color: RawColor
  /** "Make Model" as LibRaw names it (and Adobe names its camera profiles) */
  camera: string
}

/** White balance sliders of the photo; only a full-size decode uses them */
export interface RawWhite {
  temperature: number
  tint: number
}

// Decodes hold a lot of memory; one at a time is enough for an editor and a render worker
let busy: Promise<unknown> = Promise.resolve()
let running = 0
let stopping = false
function oneAtATime<T>(job: () => Promise<T>): Promise<T> {
  const run = (): Promise<T> => {
    if (stopping) return Promise.reject(new Error('The app is quitting'))
    running++
    return job().finally(() => running--)
  }
  const next = busy.then(run, run)
  busy = next.catch(() => undefined)
  return next
}

/** True while LibRaw decodes a photo (or one waits for its turn) */
export const rawBusy = (): boolean => running > 0

/**
 * Starts no new decodes and waits for the running one, at most `timeoutMs`. LibRaw works on its
 * own thread; if the app quits under it, the addon aborts the whole process ("quit unexpectedly").
 */
export function stopRaw(timeoutMs: number): Promise<void> {
  stopping = true
  return Promise.race([busy.then(() => undefined), new Promise<void>((r) => setTimeout(r, timeoutMs))])
}

const MAX_PROXIES = 4
const proxies = new Map<string, Promise<LinearImage>>()
let full: { key: string; image: Promise<LinearImage> } | null = null
const baselines = new Map<string, number>()
/** Camera color data per file version, so a full decode can find its white balance multipliers first */
const colors = new Map<string, RawColor | null>()

/**
 * The photo decoded at editor size ('proxy', as-shot white balance) or at full size (with
 * `white` applied by LibRaw before demosaicing); cached in memory by file version.
 */
export async function decodeRaw(file: string, size: RawSize, white: RawWhite = { temperature: 0, tint: 0 }): Promise<LinearImage> {
  const st = await fs.stat(file)
  const key = `${file}|${st.mtimeMs}|${st.size}`
  if (size === 'full') {
    const wb = white.temperature || white.tint ? `|${white.temperature}|${white.tint}` : ''
    if (full?.key !== key + wb) {
      const image = oneAtATime(() => decode(file, key, false, white))
      full = { key: key + wb, image }
      image.catch(() => full?.image === image && (full = null))
    }
    return full.image
  }
  let image = proxies.get(key)
  if (image) {
    // Most recently used last
    proxies.delete(key)
  } else {
    image = oneAtATime(() => decode(file, key, true))
    image.catch(() => proxies.get(key) === image && proxies.delete(key))
  }
  proxies.set(key, image)
  while (proxies.size > MAX_PROXIES) proxies.delete(proxies.keys().next().value!)
  return image
}

async function decode(file: string, key: string, proxy: boolean, white: RawWhite = { temperature: 0, tint: 0 }): Promise<LinearImage> {
  const raw = new LibRaw()
  try {
    await raw.loadFile(file)
    // The embedded JPEG shows how bright the camera made this photo
    let baseline = baselines.get(key)
    const reference = baseline === undefined ? await embeddedMean(raw) : null

    if (!colors.has(key)) colors.set(key, await cameraColor(raw))
    let color = colors.get(key) ?? null
    const camera = color !== null
    // Cameras that LibRaw cannot describe as 3 channels (rare) are decoded to sRGB as before
    color ??= SRGB_COLOR
    const multipliers = camera && !proxy ? rawMultipliers(color, white.temperature, white.tint) : color.asShot
    const own = camera && !proxy && (white.temperature !== 0 || white.tint !== 0)

    await raw.setOutputParams({
      output_bps: 16,
      // Linear output, no automatic brightening: exposure is set by `baseline` in the shader
      gamma: [1, 1, 0, 0, 0, 0],
      no_auto_bright: true,
      // As shot, or the photo's own white balance (LibRaw applies it before demosaicing)
      use_camera_wb: !own,
      ...(own ? { user_mul: [multipliers[0], multipliers[1], multipliers[2], multipliers[1]] as [number, number, number, number] } : {}),
      // Camera RGB: the GPU applies the camera's matrix after the white balance
      output_color: camera ? 0 : 1,
      // Half size skips demosaicing (2 × 2 binning): fast, and still larger than the proxy for most cameras
      half_size: proxy,
      user_flip: -1
    })
    if (raw.state !== 'unpacked') await raw.unpack()
    await raw.dcrawProcess()
    const img = await raw.dcrawMakeMemImage()
    let data = new Uint16Array(img.data.buffer, img.data.byteOffset, img.data.byteLength / 2)
    let { width, height } = img

    if (baseline === undefined) {
      // Brightness in sRGB, as the camera's JPEG is measured (the matrix is linear, so means can be converted)
      const [r, g, b] = apply(color.rgbCam, channelMeans(data))
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
      baseline = reference === null ? DEFAULT_BASELINE : Math.min(2.5, Math.max(0, Math.log2(reference / Math.max(1e-4, y))))
      baselines.set(key, baseline)
    }

    if (proxy && Math.max(width, height) > RAW_PROXY_EDGE) {
      const k = RAW_PROXY_EDGE / Math.max(width, height)
      const out = await sharp(data, { raw: { width, height, channels: 3 }, limitInputPixels: false })
        .pipelineColourspace('rgb16')
        .resize(Math.round(width * k), Math.round(height * k), { kernel: 'lanczos3' })
        .toColourspace('rgb16')
        .raw({ depth: 'ushort' })
        .toBuffer({ resolveWithObject: true })
      data = new Uint16Array(out.data.buffer, out.data.byteOffset, out.data.byteLength / 2)
      width = out.info.width
      height = out.info.height
    }
    const advanced = await raw.getAdvancedMetadata()
    const model = [advanced.normalizedMake, advanced.normalizedModel].filter(Boolean).join(' ')
    return { width, height, baseline, data, color: { ...color, decoded: multipliers }, camera: model }
  } finally {
    await raw.close()
  }
}

const SRGB_COLOR: RawColor = { rgbCam: [1, 0, 0, 0, 1, 0, 0, 0, 1], preMul: [1, 1, 1], asShot: [1, 1, 1], decoded: [1, 1, 1] }

/** The camera's matrix and white balance from LibRaw, or null when it is not a 3-color camera */
async function cameraColor(raw: LibRaw): Promise<RawColor | null> {
  const info = await raw.getColorInfo()
  const advanced = await raw.getAdvancedMetadata()
  if (info.colors !== 3) return null
  const rgbCam = info.rgbCam.flatMap((row) => row.slice(0, 3)) as Mat3
  const vec = (m: number[]): Vec3 | null => (m[0] > 0 && m[1] > 0 && m[2] > 0 ? [m[0] / m[1], 1, m[2] / m[1]] : null)
  const preMul = vec(advanced.preMul) ?? [1, 1, 1]
  // No white balance from the camera: daylight
  const asShot = vec(info.camMul) ?? preMul
  if (rgbCam.some((v) => !Number.isFinite(v))) return null
  return { rgbCam, preMul, asShot, decoded: asShot }
}

/** Mean of each channel of a linear 16-bit RGB image, 0–1 (every 97th pixel is enough) */
function channelMeans(data: Uint16Array): Vec3 {
  const sum: Vec3 = [0, 0, 0]
  let n = 0
  for (let i = 0; i + 2 < data.length; i += 97 * 3, n++) for (let c = 0; c < 3; c++) sum[c] += data[i + c]
  return n ? [sum[0] / n / 65535, sum[1] / n / 65535, sum[2] / n / 65535] : [0, 0, 0]
}

/** Mean of the embedded JPEG in linear light, or null when the RAW has none */
async function embeddedMean(raw: LibRaw): Promise<number | null> {
  try {
    const thumb = await raw.createThumbnailJPEGBuffer({ width: 256, height: 256, quality: 90 })
    const { data } = await sharp(thumb.data).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    let sum = 0
    for (const v of data) {
      const c = v / 255
      sum += c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }
    return sum / data.length
  } catch {
    return null
  }
}

/**
 * A square from the middle of a decode, at most `edge` pixels on a side (the noise reduction's
 * Auto measures the photo's noise at full size on it)
 */
export function centrePatch(img: LinearImage, edge: number): LinearImage {
  const width = Math.min(edge, img.width)
  const height = Math.min(edge, img.height)
  const x0 = (img.width - width) >> 1
  const y0 = (img.height - height) >> 1
  const data = new Uint16Array(width * height * 3)
  for (let y = 0; y < height; y++) data.set(img.data.subarray(((y0 + y) * img.width + x0) * 3, ((y0 + y) * img.width + x0 + width) * 3), y * width * 3)
  return { ...img, width, height, data }
}

/** The decode as one binary: HEADER, then the pixels (what the photo:// protocol sends) */
export function encodeLinear(img: LinearImage): Buffer {
  const head = Buffer.alloc(HEADER)
  head.write('DRL3', 0, 'latin1')
  head.writeUInt32LE(img.width, 4)
  head.writeUInt32LE(img.height, 8)
  const { rgbCam, preMul, asShot, decoded } = img.color
  ;[img.baseline, ...rgbCam, ...preMul, ...asShot, ...decoded].forEach((v, i) => head.writeFloatLE(v, 12 + i * 4))
  const name = Buffer.from(img.camera.slice(0, 200), 'utf8')
  const len = Buffer.alloc(2)
  len.writeUInt16LE(name.length)
  const pad = Buffer.alloc(name.length % 2)
  return Buffer.concat([head, len, name, pad, Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength)])
}

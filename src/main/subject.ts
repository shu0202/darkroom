import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { app, utilityProcess } from 'electron'
import sharp from 'sharp'
import { rawColorMatrix } from '../shared/rawColor'
import type { MediaKind } from '../shared/types'
import { EDITS_DIR, makeEditsDir } from './editsDir'
import { getProxy } from './images'
import { decodeRaw } from './raw'
import { refineMask } from './subjectRefine'
import type { SubjectReply, SubjectRequest } from './subjectWorker'

// The Subject mask: finds the main people, animals or things in a photo. Two detectors, both on this
// computer (no photo is ever sent anywhere):
//   1. Apple Vision (macOS 14 or later), through the small helper native/subject-vision.swift
//   2. BiRefNet lite (ONNX), on Windows and wherever Vision is not available or fails
// The mask is a grey PNG in the `.darkroom` folder, made once per photo: the editor, thumbnails and
// export use the same one, and it moves with the photo's edits. Delete it to detect again.

/** Long edge of the mask */
const MASK_EDGE = 2048
/** BiRefNet takes a square image of this size */
const MODEL_EDGE = 1024
const VISION_TIMEOUT_MS = 30_000
const MODEL_TIMEOUT_MS = 180_000

/** `<folder>/.darkroom/<photo>.subject.png` */
export const subjectPath = (photo: string): string => path.join(path.dirname(photo), EDITS_DIR, `${path.basename(photo)}.subject.png`)

/** Files made by scripts/prepare-subject.cjs */
const resource = (...p: string[]): string => path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'), ...p)

interface Pixels {
  width: number
  height: number
  /** 8-bit sRGB, top row first */
  rgb: Buffer
}

/** The photo as the editor shows it before any edits: upright, and for RAW files the same decode */
async function photoPixels(file: string, kind: MediaKind): Promise<Pixels> {
  if (kind !== 'raw') {
    const { data, info } = await sharp(await getProxy(file, kind))
      .resize(MASK_EDGE, MASK_EDGE, { fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    return { width: info.width, height: info.height, rgb: data }
  }
  const img = await decodeRaw(file, 'proxy')
  const { data, info } = await sharp(img.data, { raw: { width: img.width, height: img.height, channels: 3 } })
    .pipelineColourspace('rgb16')
    .resize(MASK_EDGE, MASK_EDGE, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('rgb16')
    .raw({ depth: 'ushort' })
    .toBuffer({ resolveWithObject: true })
  const linear = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2)
  // Camera RGB → sRGB as shot, about as bright as the camera's own JPEG
  const gain = 2 ** img.baseline / 65535
  const m = rawColorMatrix(img.color, 0, 0).map((v) => v * gain)
  const encode = Uint8Array.from({ length: 4097 }, (_, i) => {
    const v = i / 4096
    return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055))
  })
  const rgb = Buffer.alloc(linear.length)
  for (let i = 0; i < linear.length; i += 3)
    for (let c = 0; c < 3; c++) {
      const v = m[c * 3] * linear[i] + m[c * 3 + 1] * linear[i + 1] + m[c * 3 + 2] * linear[i + 2]
      rgb[i + c] = encode[Math.round(4096 * Math.min(1, Math.max(0, v)))]
    }
  return { width: info.width, height: info.height, rgb }
}

/** Apple Vision; an empty mask when the photo has no subject. Rejects when Vision cannot be used. */
function withVision({ width, height, rgb }: Pixels): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const child = spawn(resource('bin', 'subject-vision'), [String(width), String(height)], { timeout: VISION_TIMEOUT_MS })
    const out: Buffer[] = []
    let message = ''
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => (message += d.toString()))
    child.on('error', reject)
    child.on('close', (code) => {
      const mask = Buffer.concat(out)
      if (code !== 0) reject(new Error(message.trim() || `The Vision helper stopped (${code})`))
      else if (!mask.length) resolve(new Uint8Array(width * height))
      else if (mask.length !== width * height) reject(new Error('The Vision helper returned an incomplete mask'))
      else resolve(mask)
    })
    // The helper can stop before it has read everything (an older macOS); 'close' reports that
    child.stdin.on('error', () => undefined)
    child.stdin.end(rgb)
  })
}

/** BiRefNet lite in its own process: it needs several GB for a few seconds, all given back at the end */
async function withModel({ width, height, rgb }: Pixels): Promise<Uint8Array> {
  const model = resource('models', 'birefnet-lite.onnx')
  await fs.access(model).catch(() => {
    throw new Error('The BiRefNet model is not installed (run "npm run subject:model")')
  })
  const input = await sharp(rgb, { raw: { width, height, channels: 3 } }).resize(MODEL_EDGE, MODEL_EDGE, { fit: 'fill' }).raw().toBuffer()
  const child = utilityProcess.fork(path.join(__dirname, 'subjectWorker.js'), [], { serviceName: 'Darkroom Subject Detection' })
  try {
    const small = await new Promise<Uint8Array>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Subject detection took too long')), MODEL_TIMEOUT_MS)
      child.once('exit', (code) => {
        clearTimeout(timeout)
        reject(new Error(`Subject detection stopped (${code}); the computer may not have enough free memory`))
      })
      child.once('message', (reply: SubjectReply) => {
        clearTimeout(timeout)
        if ('error' in reply) reject(new Error(reply.error))
        else resolve(reply.mask)
      })
      const request: SubjectRequest = { model, edge: MODEL_EDGE, rgb: new Uint8Array(input) }
      child.postMessage(request)
    })
    return await sharp(small, { raw: { width: MODEL_EDGE, height: MODEL_EDGE, channels: 1 } })
      .resize(width, height, { fit: 'fill' })
      .extractChannel(0)
      .raw()
      .toBuffer()
  } finally {
    child.kill()
  }
}

async function detect(file: string, kind: MediaKind): Promise<Buffer> {
  const photo = await photoPixels(file, kind)
  let mask: Uint8Array | null = null
  if (process.platform === 'darwin') {
    mask = await withVision(photo).catch((err: Error) => {
      console.warn(`Apple Vision not available, using BiRefNet: ${err.message}`)
      return null
    })
  }
  mask ??= await withModel(photo)
  const refined = refineMask(photo.rgb, mask, photo.width, photo.height)
  return sharp(refined, { raw: { width: photo.width, height: photo.height, channels: 1 } })
    .toColourspace('b-w')
    .png()
    .toBuffer()
}

/** The saved mask, or null when there is none or the photo file is newer than it */
async function saved(file: string): Promise<Buffer | null> {
  try {
    const [photo, mask] = await Promise.all([fs.stat(file), fs.stat(subjectPath(file))])
    return mask.mtimeMs >= photo.mtimeMs ? await fs.readFile(subjectPath(file)) : null
  } catch {
    return null
  }
}

async function save(file: string, png: Buffer): Promise<void> {
  await makeEditsDir(path.dirname(file))
  const out = subjectPath(file)
  const tmp = path.join(path.dirname(out), `.${path.basename(out)}.${process.pid}.tmp`)
  await fs.writeFile(tmp, png)
  await fs.rename(tmp, out)
}

const inFlight = new Map<string, Promise<Buffer>>()
/** Masks of photos on a drive that cannot be written to; the last few, for this session */
const unsaved = new Map<string, Buffer>()
const MAX_UNSAVED = 20
// One detection at a time: the model needs a lot of memory
let queue: Promise<unknown> = Promise.resolve()

/** The photo's subject mask as a grey PNG (white = subject; all black = no subject found) */
export function subjectMask(file: string, kind: MediaKind): Promise<Buffer> {
  const running = inFlight.get(file)
  if (running) return running
  const task = (async () => {
    const ready = (await saved(file)) ?? unsaved.get(file)
    if (ready) return ready
    const job = queue.then(() => detect(file, kind))
    queue = job.catch(() => undefined)
    const png = await job
    await save(file, png).catch((err: Error) => {
      console.warn(`Subject mask of ${file} not saved:`, err.message)
      unsaved.set(file, png)
      if (unsaved.size > MAX_UNSAVED) unsaved.delete(unsaved.keys().next().value!)
    })
    return png
  })().finally(() => inFlight.delete(file))
  inFlight.set(file, task)
  return task
}

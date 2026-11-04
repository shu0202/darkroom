import path from 'node:path'
import { app, BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'
import type { EditParams } from '../shared/edits'
import type { RenderChunk, RenderJob, RenderResult } from '../shared/types'

// A hidden window that runs the editor's GPU pipeline for the main process: edited thumbnails,
// edited previews and exports all come out of the same code as the editor canvas.
// Jobs run one at a time; a full-resolution render needs a lot of GPU memory.

const PREVIEW_TIMEOUT_MS = 60_000
const EXPORT_TIMEOUT_MS = 10 * 60_000

interface Pending {
  job: RenderJob
  resolve(result: RenderResult): void
  reject(err: Error): void
  onChunk?(chunk: RenderChunk): void
}

let worker: BrowserWindow | null = null
let ready: Promise<void> | null = null
let markReady: (() => void) | null = null
let nextId = 1
let chain: Promise<unknown> = Promise.resolve()
const pending = new Map<number, Pending>()

function failAll(reason: string): void {
  for (const p of pending.values()) p.reject(new Error(reason))
  pending.clear()
}

function start(): Promise<void> {
  if (worker && ready) return ready
  worker = new BrowserWindow({
    show: false,
    width: 400,
    height: 300,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      // Hidden windows are throttled by default; renders must not wait for that
      backgroundThrottling: false
    }
  })
  ready = new Promise((resolve) => (markReady = resolve))
  worker.webContents.on('render-process-gone', () => {
    failAll('The render worker stopped')
    worker = null
    ready = null
  })
  worker.on('closed', () => {
    failAll('The render worker closed')
    worker = null
    ready = null
  })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void worker.loadURL(`${process.env.ELECTRON_RENDERER_URL}#render-worker`)
  } else {
    void worker.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: 'render-worker' })
  }
  return ready
}

const fromWorker = (e: IpcMainEvent): boolean => !!worker && e.sender === worker.webContents

export function registerRenderWorker(): void {
  ipcMain.on('render:ready', (e) => {
    if (fromWorker(e)) markReady?.()
  })
  ipcMain.on('render:chunk', (e, id: number, chunk: RenderChunk) => {
    if (fromWorker(e)) pending.get(id)?.onChunk?.(chunk)
  })
  ipcMain.on('render:done', (e, id: number, result: RenderResult) => {
    if (!fromWorker(e)) return
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    if (result.error) p.reject(new Error(result.error))
    else p.resolve(result)
  })
  app.on('before-quit', () => worker?.destroy())
}

function run(job: Omit<RenderJob, 'id'>, onChunk?: (chunk: RenderChunk) => void): Promise<RenderResult> {
  const task = chain.then(async () => {
    await start()
    const id = nextId++
    const full: RenderJob = { ...job, id }
    return new Promise<RenderResult>((resolve, reject) => {
      const timeout = setTimeout(
        () => {
          pending.delete(id)
          reject(new Error('Rendering took too long'))
        },
        job.kind === 'export' ? EXPORT_TIMEOUT_MS : PREVIEW_TIMEOUT_MS
      )
      pending.set(id, {
        job: full,
        onChunk,
        resolve: (r) => {
          clearTimeout(timeout)
          resolve(r)
        },
        reject: (err) => {
          clearTimeout(timeout)
          reject(err)
        }
      })
      worker!.webContents.send('render:job', full)
    })
  })
  // The next job waits for this one, whether it worked or not
  chain = task.catch(() => undefined)
  return task
}

/** JPEG of the edited photo at the source's size (the editor proxy). */
export async function renderPreview(url: string, params: EditParams): Promise<Buffer> {
  const r = await run({ kind: 'preview', url, params })
  if (!r.data) throw new Error('The render worker returned no image')
  return Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength)
}

/** Full-size render, delivered as RGB rows (top first) through `onChunk`. */
export async function renderExport(
  url: string,
  params: EditParams,
  depth: 8 | 16,
  onChunk: (chunk: RenderChunk) => void
): Promise<{ width: number; height: number }> {
  const r = await run({ kind: 'export', url, params, depth }, onChunk)
  if (!r.width || !r.height) throw new Error('The render worker returned no size')
  return { width: r.width, height: r.height }
}

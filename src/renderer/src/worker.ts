import type { RenderJob, RenderResult } from '../../shared/types'
import { EditPipeline } from './lib/gl/pipeline'
import { isLinear, loadSource, sourceSize, type EditSource } from './lib/gl/source'
import { loadCameraProfile } from './lib/cameraProfiles'
import { dcpName } from '../../shared/edits'
import { loadLut } from './lib/luts'
import { loadSubject, subjectUrl } from './lib/subject'
import { usesSubject } from '../../shared/masks'

// Runs in the hidden render worker window (index.html#render-worker): renders jobs from the
// main process with the same pipeline as the editor.

/** Floats read back per export chunk; keeps each read and each IPC message moderate */
const CHUNK_FLOATS = 8_000_000

export function startRenderWorker(): void {
  let canvas = document.createElement('canvas')
  let pipeline = new EditPipeline(canvas)
  // The editor proxy of the last preview stays loaded: thumbnails of one photo come in a row
  let loaded: string | null = null
  let source: EditSource | null = null

  const run = async (job: RenderJob): Promise<RenderResult> => {
    if (loaded !== job.url) {
      loaded = null
      // Photos load as images; RAW files as the 16-bit linear LibRaw decode
      source = await loadSource(job.url)
      const [w, h] = sourceSize(source)
      const max = pipeline.maxTextureSize
      if (w > max || h > max) {
        throw new Error(`The photo is ${w} × ${h}; this GPU renders at most ${max} px per side`)
      }
      pipeline.setSource(source)
      loaded = job.url
    }

    // The pipeline renders synchronously, so the photo's LUT and camera profile must be loaded first
    if (job.params.profile.lut) await loadLut(job.params.profile.lut)
    const profile = dcpName(job.params.profile.camera)
    if (profile && source && isLinear(source)) await loadCameraProfile(source.camera, profile)

    // Without its mask the render would be wrong, so a failure here fails the job
    pipeline.setSubject(usesSubject(job.params.masks) ? (await loadSubject(subjectUrl(job.url))).image : null)

    if (job.kind === 'preview') {
      pipeline.render(job.params)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92))
      if (!blob) throw new Error('Could not encode the preview')
      return { data: new Uint8Array(await blob.arrayBuffer()) }
    }

    const depth = job.depth ?? 8
    const [width, height] = pipeline.renderOffscreen(job.params)
    const rowsPerChunk = Math.max(1, Math.floor(CHUNK_FLOATS / (width * 4)))
    for (let y = 0; y < height; y += rowsPerChunk) {
      const rows = Math.min(rowsPerChunk, height - y)
      window.api.renderChunk(job.id, { y, rows, width, height, data: pipeline.readRows(y, rows, depth) })
    }
    return { width, height }
  }

  window.api.onRenderJob((job) => {
    run(job)
      .then(
        (result) => window.api.renderDone(job.id, result),
        (err: unknown) => window.api.renderDone(job.id, { error: err instanceof Error ? err.message : String(err) })
      )
      .finally(() => {
        // A full-size render holds a lot of GPU memory; start clean after it
        if (job.kind === 'export' || job.url.startsWith('photo://full/') || job.url.includes('&size=full')) {
          pipeline.dispose()
          // dispose() loses the canvas's WebGL context for good, so the next pipeline needs a new canvas
          canvas = document.createElement('canvas')
          pipeline = new EditPipeline(canvas)
          loaded = null
          source = null
        }
      })
  })
  window.api.renderReady()
}

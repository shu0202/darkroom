import { useEffect, useState } from 'react'
import type { EditParams } from '../../../shared/edits'
import { applyPreset, type Preset } from '../../../shared/presets'
import { EditPipeline } from './gl/pipeline'
import { isLinear, shrinkLinear, sourceSize, type EditSource } from './gl/source'

/** Long edge of a preset thumbnail, in pixels (sharp at 2× in a three-column grid) */
const THUMB_EDGE = 240
/** Pause after the last edit before the thumbnails are drawn again */
const DELAY_MS = 250

/**
 * Small previews of the photo with each preset applied, like Lightroom's preset thumbnails.
 * A second, small pipeline draws them from a downscaled copy of the source, so the editor's own
 * canvas is never touched and each thumbnail costs very little.
 */
export function usePresetThumbs(
  source: EditSource | null,
  params: EditParams,
  presets: Preset[],
  enabled: boolean
): Record<string, string> {
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [renderer, setRenderer] = useState<{ pipeline: EditPipeline; canvas: HTMLCanvasElement } | null>(null)

  // One small WebGL context while the Presets panel is open; released when it closes
  useEffect(() => {
    if (!enabled || !source) return
    let small: EditSource | HTMLCanvasElement
    if (isLinear(source)) {
      small = shrinkLinear(source, THUMB_EDGE)
    } else {
      const [w, h] = sourceSize(source)
      const k = Math.min(1, THUMB_EDGE / Math.max(w, h))
      small = document.createElement('canvas')
      small.width = Math.max(1, Math.round(w * k))
      small.height = Math.max(1, Math.round(h * k))
      small.getContext('2d')?.drawImage(source, 0, 0, small.width, small.height)
    }
    const canvas = document.createElement('canvas')
    let pipeline: EditPipeline
    try {
      pipeline = new EditPipeline(canvas)
      pipeline.setSource(small)
    } catch {
      // Thumbnails are a convenience: the list still works with names only
      return
    }
    setRenderer({ pipeline, canvas })
    return () => {
      setRenderer(null)
      pipeline.dispose()
      canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }, [enabled, source])

  useEffect(() => {
    if (!renderer) return
    const t = window.setTimeout(() => {
      const next: Record<string, string> = {}
      for (const preset of presets) {
        renderer.pipeline.render(applyPreset(params, preset))
        next[preset.id] = renderer.canvas.toDataURL('image/jpeg', 0.85)
      }
      setThumbs(next)
    }, DELAY_MS)
    return () => clearTimeout(t)
  }, [renderer, params, presets])

  return thumbs
}

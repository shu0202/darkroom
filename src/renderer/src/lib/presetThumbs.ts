import { useEffect, useRef, useState } from 'react'
import type { EditParams } from '../../../shared/edits'
import { applyPreset, type Preset } from '../../../shared/presets'
import { EditPipeline } from './gl/pipeline'
import type { SubjectMask } from './subject'
import { isLinear, shrinkLinear, sourceSize, type EditSource } from './gl/source'

/** Long edge of a preset thumbnail, in pixels (sharp at 2× in a three-column grid) */
const THUMB_EDGE = 240
/** Pause after the last edit before the thumbnails are drawn again */
const DELAY_MS = 250
/** Thumbnails drawn between two frames */
const PER_FRAME = 6

const presetKey = (p: Preset): string => JSON.stringify(p.params)

/**
 * Small previews of the photo with each shown preset applied, like Lightroom's preset thumbnails.
 * A second, small pipeline draws them from a downscaled copy of the source, so the editor's own
 * canvas is never touched and each thumbnail costs very little.
 */
export function usePresetThumbs(
  source: EditSource | null,
  params: EditParams,
  presets: Preset[],
  enabled: boolean,
  /** The photo's subject mask, when the edits or a shown preset use it */
  subject: SubjectMask | null
): Record<string, string> {
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const thumbsRef = useRef<Record<string, string>>({})
  const keys = useRef<Record<string, string>>({})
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

  // Thumbnails are drawn for the presets the panel shows (a large pack has hundreds), a few per
  // frame so the panel stays responsive; they are kept until the photo's edits change
  const drawnFor = useRef<{ params: EditParams | null; renderer: unknown; subject: SubjectMask | null }>({ params: null, renderer: null, subject: null })
  useEffect(() => {
    if (!renderer) return
    let timer = 0
    const start = window.setTimeout(() => {
      let cache = thumbsRef.current
      if (drawnFor.current.params !== params || drawnFor.current.renderer !== renderer || drawnFor.current.subject !== subject) {
        cache = {}
        drawnFor.current = { params, renderer, subject }
        renderer.pipeline.setSubject(subject?.image ?? null)
      }
      const todo = presets.filter((p) => !(p.id in cache) || cache[p.id] === undefined)
      // A preset whose file changed (same id, other settings) is drawn again
      const changed = presets.filter((p) => cache[p.id] !== undefined && keys.current[p.id] !== presetKey(p))
      const queue = [...changed, ...todo.filter((p) => !changed.includes(p))]
      const step = (): void => {
        const next = { ...cache }
        for (const preset of queue.splice(0, PER_FRAME)) {
          renderer.pipeline.render(applyPreset(params, preset))
          next[preset.id] = renderer.canvas.toDataURL('image/jpeg', 0.85)
          keys.current[preset.id] = presetKey(preset)
        }
        cache = next
        thumbsRef.current = next
        setThumbs(next)
        if (queue.length) timer = window.setTimeout(step, 0)
      }
      if (queue.length) step()
      else if (thumbsRef.current !== cache) {
        thumbsRef.current = cache
        setThumbs(cache)
      }
    }, DELAY_MS)
    return () => {
      clearTimeout(start)
      clearTimeout(timer)
    }
  }, [renderer, params, presets, subject])

  return thumbs
}

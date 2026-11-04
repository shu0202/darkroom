import { useCallback, useEffect, useRef, useState } from 'react'
import type { ZoomCommand } from '../../../shared/types'

// Scale 1 = the photo fits the stage. Offsets are in screen pixels from the stage center.
interface View {
  s: number
  x: number
  y: number
}

const FIT: View = { s: 1, x: 0, y: 0 }
const STEP = 1.25
/** How far past actual pixels the photo can go */
const MAX_OVER_ACTUAL = 4
const DRAG_SLOP = 3

export interface PanZoom {
  /** Transform for the photo */
  style: React.CSSProperties
  zoomed: boolean
  panning: boolean
  /** Zoom relative to the photo's own pixels, for example 0.35 or 2 */
  actual: number | null
  command(cmd: ZoomCommand): void
  /** Pointer and double-click handlers for the photo */
  handlers: {
    onPointerDown(e: React.PointerEvent): void
    onPointerMove(e: React.PointerEvent): void
    onPointerUp(e: React.PointerEvent): void
    onDoubleClick(e: React.MouseEvent): void
  }
  /** True once after a pan, so the click that ends a drag does not close the viewer */
  wasPan(): boolean
}

/** Zoom and pan like macOS Preview: pinch or ⌘-scroll to zoom, scroll or drag to pan, double-click to toggle. */
export function usePanZoom(
  stage: React.RefObject<HTMLElement | null>,
  img: React.RefObject<HTMLImageElement | HTMLCanvasElement | null>,
  resetKey: string
): PanZoom {
  const [view, setView] = useState<View>(FIT)
  const [smooth, setSmooth] = useState(false)
  const [panning, setPanning] = useState(false)
  const [, setLayout] = useState(0)
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const panned = useRef(false)

  useEffect(() => setView(FIT), [resetKey])

  // Layout size of the photo at fit (the transform does not change it) and of the stage
  const sizes = useCallback(() => {
    const el = img.current
    const st = stage.current
    if (!el || !st || !el.offsetWidth) return null
    const nat = el instanceof HTMLCanvasElement ? el.width : el.naturalWidth
    return { w: el.offsetWidth, h: el.offsetHeight, W: st.clientWidth, H: st.clientHeight, nat }
  }, [img, stage])

  const maxScale = useCallback((): number => {
    const z = sizes()
    return z && z.nat ? Math.max(STEP, (z.nat / z.w) * MAX_OVER_ACTUAL) : 8
  }, [sizes])

  // A zoomed photo can move until its edge reaches the stage edge; a smaller one stays centered
  const clamp = useCallback(
    (v: View): View => {
      const z = sizes()
      if (!z || v.s <= 1) return FIT
      const limX = Math.max(0, (v.s * z.w - z.W) / 2)
      const limY = Math.max(0, (v.s * z.h - z.H) / 2)
      return { s: v.s, x: Math.min(limX, Math.max(-limX, v.x)), y: Math.min(limY, Math.max(-limY, v.y)) }
    },
    [sizes]
  )

  /** Zooms to scale `next`, keeping the point under (clientX, clientY) in place */
  const zoomTo = useCallback(
    (next: number | ((s: number) => number), at?: { x: number; y: number }, animate = false) => {
      const rect = stage.current?.getBoundingClientRect()
      if (!rect) return
      setSmooth(animate)
      setView((v) => {
        const target = typeof next === 'function' ? next(v.s) : next
        const s = Math.min(maxScale(), Math.max(1, target))
        const px = at ? at.x - (rect.left + rect.width / 2) : 0
        const py = at ? at.y - (rect.top + rect.height / 2) : 0
        const k = s / v.s
        return clamp({ s, x: px - k * (px - v.x), y: py - k * (py - v.y) })
      })
    },
    [stage, clamp, maxScale]
  )

  // Scale at which one photo pixel is one screen pixel
  const actualScale = useCallback((): number => {
    const z = sizes()
    return z && z.nat ? z.nat / z.w : 1
  }, [sizes])

  const command = useCallback(
    (cmd: ZoomCommand) => {
      if (cmd === 'in') zoomTo((s) => s * STEP, undefined, true)
      else if (cmd === 'out') zoomTo((s) => s / STEP, undefined, true)
      else if (cmd === 'fit') zoomTo(1, undefined, true)
      else zoomTo(actualScale(), undefined, true)
    },
    [zoomTo, actualScale]
  )

  // Wheel needs a non-passive listener to stop the page from scrolling or zooming
  useEffect(() => {
    const st = stage.current
    if (!st) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      // A trackpad pinch arrives as a wheel event with ctrlKey set
      if (e.ctrlKey || e.metaKey) {
        const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
        zoomTo((s) => s * Math.exp(-e.deltaY * lines * 0.01), { x: e.clientX, y: e.clientY })
      } else {
        setSmooth(false)
        setView((v) => (v.s > 1 ? clamp({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }) : v))
      }
    }
    st.addEventListener('wheel', onWheel, { passive: false })
    return () => st.removeEventListener('wheel', onWheel)
  }, [stage, zoomTo, clamp])

  // Keep the photo inside the stage when the window changes size
  useEffect(() => {
    const st = stage.current
    if (!st) return
    const ro = new ResizeObserver(() => {
      setView((v) => clamp(v))
      setLayout((n) => n + 1)
    })
    ro.observe(st)
    return () => ro.disconnect()
  }, [stage, clamp])

  const handlers: PanZoom['handlers'] = {
    onPointerDown: (e) => {
      if (e.button !== 0 || view.s <= 1) return
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
      setSmooth(false)
      setPanning(true)
    },
    onPointerMove: (e) => {
      const d = drag.current
      if (!d || d.id !== e.pointerId) return
      const dx = e.clientX - d.x
      const dy = e.clientY - d.y
      if (!d.moved && Math.hypot(dx, dy) < DRAG_SLOP) return
      d.moved = true
      d.x = e.clientX
      d.y = e.clientY
      setView((v) => clamp({ ...v, x: v.x + dx, y: v.y + dy }))
    },
    onPointerUp: (e) => {
      const d = drag.current
      if (!d || d.id !== e.pointerId) return
      panned.current = d.moved
      drag.current = null
      setPanning(false)
    },
    onDoubleClick: (e) => {
      const actual = actualScale()
      const target = view.s > 1 ? 1 : actual > 1.05 ? actual : 2
      zoomTo(target, { x: e.clientX, y: e.clientY }, true)
    }
  }

  const wasPan = (): boolean => {
    const p = panned.current
    panned.current = false
    return p
  }

  const z = sizes()
  return {
    style: {
      transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`,
      transition: smooth ? 'transform 0.18s ease-out' : undefined
    },
    zoomed: view.s > 1,
    panning,
    actual: z && z.nat ? (view.s * z.w) / z.nat : null,
    command,
    handlers,
    wasPan
  }
}

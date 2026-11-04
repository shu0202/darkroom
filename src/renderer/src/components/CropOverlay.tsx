import { useEffect, useState } from 'react'
import { MIN_CROP, type CropRect } from '../../../shared/edits'

interface Props {
  /** The editor canvas; it shows the whole frame while the crop tool is open */
  canvas: HTMLCanvasElement | null
  /** The element the overlay is positioned in (the canvas's parent) */
  holder: HTMLElement | null
  crop: CropRect
  /** Locked pixel ratio (width / height), or null for free */
  aspect: number | null
  /** Frame size in pixels, to turn the pixel ratio into a ratio of fractions */
  frame: [number, number]
  onChange(crop: CropRect): void
  onCommit(): void
}

/** -1 = left / top side, 1 = right / bottom side, 0 = not this axis */
type Side = -1 | 0 | 1

const HANDLES: { id: string; sx: Side; sy: Side }[] = [
  { id: 'nw', sx: -1, sy: -1 },
  { id: 'n', sx: 0, sy: -1 },
  { id: 'ne', sx: 1, sy: -1 },
  { id: 'e', sx: 1, sy: 0 },
  { id: 'se', sx: 1, sy: 1 },
  { id: 's', sx: 0, sy: 1 },
  { id: 'sw', sx: -1, sy: 1 },
  { id: 'w', sx: -1, sy: 0 }
]

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const r4 = (v: number): number => Math.round(v * 10000) / 10000

/** New crop for a drag of (dx, dy) frame fractions on the sides (sx, sy). `ratio` = locked w / h in fractions. */
export function resizeCrop(start: CropRect, sx: Side, sy: Side, dx: number, dy: number, ratio: number | null): CropRect {
  let left = start.x
  let right = start.x + start.w
  let top = start.y
  let bottom = start.y + start.h
  if (sx === -1) left = clamp(left + dx, 0, right - MIN_CROP)
  if (sx === 1) right = clamp(right + dx, left + MIN_CROP, 1)
  if (sy === -1) top = clamp(top + dy, 0, bottom - MIN_CROP)
  if (sy === 1) bottom = clamp(bottom + dy, top + MIN_CROP, 1)

  if (ratio) {
    if (sx && sy) {
      // Corner: the opposite corner stays; the width leads, the height follows the ratio
      const maxW = sx === 1 ? 1 - start.x : start.x + start.w
      const maxH = sy === 1 ? 1 - start.y : start.y + start.h
      let w = right - left
      let h = w / ratio
      if (h > maxH) {
        h = maxH
        w = h * ratio
      }
      w = Math.min(w, maxW)
      h = w / ratio
      if (sx === 1) right = left + w
      else left = right - w
      if (sy === 1) bottom = top + h
      else top = bottom - h
    } else if (sx) {
      // Side edge: the height follows, centered on the old center
      const cy = start.y + start.h / 2
      let w = right - left
      let h = w / ratio
      const maxH = 2 * Math.min(cy, 1 - cy)
      if (h > maxH) {
        h = maxH
        w = h * ratio
        if (sx === 1) right = left + w
        else left = right - w
      }
      top = cy - h / 2
      bottom = cy + h / 2
    } else if (sy) {
      const cx = start.x + start.w / 2
      let h = bottom - top
      let w = h * ratio
      const maxW = 2 * Math.min(cx, 1 - cx)
      if (w > maxW) {
        w = maxW
        h = w / ratio
        if (sy === 1) bottom = top + h
        else top = bottom - h
      }
      left = cx - w / 2
      right = cx + w / 2
    }
  }
  return { x: r4(left), y: r4(top), w: r4(right - left), h: r4(bottom - top) }
}

export default function CropOverlay({ canvas, holder, crop, aspect, frame, onChange, onCommit }: Props): React.JSX.Element | null {
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null)

  // Follow the canvas on every frame: its place changes with rotation, the window, and the
  // zoom animation (a CSS transform, which no resize event reports)
  useEffect(() => {
    if (!canvas || !holder) return
    let raf = 0
    let last = ''
    const measure = (): void => {
      const c = canvas.getBoundingClientRect()
      const h = holder.getBoundingClientRect()
      const next = { left: c.left - h.left, top: c.top - h.top, width: c.width, height: c.height }
      const key = JSON.stringify(next)
      if (key !== last) {
        last = key
        setBox(next)
      }
      raf = requestAnimationFrame(measure)
    }
    measure()
    return () => cancelAnimationFrame(raf)
  }, [canvas, holder])

  if (!box) return null
  const ratio = aspect ? (aspect * frame[1]) / frame[0] : null

  const drag = (e: React.PointerEvent, apply: (dx: number, dy: number) => CropRect): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const sx = e.clientX
    const sy = e.clientY
    const onMove = (ev: PointerEvent): void => onChange(apply((ev.clientX - sx) / box.width, (ev.clientY - sy) / box.height))
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      onCommit()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const start = crop
  const rect = { left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }
  return (
    <div className="crop-layer" style={box}>
      {/* The shade is clipped to the photo; the handles are not, so they can be grabbed at the edges */}
      <div className="crop-shade">
        <div className="crop-hole" style={rect} />
      </div>
      <div
        className="crop-box"
        style={rect}
        onPointerDown={(e) =>
          drag(e, (dx, dy) => ({
            ...start,
            x: r4(clamp(start.x + dx, 0, 1 - start.w)),
            y: r4(clamp(start.y + dy, 0, 1 - start.h))
          }))
        }
      >
        <div className="crop-thirds" />
        {HANDLES.map((h) => (
          <span
            key={h.id}
            className={`crop-handle ${h.id}`}
            onPointerDown={(e) => drag(e, (dx, dy) => resizeCrop(start, h.sx, h.sy, dx, dy, ratio))}
          />
        ))}
      </div>
    </div>
  )
}

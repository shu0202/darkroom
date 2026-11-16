import { useEffect, useState } from 'react'
import type { Geometry } from '../../../shared/edits'
import { sourceToOutput } from '../lib/gl/geometry'

interface Props {
  canvas: HTMLCanvasElement | null
  holder: HTMLElement | null
  /** Source photo size in pixels */
  src: [number, number]
  geometry: Geometry
  /** 0 … 25 %: the band on each side of the scan that the levels leave out */
  border: number
}

interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Film conversion's Ignore border on the photo: a dashed line around the area the levels are
 * measured on, with the left-out band darkened a little. The border is in scan coordinates, so the
 * line follows crop and rotation. It does not take pointer events.
 */
export default function BorderOverlay({ canvas, holder, src, geometry, border }: Props): React.JSX.Element | null {
  const [rect, setRect] = useState<Rect | null>(null)

  // Follow the canvas on every frame (zoom, pan and window size move it)
  useEffect(() => {
    if (!canvas || !holder) return
    let raf = 0
    let last = ''
    const tick = (): void => {
      const c = canvas.getBoundingClientRect()
      const h = holder.getBoundingClientRect()
      const next = { left: c.left - h.left, top: c.top - h.top, width: c.width, height: c.height }
      const key = `${next.left}|${next.top}|${next.width}|${next.height}`
      if (key !== last) {
        last = key
        setRect(next)
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [canvas, holder])

  if (!rect || border <= 0) return null
  const [W, H] = src
  const point = (u: number, v: number): string => {
    const [x, y] = sourceToOutput(W, H, geometry, u, v)
    return `${(rect.left + x * rect.width).toFixed(1)},${(rect.top + y * rect.height).toFixed(1)}`
  }
  const b = border / 100
  const inner = [point(b, b), point(1 - b, b), point(1 - b, 1 - b), point(b, 1 - b)]
  const outer = [point(0, 0), point(1, 0), point(1, 1), point(0, 1)]

  return (
    <svg className="border-overlay" aria-hidden="true">
      <defs>
        <clipPath id="border-overlay-clip">
          <rect x={rect.left} y={rect.top} width={rect.width} height={rect.height} />
        </clipPath>
      </defs>
      <g clipPath="url(#border-overlay-clip)">
        <path d={`M${outer.join('L')}Z M${inner.join('L')}Z`} fillRule="evenodd" className="border-overlay-band" />
        <polygon points={inner.join(' ')} className="border-overlay-line dark" />
        <polygon points={inner.join(' ')} className="border-overlay-line" />
      </g>
    </svg>
  )
}

import { useMemo, useRef, useState } from 'react'
import {
  identityCurve,
  MAX_CURVE_POINTS,
  type CurveChannel,
  type CurvePoint,
  type Curves
} from '../../../shared/edits'
import { makeCurve } from '../lib/curves'
import type { Histogram } from '../lib/gl/pipeline'

interface Props {
  curves: Curves
  /** Levels of the image going into the curves, drawn behind the graph */
  histogram?: Histogram | null
  /** Live change while dragging */
  onChange(next: Curves): void
  /** Makes the change an undo step */
  onCommit(next?: Curves): void
}

const CHANNELS: { id: CurveChannel; label: string; name: string; color: string }[] = [
  { id: 'rgb', label: 'RGB', name: 'RGB curve (all channels)', color: '#e8e8e8' },
  { id: 'red', label: 'R', name: 'Red curve', color: '#ff5a5a' },
  { id: 'green', label: 'G', name: 'Green curve', color: '#4fd16b' },
  { id: 'blue', label: 'B', name: 'Blue curve', color: '#4f9cff' }
]

/** SVG units; the curve area is SIZE × SIZE */
const SIZE = 256
/** Points closer than this (0–1) in x cannot pass each other */
const MIN_GAP = 0.01
/** Pointer distance (SVG units) that grabs an existing point */
const GRAB = 10

const isIdentity = (pts: CurvePoint[]): boolean =>
  JSON.stringify(pts) === JSON.stringify(identityCurve())

const path = (fn: (x: number) => number): string => {
  let d = ''
  for (let i = 0; i <= 128; i++) {
    const x = i / 128
    d += `${i ? 'L' : 'M'}${(x * SIZE).toFixed(1)},${((1 - fn(x)) * SIZE).toFixed(1)}`
  }
  return d
}

export default function CurveEditor({ curves, histogram, onChange, onCommit }: Props): React.JSX.Element {
  const [channel, setChannel] = useState<CurveChannel>('rgb')
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<{ index: number } | null>(null)
  const points = curves[channel]
  const active = CHANNELS.find((c) => c.id === channel)!

  const paths = useMemo(
    () => Object.fromEntries(CHANNELS.map((c) => [c.id, path(makeCurve(curves[c.id]))])) as Record<CurveChannel, string>,
    [curves]
  )

  const bars = useMemo(() => (histogram ? histogramPaths(histogram) : null), [histogram])

  const toUnit = (e: React.PointerEvent | React.MouseEvent): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    const y = 1 - (e.clientY - r.top) / r.height
    return [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]
  }

  const withPoints = (pts: CurvePoint[]): Curves => ({ ...curves, [channel]: pts })

  /** Index of the point under the pointer, or -1 */
  const pointAt = (e: React.PointerEvent | React.MouseEvent): number => {
    const [x, y] = toUnit(e)
    const scale = SIZE / svgRef.current!.getBoundingClientRect().width
    return points.findIndex(([px, py]) => Math.hypot((px - x) * SIZE, (py - y) * SIZE) <= GRAB * scale)
  }

  const onDown = (e: React.PointerEvent<SVGSVGElement>): void => {
    if (e.button !== 0) return
    const [x] = toUnit(e)
    let index = pointAt(e)
    if (index === -1) {
      // Add a point on the curve under the pointer, then drag it
      if (points.length >= MAX_CURVE_POINTS) return
      const at = points.findIndex((p) => p[0] > x)
      if (at <= 0 || x - points[at - 1][0] < MIN_GAP || points[at][0] - x < MIN_GAP) return
      const next: CurvePoint[] = [...points.slice(0, at), [x, makeCurve(points)(x)], ...points.slice(at)]
      index = at
      onChange(withPoints(next))
    }
    drag.current = { index }
    svgRef.current!.setPointerCapture(e.pointerId)
  }

  const onMove = (e: React.PointerEvent<SVGSVGElement>): void => {
    const d = drag.current
    if (!d) return
    const [x, y] = toUnit(e)
    const pts = curves[channel].map((p) => [...p] as CurvePoint)
    const last = pts.length - 1
    // The end points only move up and down; inner points stay between their neighbors
    const nx =
      d.index === 0 ? 0 : d.index === last ? 1 : Math.min(pts[d.index + 1][0] - MIN_GAP, Math.max(pts[d.index - 1][0] + MIN_GAP, x))
    pts[d.index] = [Math.round(nx * 10000) / 10000, Math.round(y * 10000) / 10000]
    onChange(withPoints(pts))
  }

  const onUp = (): void => {
    if (!drag.current) return
    drag.current = null
    onCommit()
  }

  const removePoint = (index: number): void => {
    if (index <= 0 || index >= points.length - 1) return
    onCommit(withPoints(points.filter((_, i) => i !== index)))
  }

  return (
    <div className="curve-editor">
      <div className="curve-tabs" role="tablist" aria-label="Curve channel">
        {CHANNELS.map((c) => (
          <button
            key={c.id}
            role="tab"
            aria-selected={c.id === channel}
            className={c.id === channel ? 'curve-tab active' : 'curve-tab'}
            style={{ '--channel': c.color } as React.CSSProperties}
            onClick={() => setChannel(c.id)}
            title={c.name}
          >
            {c.label}
            {!isIdentity(curves[c.id]) && <span className="curve-dot" aria-label="changed" />}
          </button>
        ))}
        <span className="spacer" />
        {!isIdentity(points) && (
          <button className="link small" onClick={() => onCommit(withPoints(identityCurve()))}>
            Reset {active.label}
          </button>
        )}
      </div>

      <svg
        ref={svgRef}
        className="curve-graph"
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        // Pointer capture sends the double-click to the graph, so find the point from the position
        onDoubleClick={(e) => removePoint(pointAt(e))}
      >
        {bars && (
          <g className="curve-histogram">
            <path className="hist-r" d={bars.r} />
            <path className="hist-g" d={bars.g} />
            <path className="hist-b" d={bars.b} />
          </g>
        )}
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g} className="curve-grid">
            <line x1={g * SIZE} y1={0} x2={g * SIZE} y2={SIZE} />
            <line x1={0} y1={g * SIZE} x2={SIZE} y2={g * SIZE} />
          </g>
        ))}
        <line className="curve-diagonal" x1={0} y1={SIZE} x2={SIZE} y2={0} />
        {CHANNELS.filter((c) => c.id !== channel && !isIdentity(curves[c.id])).map((c) => (
          <path key={c.id} className="curve-line other" d={paths[c.id]} stroke={c.color} />
        ))}
        <path className="curve-line" d={paths[channel]} stroke={active.color} />
        {points.map(([x, y], i) => (
          <circle
            key={i}
            className="curve-point"
            cx={x * SIZE}
            cy={(1 - y) * SIZE}
            r={5}
            fill={active.color}
          />
        ))}
      </svg>
      <p className="muted small">Click to add a point · drag to move · double-click a point to remove it</p>
    </div>
  )
}

/**
 * Filled area per channel. Heights are scaled to the tallest bin, but pure black and pure
 * white are left out of that, so a clipped edge does not flatten the rest of the graph.
 */
function histogramPaths(h: Histogram): Record<'r' | 'g' | 'b', string> {
  let peak = 1
  for (const ch of [h.r, h.g, h.b]) for (let i = 1; i < 255; i++) peak = Math.max(peak, ch[i])
  const area = (bins: Uint32Array): string => {
    let d = `M0,${SIZE}`
    for (let i = 0; i < 256; i++) {
      const y = SIZE - Math.min(1, bins[i] / peak) * SIZE * 0.95
      d += `L${((i / 255) * SIZE).toFixed(1)},${y.toFixed(1)}`
    }
    return d + `L${SIZE},${SIZE}Z`
  }
  return { r: area(h.r), g: area(h.g), b: area(h.b) }
}

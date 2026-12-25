import { useEffect, useRef, useState } from 'react'
import type { Geometry } from '../../../shared/edits'
import type { BrushComponent, DrawnKind, LinearComponent, Mask, MaskComponent, MaskMode, RadialComponent } from '../../../shared/masks'
import { newId } from '../../../shared/masks'
import { outputToSource, sourceToOutput } from '../lib/gl/geometry'

/** What a drag on the photo does: draw a new component of this kind into the selected mask */
export interface MaskCreate {
  kind: DrawnKind
  mode: MaskMode
}

export interface BrushSettings {
  /** Diameter as a fraction of the photo's long edge */
  size: number
  feather: number
  flow: number
}

interface Props {
  canvas: HTMLCanvasElement | null
  holder: HTMLElement | null
  /** Source photo size in pixels (the mask coordinates are fractions of it) */
  src: [number, number]
  geometry: Geometry
  masks: Mask[]
  /** Middle of the photo's subject, for the pins of Subject masks */
  subjectCentre: [number, number]
  selected: string | null
  component: string | null
  create: MaskCreate | null
  brush: BrushSettings
  /** Alt held: the brush erases */
  erase: boolean
  onSelect(mask: string, component: string | null): void
  /** A drag on the photo made a new component (the mask's other components stay) */
  onCreated(component: MaskComponent): void
  /** A live change of one component; onCommit ends it as one undo step */
  onChange(component: MaskComponent): void
  onCommit(label: string): void
}

interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/** Where a mask's pin goes: its first component's anchor */
function anchor(c: MaskComponent, subjectCentre: [number, number]): [number, number] {
  if (c.kind === 'subject') return subjectCentre
  if (c.kind === 'linear') return [(c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2]
  if (c.kind === 'radial') return [c.cx, c.cy]
  const p = c.strokes[0]?.points
  return p ? [p[0], p[1]] : [0.5, 0.5]
}

const r4 = (v: number): number => Math.round(v * 10000) / 10000

/**
 * Mask pins and handles on the photo (Lightroom style): a pin per mask; the selected component's
 * handles (linear: three lines, ends and centre; radial: ellipse, centre, size and angle handles);
 * dragging on the photo draws a new linear or radial component, or paints with the brush.
 */
export default function MaskOverlay(props: Props): React.JSX.Element | null {
  const { canvas, holder, src, geometry, masks, selected, component, create, brush, erase } = props
  const [rect, setRect] = useState<Rect | null>(null)
  const [hover, setHover] = useState<[number, number] | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props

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

  if (!rect || !holder) return null
  const [W, H] = src
  /** Source fraction → overlay pixels */
  const toScreen = (u: number, v: number): [number, number] => {
    const [tx, ty] = sourceToOutput(W, H, geometry, u, v)
    return [rect.left + tx * rect.width, rect.top + ty * rect.height]
  }
  /** Pointer → source fraction */
  const toSource = (clientX: number, clientY: number): [number, number] => {
    const h = holder.getBoundingClientRect()
    return outputToSource(W, H, geometry, (clientX - h.left - rect.left) / rect.width, (clientY - h.top - rect.top) / rect.height)
  }
  /** Source pixels per screen pixel, near the centre (for radii and brush sizes) */
  const scale = ((): number => {
    const [ax, ay] = toScreen(0.5, 0.5)
    const [bx, by] = toScreen(0.6, 0.5)
    return (0.1 * W) / Math.max(1e-6, Math.hypot(bx - ax, by - ay))
  })()

  const mask = masks.find((m) => m.id === selected) ?? null
  const comp = mask?.components.find((c) => c.id === component) ?? null

  /** Drag helper: calls move with the pointer in source fractions, commit at the end */
  const drag = (e: React.PointerEvent, move: (u: number, v: number, ev: PointerEvent) => void, label: string): void => {
    e.stopPropagation()
    e.preventDefault()
    const onMove = (ev: PointerEvent): void => {
      const [u, v] = toSource(ev.clientX, ev.clientY)
      move(u, v, ev)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      propsRef.current.onCommit(label)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // A drag on the photo: a new linear / radial component, or a brush stroke
  const startCreate = (e: React.PointerEvent): void => {
    if (e.button !== 0 || !mask) return
    const [u0, v0] = toSource(e.clientX, e.clientY)
    // Alt held at the click erases (the key may have been pressed before the window had focus)
    const erasing = erase || e.altKey
    const brushComp = comp?.kind === 'brush' ? comp : null
    if (create?.kind === 'brush' || (!create && brushComp)) {
      // Paint into the selected brush component, or a new one
      let target: BrushComponent = brushComp ?? { id: newId(), kind: 'brush', mode: create?.mode ?? 'add', invert: false, strokes: [] }
      const stroke = { size: r4(brush.size), feather: brush.feather, flow: brush.flow, erase: erasing, points: [r4(u0), r4(v0)] }
      target = { ...target, strokes: [...target.strokes, stroke] }
      if (brushComp) props.onChange(target)
      else props.onCreated(target)
      let lx = e.clientX
      let ly = e.clientY
      drag(
        e,
        (u, v, ev) => {
          // A point every few screen pixels is enough; the dabs fill the gaps
          if (Math.hypot(ev.clientX - lx, ev.clientY - ly) < 3) return
          lx = ev.clientX
          ly = ev.clientY
          const s = target.strokes.at(-1)!
          target = { ...target, strokes: [...target.strokes.slice(0, -1), { ...s, points: [...s.points, r4(u), r4(v)] }] }
          propsRef.current.onChange(target)
        },
        erasing ? 'Erase Brush' : 'Brush'
      )
      return
    }
    if (create?.kind === 'linear') {
      let c: LinearComponent = { id: newId(), kind: 'linear', mode: create.mode, invert: false, x0: r4(u0), y0: r4(v0), x1: r4(u0), y1: r4(v0 + 0.001) }
      props.onCreated(c)
      drag(
        e,
        (u, v) => {
          c = { ...c, x1: r4(u), y1: r4(v) }
          propsRef.current.onChange(c)
        },
        'Linear Gradient'
      )
      return
    }
    if (create?.kind === 'radial') {
      let c: RadialComponent = { id: newId(), kind: 'radial', mode: create.mode, invert: false, cx: r4(u0), cy: r4(v0), rx: 0.01, ry: 0.01, angle: 0, feather: 50 }
      props.onCreated(c)
      drag(
        e,
        (u, v, ev) => {
          let rx = Math.max(0.005, Math.abs(u - u0))
          let ry = Math.max(0.005, Math.abs(v - v0))
          // Shift: a circle
          if (ev.shiftKey) {
            const r = Math.max(rx * W, ry * H)
            rx = r / W
            ry = r / H
          }
          c = { ...c, rx: r4(rx), ry: r4(ry) }
          propsRef.current.onChange(c)
        },
        'Radial Gradient'
      )
    }
  }

  const painting = create?.kind === 'brush' || (!create && comp?.kind === 'brush')
  const capture = !!create || painting
  const brushRadius = (brush.size * Math.max(W, H)) / 2 / scale

  /** Handles of the selected component */
  const handles = ((): React.ReactNode => {
    if (!comp) return null
    if (comp.kind === 'linear') {
      const a = toScreen(comp.x0, comp.y0)
      const b = toScreen(comp.x1, comp.y1)
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const len = Math.hypot(dx, dy) || 1
      // Lines across the photo, at right angles to the gradient's direction
      const nx = (-dy / len) * 4000
      const ny = (dx / len) * 4000
      const line = (p: [number, number], cls: string): React.ReactNode => (
        <line x1={p[0] - nx} y1={p[1] - ny} x2={p[0] + nx} y2={p[1] + ny} className={cls} />
      )
      const end = (key: 'start' | 'end', p: [number, number]): React.ReactNode => (
        <circle
          key={key}
          cx={p[0]}
          cy={p[1]}
          r={6}
          className="mask-handle"
          onPointerDown={(e) =>
            drag(
              e,
              (u, v) => props.onChange(key === 'start' ? { ...comp, x0: r4(u), y0: r4(v) } : { ...comp, x1: r4(u), y1: r4(v) }),
              'Linear Gradient'
            )
          }
        />
      )
      return (
        <g>
          {line(a, 'mask-line strong')}
          {line(mid, 'mask-line')}
          {line(b, 'mask-line faint')}
          {end('start', a)}
          {end('end', b)}
          <circle
            cx={mid[0]}
            cy={mid[1]}
            r={7}
            className="mask-handle center"
            onPointerDown={(e) => {
              const [su, sv] = toSource(e.clientX, e.clientY)
              const start = comp
              drag(e, (u, v) => props.onChange({ ...start, x0: r4(start.x0 + u - su), y0: r4(start.y0 + v - sv), x1: r4(start.x1 + u - su), y1: r4(start.y1 + v - sv) }), 'Move Gradient')
            }}
          />
        </g>
      )
    }
    if (comp.kind === 'radial') {
      // The ellipse as a polygon through the mapping (straighten / perspective bend it a little)
      const ring = (k: number): string => {
        const pts: string[] = []
        const a = (comp.angle * Math.PI) / 180
        for (let i = 0; i <= 64; i++) {
          const t = (i / 64) * Math.PI * 2
          const ex = Math.cos(t) * comp.rx * W * k
          const ey = Math.sin(t) * comp.ry * H * k
          const [x, y] = toScreen(comp.cx + (ex * Math.cos(a) - ey * Math.sin(a)) / W, comp.cy + (ex * Math.sin(a) + ey * Math.cos(a)) / H)
          pts.push(`${x},${y}`)
        }
        return pts.join(' ')
      }
      const a = (comp.angle * Math.PI) / 180
      const axis = (dx: number, dy: number): [number, number] =>
        toScreen(comp.cx + (dx * Math.cos(a) - dy * Math.sin(a)) / W, comp.cy + (dx * Math.sin(a) + dy * Math.cos(a)) / H)
      const c = toScreen(comp.cx, comp.cy)
      const size = (which: 'x' | 'y', sign: number): React.ReactNode => {
        const p = which === 'x' ? axis(sign * comp.rx * W, 0) : axis(0, sign * comp.ry * H)
        return (
          <circle
            key={`${which}${sign}`}
            cx={p[0]}
            cy={p[1]}
            r={5}
            className="mask-handle"
            onPointerDown={(e) =>
              drag(
                e,
                (u, v, ev) => {
                  // Distance along the handle's axis, in source pixels
                  const px = (u - comp.cx) * W
                  const py = (v - comp.cy) * H
                  const along = Math.abs(which === 'x' ? px * Math.cos(a) + py * Math.sin(a) : -px * Math.sin(a) + py * Math.cos(a))
                  const r = Math.max(2, along)
                  // Shift keeps the shape (both axes scale together)
                  if (ev.shiftKey) {
                    const k = which === 'x' ? r / (comp.rx * W) : r / (comp.ry * H)
                    props.onChange({ ...comp, rx: r4((comp.rx * k)), ry: r4(comp.ry * k) })
                  } else props.onChange(which === 'x' ? { ...comp, rx: r4(r / W) } : { ...comp, ry: r4(r / H) })
                },
                'Resize Gradient'
              )
            }
          />
        )
      }
      const rot = axis(0, -comp.ry * H - 24 * scale)
      return (
        <g>
          <polyline points={ring(1)} className="mask-line strong" fill="none" />
          <polyline points={ring(1 - comp.feather / 100)} className="mask-line faint" fill="none" />
          {size('x', 1)}
          {size('x', -1)}
          {size('y', 1)}
          {size('y', -1)}
          <circle
            cx={rot[0]}
            cy={rot[1]}
            r={5}
            className="mask-handle rotate"
            onPointerDown={(e) =>
              drag(
                e,
                (u, v) => {
                  const deg = (Math.atan2((v - comp.cy) * H, (u - comp.cx) * W) * 180) / Math.PI + 90
                  props.onChange({ ...comp, angle: r4(((deg + 540) % 360) - 180) })
                },
                'Rotate Gradient'
              )
            }
          />
          <circle
            cx={c[0]}
            cy={c[1]}
            r={7}
            className="mask-handle center"
            onPointerDown={(e) => {
              const [su, sv] = toSource(e.clientX, e.clientY)
              const start = comp
              drag(e, (u, v) => props.onChange({ ...start, cx: r4(start.cx + u - su), cy: r4(start.cy + v - sv) }), 'Move Gradient')
            }}
          />
        </g>
      )
    }
    return null
  })()

  return (
    <div
      className={capture ? 'mask-layer capture' : 'mask-layer'}
      onPointerDown={capture ? startCreate : undefined}
      onPointerMove={(e) => {
        if (!painting) return
        const h = holder.getBoundingClientRect()
        setHover([e.clientX - h.left, e.clientY - h.top])
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg className="mask-svg">
        {handles}
        {masks.map((m) => {
          if (!m.components.length) return null
          const [x, y] = toScreen(...anchor(m.components[0], props.subjectCentre))
          return (
            <circle
              key={m.id}
              cx={x}
              cy={y}
              r={m.id === selected ? 7 : 6}
              className={m.id === selected ? 'mask-pin selected' : 'mask-pin'}
              onPointerDown={(e) => {
                e.stopPropagation()
                props.onSelect(m.id, m.components[0].id)
              }}
            >
              <title>{m.name}</title>
            </circle>
          )
        })}
        {painting && hover && (
          <g className={erase ? 'mask-brush erase' : 'mask-brush'}>
            <circle cx={hover[0]} cy={hover[1]} r={brushRadius} />
            <circle cx={hover[0]} cy={hover[1]} r={brushRadius * (1 - brush.feather / 100)} className="inner" />
          </g>
        )}
      </svg>
    </div>
  )
}

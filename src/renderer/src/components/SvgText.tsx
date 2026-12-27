import { useId } from 'react'
import type { BoxLine, Face, Shape } from '../lib/stocks'

const SERIF = "'Times New Roman', Georgia, serif"
const FLARE = "Optima, Candara, 'Segoe UI', sans-serif"

/** One line of text on a box or canister face */
export function Line({ line }: { line: BoxLine }): React.JSX.Element {
  return (
    <text
      x={line.x}
      y={line.y}
      fontSize={line.size}
      fontWeight={line.weight}
      fill={line.fill}
      textAnchor={line.anchor ?? 'start'}
      fontFamily={line.font === 'serif' ? SERIF : line.font === 'flare' ? FLARE : undefined}
      fontStyle={line.italic ? 'italic' : undefined}
      transform={line.rotate ? `rotate(${line.rotate} ${line.x} ${line.y})` : undefined}
    >
      {typeof line.text === 'string'
        ? line.text
        : line.text.map((p, i) => (
            // SVG drops a leading space inside a tspan, so the word gap is a dx shift
            <tspan key={i} fontWeight={p.weight} fill={p.fill} dx={i > 0 ? line.size * 0.25 : undefined}>
              {p.text}
            </tspan>
          ))}
    </text>
  )
}

export function ShapePath({ shape }: { shape: Shape }): React.JSX.Element {
  return <path d={shape.d} fill={shape.fill} stroke={shape.stroke} strokeWidth={shape.strokeWidth} />
}

/** A custom label, clipped to its w × h area at (x, y) */
export function FaceArt({
  face,
  x,
  y,
  w,
  h,
  rx,
  font
}: {
  face: Face
  x: number
  y: number
  w: number
  h: number
  rx?: number
  font: string
}): React.JSX.Element {
  const clip = useId()
  return (
    <>
      <clipPath id={clip}>
        <rect width={w} height={h} rx={rx} />
      </clipPath>
      <g transform={`translate(${x} ${y})`} clipPath={`url(#${clip})`} fontFamily={font}>
        {face.shapes.map((sh, i) => (
          <ShapePath key={i} shape={sh} />
        ))}
        {face.lines.map((l, i) => (
          <Line key={i} line={l} />
        ))}
      </g>
    </>
  )
}

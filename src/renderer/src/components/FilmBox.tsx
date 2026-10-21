import { useId } from 'react'
import type { BoxDesign, FilmStock } from '../lib/stocks'
import Canister from './Canister'
import { Line, ShapePath } from './SvgText'

const FONT = "'Avenir Next', 'Helvetica Neue', sans-serif"

// A square face in the middle of the same view box as the canister, so the two line up on hover
const SIZE = 80
const X = 22
const Y = 8

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i)

/** A box made from the canister colors, for stocks without their own box design */
function fallbackDesign(stock: FilmStock): BoxDesign {
  const bands = [{ color: stock.body, from: 0, to: 1 }]
  if (stock.band) bands.push({ color: stock.band, from: 0.3, to: 0.85 })
  return {
    bands,
    lines: [
      { text: stock.brand, x: SIZE / 2, y: 36, size: 8, weight: 700, fill: stock.ink, anchor: 'middle' },
      { text: stock.name, x: SIZE / 2, y: 51, size: 12, weight: 500, fill: stock.ink, anchor: 'middle' }
    ]
  }
}

/** The front of the film box the stock comes in, as a flat square */
export function FilmBox({ stock }: { stock: FilmStock }): React.JSX.Element {
  const design = stock.box ?? fallbackDesign(stock)
  const clip = useId()

  return (
    <svg className="film-box" viewBox="4 2 116 92" aria-hidden>
      <clipPath id={clip}>
        <rect width={SIZE} height={SIZE} rx={3} />
      </clipPath>
      <g transform={`translate(${X} ${Y})`} clipPath={`url(#${clip})`} fontFamily={FONT}>
        {design.bands.map((b, i) => (
          <rect key={i} x={0} y={b.from * SIZE} width={SIZE} height={(b.to - b.from) * SIZE} fill={b.color} />
        ))}
        {design.shapes?.map((sh, i) => (
          <ShapePath key={i} shape={sh} />
        ))}
        {design.bars?.map((b, i) => (
          <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} fill={b.color} />
        ))}
        {design.sprockets &&
          range(12).map((i) => (
            <g key={i} fill={design.sprockets}>
              <rect x={3.5 + i * 6.3} y={3} width={3.2} height={5} rx={0.9} />
              <rect x={3.5 + i * 6.3} y={SIZE - 8} width={3.2} height={5} rx={0.9} />
            </g>
          ))}
        {design.lines.map((l, i) => (
          <Line key={i} line={l} />
        ))}
      </g>
    </svg>
  )
}

/** The box, which turns into the canister on hover */
export default function FilmArt({ stock }: { stock: FilmStock }): React.JSX.Element {
  return (
    <span className="film-art" role="img" aria-label={`${stock.brand} ${stock.name}`}>
      <FilmBox stock={stock} />
      <Canister stock={stock} />
    </span>
  )
}

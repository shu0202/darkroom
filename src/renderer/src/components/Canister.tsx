import type { FilmStock } from '../lib/stocks'

const BLACK = '#1c1c1c'
const FONT = "Futura, 'Avenir Next', 'Century Gothic', sans-serif"
const THIN_FONT = "'Avenir Next', 'Helvetica Neue', sans-serif"
const LEADER = 'M52 30H113a3 3 0 0 1 3 3V57a3 3 0 0 1-3 3H88a4 4 0 0 0-4 4v9a4 4 0 0 1-4 4H52Z'

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i)

const roundRect = (x: number, y: number, w: number, h: number, r: number): string =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}` +
  `h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}Z`

// Sprocket holes are cut out of the leader (even-odd fill), so the tile shows through them
const LEADER_WITH_HOLES = [
  LEADER,
  ...range(6).map((i) => roundRect(60 + i * 9, 34, 5, 6.5, 1.6)),
  ...range(3).map((i) => roundRect(58 + i * 8, 67, 5, 6.5, 1.6))
].join('')

/** A 35 mm canister with its film leader out, colored like the stock */
export default function Canister({ stock }: { stock: FilmStock }): React.JSX.Element {
  return (
    <svg className="canister" viewBox="4 2 116 92" aria-label={`${stock.brand} ${stock.name}`} role="img">
      <path d={LEADER_WITH_HOLES} fill={stock.leader ?? '#c98b6b'} fillRule="evenodd" />

      <rect x={10} y={20} width={44} height={64} fill={stock.body} />
      {stock.band && <rect x={10} y={37} width={44} height={31} fill={stock.band} />}
      {stock.stripe && <rect x={10} y={20} width={8} height={64} fill={stock.stripe} />}
      {stock.holes !== false &&
        range(6).map((i) => (
          <g key={`h${i}`} fill={BLACK}>
            <rect x={12.5 + i * 6.8} y={26} width={4.2} height={7} rx={1.4} />
            <rect x={12.5 + i * 6.8} y={71} width={4.2} height={7} rx={1.4} />
          </g>
        ))}

      {stock.vertical ? <VerticalText stock={stock} vertical={stock.vertical} /> : <FlatText stock={stock} />}

      <rect x={24} y={5} width={16} height={11} rx={2} fill={BLACK} />
      <rect x={8} y={14} width={48} height={9} rx={3.5} fill={BLACK} />
      <rect x={8} y={81} width={48} height={9} rx={3.5} fill={BLACK} />
      <rect x={11} y={17} width={42} height={1.2} fill="#3a3a3a" />
    </svg>
  )
}

function FlatText({ stock }: { stock: FilmStock }): React.JSX.Element {
  const long = stock.name.length > 7
  return (
    <>
      <text x={32} y={long ? 49 : 48} textAnchor="middle" fontFamily={FONT} fontSize={8} fill={stock.ink}>
        {stock.brand}
      </text>
      <text
        x={32}
        y={long ? 61 : 63}
        textAnchor="middle"
        fontFamily={FONT}
        fontSize={long ? 7.5 : 14}
        fontWeight={500}
        fill={stock.ink}
      >
        {stock.name}
      </text>
    </>
  )
}

// Text along the length of the canister, read top to bottom. textLength keeps it inside
// the body whatever font the system has.
function VerticalText({ stock, vertical }: { stock: FilmStock; vertical: NonNullable<FilmStock['vertical']> }): React.JSX.Element {
  const [first, ...rest] = vertical.brand.split(' ')
  return (
    <g transform="translate(36 51.5) rotate(90)" fill={stock.ink} fontFamily={THIN_FONT} textAnchor="middle">
      <text y={-7} fontSize={4.8} textLength={42} lengthAdjust="spacingAndGlyphs">
        <tspan fontWeight={700}>{first}</tspan>
        {rest.length > 0 && <tspan fontWeight={400} dx={1.2}>{rest.join(' ')}</tspan>}
      </text>
      <text y={3.5} fontSize={8.5} fontWeight={300} textLength={48} lengthAdjust="spacingAndGlyphs">
        {stock.name.toUpperCase()}
      </text>
      <text y={10.5} fontSize={4} fontWeight={400} textLength={36} lengthAdjust="spacingAndGlyphs">
        {vertical.sub}
      </text>
    </g>
  )
}

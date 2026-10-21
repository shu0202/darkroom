import type { FilmStock } from '../lib/stocks'
import { FaceArt } from './SvgText'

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

/** The film container for the stock's format, colored like the stock */
export default function Canister({ stock }: { stock: FilmStock }): React.JSX.Element {
  if (stock.format === 'aps') return <ApsCartridge stock={stock} />
  if (stock.format === 'camera') return <CameraFront stock={stock} />
  return <Canister35 stock={stock} />
}

/** The front of a single-use camera, as a square in the same place as the box */
function CameraFront({ stock }: { stock: FilmStock }): React.JSX.Element {
  return (
    <svg className="canister" viewBox="4 2 116 92" aria-label={`${stock.brand} ${stock.name}`} role="img">
      {stock.face ? (
        <FaceArt face={stock.face} x={22} y={8} w={80} h={80} rx={3} font={THIN_FONT} />
      ) : (
        <rect x={22} y={8} width={80} height={80} rx={3} fill={stock.body} />
      )}
    </svg>
  )
}

/** An APS cartridge seen from the side: a plastic shell with a label, no film leader */
function ApsCartridge({ stock }: { stock: FilmStock }): React.JSX.Element {
  return (
    <svg className="canister" viewBox="4 2 116 92" aria-label={`${stock.brand} ${stock.name}`} role="img">
      <rect x={34} y={13} width={52} height={70} rx={4} fill="#2a2a2a" />
      <rect x={34} y={13} width={52} height={4} rx={2} fill="#1f1f1f" />
      <rect x={34} y={79} width={52} height={4} rx={2} fill="#1f1f1f" />
      <rect x={34} y={21} width={2.5} height={5} fill="#1a1a1a" />
      <rect x={34} y={70} width={2.5} height={5} fill="#1a1a1a" />
      {stock.face ? (
        <FaceArt face={stock.face} x={38} y={18} w={46} h={60} font={THIN_FONT} />
      ) : (
        <rect x={38} y={18} width={46} height={60} fill={stock.body} />
      )}
    </svg>
  )
}

/** A 35 mm canister with its film leader out */
function Canister35({ stock }: { stock: FilmStock }): React.JSX.Element {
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

      {stock.face ? (
        <FaceArt face={stock.face} x={10} y={20} w={44} h={64} font={THIN_FONT} />
      ) : !stock.vertical ? (
        <FlatText stock={stock} />
      ) : stock.vertical.style === 'consumer' ? (
        <ConsumerText stock={stock} vertical={stock.vertical} />
      ) : stock.vertical.style === 'ilford' ? (
        <IlfordText stock={stock} vertical={stock.vertical} />
      ) : (
        <ProText stock={stock} vertical={stock.vertical} />
      )}

      <rect x={24} y={5} width={16} height={11} rx={2} fill={BLACK} />
      <rect x={8} y={14} width={48} height={9} rx={3.5} fill={BLACK} />
      <rect x={8} y={81} width={48} height={9} rx={3.5} fill={BLACK} />
      <rect x={11} y={17} width={42} height={1.2} fill="#3a3a3a" />
    </svg>
  )
}

function FlatText({ stock }: { stock: FilmStock }): React.JSX.Element {
  const long = stock.name.length > 7
  const brand = { text: stock.brand, size: 8, weight: 400 }
  const name = { text: stock.name, size: long ? 7.5 : 14, weight: 500 }
  // Two lines: [y of the first, y of the second]
  const [first, second, ys] = stock.nameFirst
    ? [name, brand, long ? [50, 60] : [53, 62]]
    : [brand, name, long ? [49, 61] : [48, 63]]
  return (
    <>
      {[first, second].map((l, i) => (
        <text
          key={i}
          x={32}
          y={ys[i]}
          textAnchor="middle"
          fontFamily={FONT}
          fontSize={l.size}
          fontWeight={l.weight}
          fill={stock.ink}
        >
          {l.text}
        </text>
      ))}
    </>
  )
}

type Vertical = NonNullable<FilmStock['vertical']>

// Vertical text runs along the canister, read top to bottom. The group is rotated 90°,
// so a line higher up (smaller y) lands further right on the canister.
// textLength keeps each line inside the body whatever font the system has.
function ProText({ stock, vertical }: { stock: FilmStock; vertical: Vertical }): React.JSX.Element {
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

function ConsumerText({ stock, vertical }: { stock: FilmStock; vertical: Vertical }): React.JSX.Element {
  return (
    <>
      <g transform="translate(36 51.5) rotate(90)" fill={stock.ink} fontFamily={THIN_FONT} textAnchor="middle">
        <text y={-8.5} fontSize={12.5} fontWeight={800} textLength={40} lengthAdjust="spacingAndGlyphs">
          {vertical.brand}
        </text>
        <text y={5} fontSize={15} fontWeight={700} textLength={30} lengthAdjust="spacingAndGlyphs">
          {vertical.big}
        </text>
        <text y={10.5} fontSize={3.8} fontWeight={600} textLength={44} lengthAdjust="spacingAndGlyphs">
          {vertical.sub}
        </text>
      </g>
      {vertical.big && stock.stripe && (
        <text
          transform="translate(14 51.5) rotate(90)"
          x={-12}
          y={2}
          fill={stock.body}
          fontFamily={THIN_FONT}
          fontSize={5.5}
          fontWeight={800}
          textAnchor="middle"
        >
          {vertical.big}
        </text>
      )}
    </>
  )
}

// Read bottom to top: rotated -90°, so a line higher up (smaller y) lands further left
function IlfordText({ stock, vertical }: { stock: FilmStock; vertical: Vertical }): React.JSX.Element {
  return (
    <g transform="translate(32 52) rotate(-90)" fill={stock.ink} fontFamily={THIN_FONT}>
      <text y={-11} fontSize={8} fontWeight={900} textAnchor="middle" textLength={34} lengthAdjust="spacingAndGlyphs">
        {vertical.brand}
      </text>
      <text
        y={4}
        fontSize={17}
        fontWeight={900}
        fill={vertical.accent ?? stock.ink}
        textAnchor="middle"
        textLength={36}
        lengthAdjust="spacingAndGlyphs"
      >
        {vertical.big}
      </text>
      {vertical.tag && (
        <>
          <rect x={-18} y={5.5} width={22} height={6.5} fill={BLACK} />
          <text x={-7} y={10.7} fontSize={5.6} fontWeight={900} fill="#fff" textAnchor="middle">
            {vertical.tag}
          </text>
        </>
      )}
      {vertical.speed && (
        <text x={6} y={10.7} fontSize={5} fontWeight={800}>
          {vertical.speed}
        </text>
      )}
      <text y={16.5} fontSize={3.6} fontWeight={500} textAnchor="middle" textLength={36} lengthAdjust="spacingAndGlyphs">
        {vertical.sub}
      </text>
    </g>
  )
}

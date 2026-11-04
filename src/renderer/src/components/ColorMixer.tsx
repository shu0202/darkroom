import { useEffect, useState } from 'react'
import { MIX_RANGES, type MixAdjust, type MixRange } from '../../../shared/edits'
import Slider from './Slider'

interface Props {
  mixer: Record<MixRange, MixAdjust>
  /** Live change while dragging */
  onChange(next: Record<MixRange, MixAdjust>): void
  /** Makes the change an undo step; with `next`, sets and commits in one step */
  onCommit(next?: Record<MixRange, MixAdjust>): void
  /** Selects this color circle when it changes (targeted adjustment selects the color under the pointer) */
  focus?: MixRange | null
  /** Tells the editor which color circle is selected (for the ⌥-drag range preview) */
  onRangeChange?(range: MixRange): void
}

type Mode = keyof MixAdjust

const MODES: { id: Mode; label: string }[] = [
  { id: 'hue', label: 'Hue' },
  { id: 'saturation', label: 'Saturation' },
  { id: 'luminance', label: 'Luminance' }
]

/** Hue of each range's center, matching the shader */
const HUES: Record<MixRange, number> = { red: 0, orange: 30, yellow: 60, green: 120, aqua: 180, blue: 240, purple: 270, magenta: 300 }

const label = (r: MixRange): string => r[0].toUpperCase() + r.slice(1)
const signed = (v: number): string => (v > 0 ? `+${v}` : `${v}`)
const zero = (): MixAdjust => ({ hue: 0, saturation: 0, luminance: 0 })
const isChanged = (m: MixAdjust): boolean => m.hue !== 0 || m.saturation !== 0 || m.luminance !== 0

/** Track that shows what the slider does: the hue shift, the saturation, or the brightness of that color */
function track(mode: Mode, r: MixRange): string {
  const h = HUES[r]
  if (mode === 'hue') return `linear-gradient(90deg, hsl(${h - 30} 75% 55%), hsl(${h} 75% 55%), hsl(${h + 30} 75% 55%))`
  if (mode === 'saturation') return `linear-gradient(90deg, hsl(${h} 0% 55%), hsl(${h} 90% 55%))`
  return `linear-gradient(90deg, hsl(${h} 70% 20%), hsl(${h} 70% 50%), hsl(${h} 70% 80%))`
}

// The picked color stays while the app runs, so going to another photo keeps it
let lastRange: MixRange = 'red'

/** Like Lightroom's Color mode: a row of color circles, then Hue / Saturation / Luminance for the picked color. */
export default function ColorMixer({ mixer, onChange, onCommit, focus, onRangeChange }: Props): React.JSX.Element {
  const [range, setRange] = useState<MixRange>(lastRange)
  const pick = (r: MixRange): void => {
    lastRange = r
    setRange(r)
  }
  useEffect(() => {
    if (focus) pick(focus)
  }, [focus])
  useEffect(() => onRangeChange?.(range), [range, onRangeChange])
  const withValue = (mode: Mode, v: number): Record<MixRange, MixAdjust> => ({ ...mixer, [range]: { ...mixer[range], [mode]: v } })

  return (
    <div className="color-mixer">
      <div className="mixer-swatches" role="radiogroup" aria-label="Color range">
        {MIX_RANGES.map((r) => (
          <button
            key={r}
            role="radio"
            aria-checked={r === range}
            aria-label={label(r)}
            title={`${label(r)} · double-click to reset`}
            className={r === range ? 'mixer-swatch active' : 'mixer-swatch'}
            style={{ '--swatch': `hsl(${HUES[r]} 75% 55%)` } as React.CSSProperties}
            onClick={() => pick(r)}
            onDoubleClick={() => isChanged(mixer[r]) && onCommit({ ...mixer, [r]: zero() })}
          >
            {isChanged(mixer[r]) && <span className="mixer-dot" aria-hidden />}
          </button>
        ))}
      </div>
      {MODES.map((m) => (
        <Slider
          key={m.id}
          label={m.label}
          value={mixer[range][m.id]}
          min={-100}
          max={100}
          format={signed}
          gradient={track(m.id, range)}
          onChange={(v) => onChange(withValue(m.id, v))}
          onCommit={() => onCommit()}
          onReset={() => onCommit(withValue(m.id, 0))}
        />
      ))}
    </div>
  )
}

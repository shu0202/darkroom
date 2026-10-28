import { MAX_POINT_COLORS, type PointColor as Point } from '../../../shared/edits'
import { cssOfLinear, pointRef } from '../lib/gl/color'
import Slider from './Slider'

interface Props {
  points: Point[]
  selected: number
  onSelect(index: number): void
  /** The eyedropper is on: the next click on the photo picks a color */
  picking: boolean
  onPick(on: boolean): void
  /** Live change while dragging */
  onChange(points: Point[]): void
  /** Makes the change an undo step; with `points`, sets and commits in one step */
  onCommit(points?: Point[], label?: string): void
}

const signed = (v: number): string => (v > 0 ? `+${v}` : `${v}`)

/** Like Lightroom's Point Color: pick exact colors with the eyedropper, then shift each one. */
export default function PointColor({ points, selected, onSelect, picking, onPick, onChange, onCommit }: Props): React.JSX.Element {
  const point = points[selected] as Point | undefined
  const full = points.length >= MAX_POINT_COLORS
  const hue = point ? Math.round(pointRef(point.color)[0] * 360) : 0
  const withValue = (key: keyof Point, v: number): Point[] => points.map((p, i) => (i === selected ? { ...p, [key]: v } : p))

  return (
    <div className="point-color">
      <div className="point-swatches">
        <button
          className={picking ? 'point-pick active' : 'point-pick'}
          onClick={() => onPick(!picking)}
          disabled={full && !picking}
          aria-pressed={picking}
          aria-label="Pick a color"
          title={full ? `Up to ${MAX_POINT_COLORS} colors` : picking ? 'Click the photo to pick a color (Esc to cancel)' : 'Pick a color from the photo'}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m14.5 5.5 4 4" />
            <path d="M17.5 3.5a2.1 2.1 0 0 1 3 3l-2 2-3-3z" />
            <path d="M15.5 8.5 6 18l-2.5.5L4 16l9.5-9.5" />
          </svg>
        </button>
        {points.map((p, i) => (
          <button
            key={i}
            role="radio"
            aria-checked={i === selected}
            aria-label={`Picked color ${i + 1}`}
            title={`Picked color ${i + 1}`}
            className={i === selected ? 'point-swatch active' : 'point-swatch'}
            style={{ background: cssOfLinear(p.color) }}
            onClick={() => onSelect(i)}
          />
        ))}
      </div>

      {!point ? (
        <p className="muted small point-hint">
          {picking ? 'Click the photo on the color you want to change.' : 'Pick a color in the photo with the eyedropper, then shift it.'}
        </p>
      ) : (
        <>
          <Slider
            label="Hue"
            value={point.hue}
            min={-100}
            max={100}
            format={signed}
            gradient={`linear-gradient(90deg, hsl(${hue - 30} 75% 55%), hsl(${hue} 75% 55%), hsl(${hue + 30} 75% 55%))`}
            onChange={(v) => onChange(withValue('hue', v))}
            onCommit={() => onCommit()}
            onReset={() => onCommit(withValue('hue', 0))}
          />
          <Slider
            label="Saturation"
            value={point.saturation}
            min={-100}
            max={100}
            format={signed}
            gradient={`linear-gradient(90deg, hsl(${hue} 0% 55%), hsl(${hue} 90% 55%))`}
            onChange={(v) => onChange(withValue('saturation', v))}
            onCommit={() => onCommit()}
            onReset={() => onCommit(withValue('saturation', 0))}
          />
          <Slider
            label="Luminance"
            value={point.luminance}
            min={-100}
            max={100}
            format={signed}
            gradient={`linear-gradient(90deg, hsl(${hue} 70% 20%), hsl(${hue} 70% 50%), hsl(${hue} 70% 80%))`}
            onChange={(v) => onChange(withValue('luminance', v))}
            onCommit={() => onCommit()}
            onReset={() => onCommit(withValue('luminance', 0))}
          />
          <Slider
            label="Range"
            title="How far from the picked color the change reaches"
            value={point.range}
            min={0}
            max={100}
            onChange={(v) => onChange(withValue('range', v))}
            onCommit={() => onCommit()}
            onReset={() => onCommit(withValue('range', 50))}
          />
          <button
            className="link small point-remove"
            onClick={() => {
              onCommit(
                points.filter((_, i) => i !== selected),
                'Remove Point Color'
              )
              onSelect(Math.max(0, selected - 1))
            }}
          >
            Remove this color
          </button>
        </>
      )}
    </div>
  )
}

export interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  format?(v: number): string
  /** Background of the track: 'temp', 'tint' or 'hue' */
  track?: string
  /** Any CSS gradient for the track, in place of the white fill (for example a color mixer range) */
  gradient?: string
  /** Tooltip, when the label alone does not say what the slider changes */
  title?: string
  /** Greyed out and not draggable (for example Detail while its Luminance is 0) */
  disabled?: boolean
  onChange(v: number): void
  onCommit(): void
  onReset(): void
}

/** Edit panel slider: label and value above a grey track with a white fill from zero. Double-click resets. */
export default function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  format,
  track,
  gradient,
  title,
  disabled,
  onChange,
  onCommit,
  onReset
}: SliderProps): React.JSX.Element {
  // The fill runs from zero (or the nearest end) to the value, as fractions of the track
  const at = (v: number): number => (Math.min(max, Math.max(min, v)) - min) / (max - min)
  const zero = at(0)
  const pos = at(value)
  const lo = Math.min(zero, pos)
  // -1 pushes the fill past the thumb inset, so a 0–100 slider fills from the very left edge
  const fill = { '--lo': lo === 0 ? -1 : lo, '--hi': Math.max(zero, pos) } as React.CSSProperties
  const style = gradient ? ({ '--track': gradient } as React.CSSProperties) : track ? undefined : fill
  return (
    <label className={disabled ? 'slider disabled' : 'slider'} onDoubleClick={disabled ? undefined : onReset} title={title}>
      <span className="slider-row">
        <span>{label}</span>
        <span className="slider-value">{format ? format(value) : Math.round(value)}</span>
      </span>
      <input
        type="range"
        className={gradient ? 'track-custom' : track ? `track-${track}` : undefined}
        style={style}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
      />
    </label>
  )
}

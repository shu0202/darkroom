import { useRef, useState } from 'react'
import { type ColorGrading as Grading, type ColorWheel, type GradeRange } from '../../../shared/edits'
import Slider from './Slider'

interface Props {
  grading: Grading
  /** Live change while dragging */
  onChange(next: Grading): void
  /** Makes the change an undo step; with `next`, sets and commits in one step */
  onCommit(next?: Grading): void
}

type View = '3way' | GradeRange

const NAMES: Record<GradeRange, string> = { shadows: 'Shadows', midtones: 'Midtones', highlights: 'Highlights', global: 'Global' }

const VIEWS: { id: View; label: string; icon: React.ReactNode }[] = [
  {
    id: '3way',
    label: '3-Way',
    icon: (
      <>
        <circle cx="8" cy="4.5" r="3" />
        <circle cx="4.5" cy="11" r="3" />
        <circle cx="11.5" cy="11" r="3" />
      </>
    )
  },
  { id: 'shadows', label: 'Shadows', icon: <circle cx="8" cy="8" r="5.5" fill="currentColor" /> },
  {
    id: 'midtones',
    label: 'Midtones',
    icon: (
      <>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M8 2.5a5.5 5.5 0 0 0 0 11z" fill="currentColor" />
      </>
    )
  },
  { id: 'highlights', label: 'Highlights', icon: <circle cx="8" cy="8" r="5.5" /> },
  {
    id: 'global',
    label: 'Global',
    icon: (
      <>
        <circle cx="8" cy="8" r="5.5" />
        <circle cx="8" cy="8" r="2.2" />
      </>
    )
  }
]

const signed = (v: number): string => (v > 0 ? `+${v}` : `${v}`)
const isZero = (w: ColorWheel): boolean => w.hue === 0 && w.amount === 0 && w.luminance === 0
const zero = (): ColorWheel => ({ hue: 0, amount: 0, luminance: 0 })

// The view stays while the app runs, like the color mixer's picked color
let lastView: View = '3way'

/** Like Lightroom's Color Grading: 3-Way or one large wheel per range, Luminance under each wheel, Blending and Balance. */
export default function ColorGrading({ grading, onChange, onCommit }: Props): React.JSX.Element {
  const [view, setView] = useState<View>(lastView)
  const [exact, setExact] = useState(false)
  const pick = (v: View): void => {
    lastView = v
    setView(v)
  }
  const withWheel = (r: GradeRange, patch: Partial<ColorWheel>): Grading => ({ ...grading, [r]: { ...grading[r], ...patch } })
  const changed = (v: View): boolean =>
    v === '3way' ? (['shadows', 'midtones', 'highlights'] as const).some((r) => !isZero(grading[r])) : !isZero(grading[v])

  const cell = (r: GradeRange, size: number, compact: boolean): React.JSX.Element => {
    const w = grading[r]
    return (
      <div className="grade-cell" key={r}>
        <Wheel
          value={w}
          size={size}
          label={`${NAMES[r]} color`}
          onChange={(hue, amount) => onChange(withWheel(r, { hue, amount }))}
          onCommit={() => onCommit()}
          onReset={() => onCommit(withWheel(r, { hue: 0, amount: 0 }))}
        />
        <Slider
          label={compact ? NAMES[r] : 'Luminance'}
          title={`${NAMES[r]} luminance`}
          value={w.luminance}
          min={-100}
          max={100}
          format={signed}
          onChange={(v) => onChange(withWheel(r, { luminance: v }))}
          onCommit={() => onCommit()}
          onReset={() => onCommit(withWheel(r, { luminance: 0 }))}
        />
        {!compact && (
          <>
            <button className="link small grade-exact" onClick={() => setExact(!exact)} aria-expanded={exact}>
              {exact ? '▾' : '▸'} Hue &amp; Saturation
            </button>
            {exact && (
              <>
                <Slider
                  label="Hue"
                  value={w.hue}
                  min={0}
                  max={360}
                  format={(v) => `${Math.round(v)}°`}
                  track="hue"
                  onChange={(v) => onChange(withWheel(r, { hue: v }))}
                  onCommit={() => onCommit()}
                  onReset={() => onCommit(withWheel(r, { hue: 0 }))}
                />
                <Slider
                  label="Saturation"
                  value={w.amount}
                  min={0}
                  max={100}
                  onChange={(v) => onChange(withWheel(r, { amount: v }))}
                  onCommit={() => onCommit()}
                  onReset={() => onCommit(withWheel(r, { amount: 0 }))}
                />
              </>
            )}
          </>
        )}
      </div>
    )
  }

  return (
    <div className="color-grading">
      <div className="grade-views" role="tablist" aria-label="Color grading view">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            role="tab"
            aria-selected={view === v.id}
            aria-label={v.label}
            title={v.id === '3way' || !changed(v.id) ? v.label : `${v.label} · double-click to reset`}
            className={view === v.id ? 'grade-view active' : 'grade-view'}
            onClick={() => pick(v.id)}
            onDoubleClick={() => v.id !== '3way' && changed(v.id) && onCommit({ ...grading, [v.id]: zero() })}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
              {v.icon}
            </svg>
            {changed(v.id) && <span className="mixer-dot" aria-hidden />}
          </button>
        ))}
      </div>

      {view === '3way' ? (
        <div className="grade-3way">
          {cell('midtones', 108, true)}
          <div className="grade-pair">
            {cell('shadows', 108, true)}
            {cell('highlights', 108, true)}
          </div>
        </div>
      ) : (
        cell(view, 196, false)
      )}

      {/* The global wheel tints every pixel, so Blending and Balance do not apply to it */}
      {view !== 'global' && (
        <div className="grade-split">
          <Slider
            label="Blending"
            title="How much the shadow, midtone and highlight ranges overlap"
            value={grading.blending}
            min={0}
            max={100}
            onChange={(v) => onChange({ ...grading, blending: v })}
            onCommit={() => onCommit()}
            onReset={() => onCommit({ ...grading, blending: 50 })}
          />
          <Slider
            label="Balance"
            title="Moves the split between ranges: right = more of the photo counts as highlights"
            value={grading.balance}
            min={-100}
            max={100}
            format={signed}
            onChange={(v) => onChange({ ...grading, balance: v })}
            onCommit={() => onCommit()}
            onReset={() => onCommit({ ...grading, balance: 0 })}
          />
        </div>
      )}
    </div>
  )
}

/** Width of the outer ring that holds the hue-only handle */
const RING = 8

// Hue runs counter-clockwise from red at the right, the same as the handle math below
const CONIC = `conic-gradient(from 90deg, ${Array.from({ length: 13 }, (_, k) => `hsl(${(360 - k * 30) % 360} 65% 50%) ${k * 30}deg`).join(', ')})`
const DISC = `radial-gradient(closest-side, hsl(0 0% 46%), hsl(0 0% 46% / 0)), ${CONIC}`

interface WheelProps {
  value: ColorWheel
  size: number
  label: string
  onChange(hue: number, amount: number): void
  onCommit(): void
  onReset(): void
}

/**
 * Hue and amount in one control: angle = hue, distance from the center = amount.
 * Drag on the disc (or click to jump), or drag the outer ring for hue only.
 * Shift keeps the hue, ⌘ / Ctrl keeps the amount, ⌥ / Alt moves in fine steps. Double-click resets.
 */
function Wheel({ value, size, label, onChange, onCommit, onReset }: WheelProps): React.JSX.Element {
  const R = size / 2 - RING
  // Pointer position relative to the center (y up); ⌥ moves it in smaller steps than the real pointer
  const drag = useRef<{ ring: boolean; x: number; y: number; cx: number; cy: number; base: ColorWheel } | null>(null)

  const apply = (x: number, y: number, ring: boolean, base: ColorWheel, e: React.PointerEvent): void => {
    let hue = Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360)
    let amount = Math.round(Math.min(100, (Math.hypot(x, y) / R) * 100))
    if (ring || e.metaKey || e.ctrlKey) amount = base.amount
    if (e.shiftKey && !ring) hue = base.hue
    if (hue !== value.hue || amount !== value.amount) onChange(hue, amount)
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    const box = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - (box.left + size / 2)
    const y = box.top + size / 2 - e.clientY
    const ring = Math.hypot(x, y) > R + 2
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.focus()
    drag.current = { ring, x, y, cx: e.clientX, cy: e.clientY, base: value }
    apply(x, y, ring, value, e)
  }

  const onPointerMove = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    const k = e.altKey ? 0.2 : 1
    d.x += (e.clientX - d.cx) * k
    d.y -= (e.clientY - d.cy) * k
    d.cx = e.clientX
    d.cy = e.clientY
    apply(d.x, d.y, d.ring, d.base, e)
  }

  const onPointerUp = (): void => {
    if (!drag.current) return
    drag.current = null
    onCommit()
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const step = e.shiftKey ? 10 : e.altKey ? 1 : 3
    let { hue, amount } = value
    if (e.key === 'ArrowLeft') hue = (hue - step + 360) % 360
    else if (e.key === 'ArrowRight') hue = (hue + step) % 360
    else if (e.key === 'ArrowUp') amount = Math.min(100, amount + step)
    else if (e.key === 'ArrowDown') amount = Math.max(0, amount - step)
    else return
    e.preventDefault()
    onChange(hue, amount)
  }

  const a = (value.hue * Math.PI) / 180
  const r = (value.amount / 100) * R
  const c = size / 2
  return (
    <div
      className="grade-wheel"
      style={{ width: size, height: size }}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value.amount}
      aria-valuetext={`Hue ${value.hue}°, saturation ${value.amount}`}
      title={`${label} · drag the ring for hue only · Shift keeps hue, ⌘ keeps saturation, ⌥ fine · double-click to reset`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => e.key.startsWith('Arrow') && onCommit()}
    >
      <div className="grade-disc" style={{ inset: RING, background: DISC }} />
      <span className="grade-ring-handle" style={{ left: c + (R + RING / 2) * Math.cos(a), top: c - (R + RING / 2) * Math.sin(a) }} />
      <span
        className="grade-handle"
        style={{
          left: c + r * Math.cos(a),
          top: c - r * Math.sin(a),
          background: value.amount ? `hsl(${value.hue} 70% 55%)` : 'var(--panel)'
        }}
      />
    </div>
  )
}

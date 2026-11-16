import { useMemo } from 'react'
import type { EditParams } from '../../../shared/edits'
import {
  defaultNegative,
  detectBase,
  isConverting,
  levelsHistogram,
  levelsOf,
  PROFILE_LOOKS,
  signals,
  stockStart,
  TONE_PROFILES,
  withRoll,
  type Negative,
  type NegativeType,
  type Rgb,
  type RollSettings,
  type ScanImage
} from '../../../shared/negative'
import type { FilmStock } from '../lib/stocks'
import { scanPreview } from '../lib/negative'
import { FilmBox } from './FilmBox'
import { Section } from './Section'
import Slider from './Slider'

interface Props {
  params: EditParams
  /** A live change (slider drag) */
  set(next: EditParams): void
  /** An undo step; with `next`, sets and commits in one */
  commit(next?: EditParams, label?: string): void
  /** The scan as it comes from the file, small (null while the photo or its RAW decode loads) */
  scan: ScanImage | null
  /** The film stock of the folder's labels */
  stock: FilmStock | undefined
  /** The folder's roll settings, or null */
  roll: RollSettings | null
  /** Saves this frame's settings as the roll's (when the frame follows the roll) */
  onRollSave(negative: Negative): void
  /** Film base eyedropper */
  picking: boolean
  onPick(on: boolean): void
  /** What the eyedropper found, when it is worth a note (an uneven area) */
  pickNote: string | null
  onOpenSheet(): void
  /** CSS colour of a scan colour as the screen shows it (RAW: through the camera's colour matrix) */
  swatch(rgb: Rgb): string
}

const TYPES: { id: Exclude<NegativeType, 'none'>; label: string; title: string }[] = [
  { id: 'color', label: 'Color neg.', title: 'Color negative film (orange mask)' },
  { id: 'bw', label: 'B&W neg.', title: 'Black-and-white negative film' },
  { id: 'slide', label: 'Slide', title: 'Slide (positive) film: levels only, no inversion' }
]

const signed = (v: number): string => (v > 0 ? `+${v}` : `${v}`)
const pct = (v: number): string => `${v.toFixed(2)} %`

/** The Develop tool: film negative conversion, the first step of the edit */
export default function NegativePanel({ params, set, commit, scan, stock, roll, onRollSave, picking, onPick, pickNote, onOpenSheet, swatch }: Props): React.JSX.Element {
  const n = params.negative
  const on = n.type !== 'none'
  const converting = isConverting(n)

  // Sorted signals of the analysis area: the clipping sliders only pick new percentiles from them
  const sig = useMemo(
    () => (scan && on && (n.type === 'slide' || n.base) ? signals(scan, n) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scan, n.type, n.base?.join(), n.border]
  )
  const histogram = useMemo(() => (sig && n.levels ? levelsHistogram(sig, n) : null), [sig, n])

  // Small previews of each tone profile, from the scan (drawn on the CPU)
  const thumbs = useMemo(() => {
    if (!scan || !converting) return null
    return Object.fromEntries(TONE_PROFILES.map((p) => [p, scanPreview(scan, { ...n, profile: p, shadows: 0, highlights: 0 }, 112)]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan, converting, n.type, n.base?.join(), n.levels?.lo.join(), n.levels?.hi.join()])

  /** `next` with its levels measured again (when the scan and a film base are there) */
  const measured = (next: Negative): Negative => {
    if (!scan || next.type === 'none' || (next.type !== 'slide' && !next.base)) return next
    const s = next.type === n.type && next.border === n.border && next.base === n.base && sig ? sig : signals(scan, next)
    return { ...next, levels: levelsOf(s, next) }
  }

  /** Sets the negative group; `label` makes it an undo step, else it is a live change */
  const update = (next: Negative, label?: string): void => {
    const p = { ...params, negative: next }
    if (label) {
      commit(p, label)
      if (next.roll && isConverting(next)) onRollSave(next)
    } else set(p)
  }

  const turnOn = (): void => {
    if (!scan) return
    const start = stockStart(stock?.id)
    const base: Negative = { ...defaultNegative(), type: start.type, profile: start.profile }
    // A roll that is already set up: this frame follows it
    if (roll) return update(withRoll(base, roll), 'Convert Negative')
    update(measured({ ...base, base: start.type === 'slide' ? null : detectBase(scan) }), 'Convert Negative')
  }

  const setType = (type: Exclude<NegativeType, 'none'>): void => {
    if (!scan || type === n.type) return
    update(measured({ ...n, type, base: type === 'slide' ? n.base : (n.base ?? detectBase(scan)) }), 'Film Type')
  }

  const commitSlider = (): void => {
    commit()
    if (n.roll && converting) onRollSave(n)
  }

  const numberSlider = (key: 'blackClip' | 'whiteClip' | 'border', label: string, max: number, step: number, format: (v: number) => string, title: string): React.JSX.Element => (
    <Slider
      label={label}
      value={n[key]}
      min={0}
      max={max}
      step={step}
      format={format}
      title={title}
      onChange={(v) => update(measured({ ...n, [key]: v }))}
      onCommit={commitSlider}
      onReset={() => update(measured({ ...n, [key]: defaultNegative()[key] }), `Reset ${label}`)}
    />
  )

  const disabled = !scan
  return (
    <>
      <Section title="Negative" onReset={on ? () => update(defaultNegative(), 'Reset Negative') : undefined}>
        <label className="negative-toggle" title={disabled ? 'Waiting for the photo' : 'Convert a scan of a negative or slide into a positive'}>
          <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => (e.target.checked ? turnOn() : update(defaultNegative(), 'Convert Off'))} />
          Convert film scan
        </label>
        {!scan && <p className="muted small">Loading the scan…</p>}
        {on && (
          <div className="mixer-mode" role="radiogroup" aria-label="Film type">
            {TYPES.map((t) => (
              <button
                key={t.id}
                role="radio"
                aria-checked={n.type === t.id}
                className={n.type === t.id ? 'mixer-mode-tab active' : 'mixer-mode-tab'}
                title={t.title}
                onClick={() => setType(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
        {stock && (
          <div className="negative-stock" title="From the folder label: it sets the film type and the starting tone profile">
            <FilmBox stock={stock} />
            <span>
              <strong>
                {stock.brand} {stock.name}
              </strong>
              <span className="muted small">From the folder label</span>
            </span>
          </div>
        )}
      </Section>

      {on && n.type !== 'slide' && (
        <Section title="Film Base">
          <div className="negative-base">
            <span className="negative-swatch" style={{ background: n.base ? swatch(n.base) : undefined }} aria-hidden />
            {n.base ? (
              <span className="negative-rgb">
                <span className="r">R {n.base[0].toFixed(2)}</span>
                <span className="g">G {n.base[1].toFixed(2)}</span>
                <span className="b">B {n.base[2].toFixed(2)}</span>
              </span>
            ) : (
              <span className="muted small">Not set</span>
            )}
          </div>
          <div className="negative-buttons">
            <button
              className={picking ? 'point-pick negative-dropper active' : 'point-pick negative-dropper'}
              aria-pressed={picking}
              aria-label="Pick the film base"
              disabled={disabled}
              onClick={() => onPick(!picking)}
              title={picking ? 'Click the clear film on the photo (Esc to stop)' : 'Pick the clear film border on the photo'}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="m14.5 5.5 4 4" />
                <path d="M17.5 3.5a2.1 2.1 0 0 1 3 3l-2 2-3-3z" />
                <path d="M15.5 8.5 6 18l-2.5.5L4 16l9.5-9.5" />
              </svg>
            </button>
            <button disabled={disabled} onClick={() => scan && update(measured({ ...n, base: detectBase(scan) }), 'Auto Film Base')} title="Find the clear film automatically">
              Auto
            </button>
          </div>
          {pickNote && <p className="warning-text small">{pickNote}</p>}
        </Section>
      )}

      {on && (
        <Section
          title="Levels"
          onReset={
            n.blackClip === defaultNegative().blackClip && n.whiteClip === defaultNegative().whiteClip && n.border === defaultNegative().border
              ? undefined
              : () => update(measured({ ...n, blackClip: defaultNegative().blackClip, whiteClip: defaultNegative().whiteClip, border: defaultNegative().border }), 'Reset Levels')
          }
        >
          <LevelsGraph histogram={histogram} />
          {numberSlider('blackClip', 'Black clip', 2, 0.01, pct, 'Pixels per channel that become pure black')}
          {numberSlider('whiteClip', 'White clip', 2, 0.01, pct, 'Pixels per channel that become pure white')}
          {numberSlider('border', 'Ignore border', 25, 1, (v) => `${Math.round(v)} %`, 'Frame border (rebate, sprocket holes) left out of the levels, on each side')}
        </Section>
      )}

      {converting && (
        <Section title="Tone Profile" onReset={n.profile === 'neutral' ? undefined : () => update({ ...n, profile: 'neutral' }, 'Reset Tone Profile')}>
          <div className="negative-profiles" role="radiogroup" aria-label="Tone profile">
            {TONE_PROFILES.map((p) => (
              <button
                key={p}
                role="radio"
                aria-checked={n.profile === p}
                className={n.profile === p ? 'negative-profile active' : 'negative-profile'}
                onClick={() => n.profile !== p && update({ ...n, profile: p }, `Tone Profile: ${PROFILE_LOOKS[p].label}`)}
              >
                {thumbs ? <img src={thumbs[p]} alt="" /> : <span className="negative-profile-blank" />}
                <span>{PROFILE_LOOKS[p].label}</span>
              </button>
            ))}
          </div>
        </Section>
      )}

      {converting && (
        <Section
          title="Color"
          onReset={
            n.shadows === 0 && n.highlights === 0 && params.whiteBalance.temperature === 0 && params.whiteBalance.tint === 0
              ? undefined
              : () => commit({ ...params, whiteBalance: { temperature: 0, tint: 0 }, negative: { ...n, shadows: 0, highlights: 0 } }, 'Reset Negative Color')
          }
        >
          {(['temperature', 'tint'] as const).map((key) => (
            <Slider
              key={key}
              label={key === 'temperature' ? 'Temperature' : 'Tint'}
              value={params.whiteBalance[key]}
              min={-100}
              max={100}
              format={signed}
              track={key === 'temperature' ? 'temp' : 'tint'}
              onChange={(v) => set({ ...params, whiteBalance: { ...params.whiteBalance, [key]: v } })}
              onCommit={() => commit()}
              onReset={() => commit({ ...params, whiteBalance: { ...params.whiteBalance, [key]: 0 } })}
            />
          ))}
          {(['shadows', 'highlights'] as const).map((key) => (
            <Slider
              key={key}
              label={key === 'shadows' ? 'Shadow color' : 'Highlight color'}
              value={n[key]}
              min={-100}
              max={100}
              format={signed}
              track="temp"
              title="Cool (left) or warm (right), strongest in the darkest or brightest parts: corrects a colour cast that changes with brightness"
              onChange={(v) => update({ ...n, [key]: v })}
              onCommit={() => commit()}
              onReset={() => update({ ...n, [key]: 0 }, `Reset ${key === 'shadows' ? 'Shadow' : 'Highlight'} Color`)}
            />
          ))}
        </Section>
      )}

      {converting && (
        <Section title="Roll Sync">
          <div className="mixer-mode" role="radiogroup" aria-label="Settings for">
            {([false, true] as const).map((r) => (
              <button
                key={String(r)}
                role="radio"
                aria-checked={n.roll === r}
                className={n.roll === r ? 'mixer-mode-tab active' : 'mixer-mode-tab'}
                onClick={() => {
                  if (n.roll === r) return
                  if (!r) return update({ ...n, roll: false }, 'This Frame Only')
                  // Follow the roll; with no roll yet, this frame's settings start it
                  if (roll) return update(withRoll(n, roll), 'Use Roll Settings')
                  const next = { ...n, roll: true }
                  update(next, 'Start Roll')
                }}
              >
                {r ? 'Whole roll' : 'This frame'}
              </button>
            ))}
          </div>
          <p className="muted small negative-note">
            {n.roll
              ? `Film base and levels are the roll's${roll?.reference ? ` (from ${roll.reference})` : ''}. A change here changes the roll; sync it to the other frames in the roll sheet.`
              : 'Only this frame uses these settings.'}
          </p>
          <button onClick={onOpenSheet}>Open roll sheet…</button>
        </Section>
      )}
    </>
  )
}

/** R / G / B histogram between the black and white points (the dashed lines) */
function LevelsGraph({ histogram }: { histogram: [Uint32Array, Uint32Array, Uint32Array] | null }): React.JSX.Element {
  const W = 256
  const H = 64
  const paths = useMemo(() => {
    if (!histogram) return null
    const bins = histogram[0].length
    // Square root, so small but important parts (shadows) still show
    const max = Math.sqrt(Math.max(1, ...histogram.flatMap((h) => Array.from(h.subarray(1, -1)))))
    return histogram.map((h) => {
      let d = `M0 ${H}`
      h.forEach((v, i) => (d += `L${((i / (bins - 1)) * W).toFixed(1)} ${(H - Math.min(1, Math.sqrt(v) / max) * H).toFixed(1)}`))
      return `${d}L${W} ${H}Z`
    })
  }, [histogram])
  // The graph spans x = −0.1 … 1.1 (see levelsHistogram)
  const at = (x: number): number => ((x + 0.1) / 1.2) * W
  return (
    <svg className="negative-levels curve-histogram" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Histogram of the red, green and blue channels between the black and white points">
      {paths && (
        <>
          <path className="hist-r" d={paths[0]} />
          <path className="hist-g" d={paths[1]} />
          <path className="hist-b" d={paths[2]} />
        </>
      )}
      <line x1={at(0)} x2={at(0)} y1={0} y2={H} className="negative-level-mark" />
      <line x1={at(1)} x2={at(1)} y1={0} y2={H} className="negative-level-mark" />
    </svg>
  )
}
